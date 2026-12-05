import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Knex } from 'knex';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import {
  MensagensCondominioDeCriacao,
  resolverCondominioDeCriacao,
} from '../common/tenant/condominio-de-criacao';
import { PrivacidadeRespostaService } from '../common/privacidade/privacidade-resposta.service';
import { EscopoCondominioService } from '../common/tenant/escopo-condominio.service';
import { KNEX_CONNECTION } from '../database/database.constants';
import { Perfil } from '../usuarios/enums/perfil.enum';
import { CreateTransportadoraDto } from './dto/create-transportadora.dto';
import { UpdateTransportadoraDto } from './dto/update-transportadora.dto';
import { Transportadora } from './interfaces/transportadora.interface';
import {
  AUTORIA_LISTA_PADRAO,
  CAMPOS_TRANSPORTADORA_SEM_AUTORIA,
  TRANSPORTADORAS_PADRAO,
  TransportadoraResposta,
} from './transportadoras.constants';

const TABLE = 'transportadoras';

const MENSAGEM_403_OUTRO_CONDOMINIO =
  'Seu perfil não possui permissão para acessar transportadoras de outro condomínio.';

/** 403 da regra de criação do #167, com o texto de transportadoras. */
const MENSAGENS_CRIACAO: MensagensCondominioDeCriacao = {
  semCondominio:
    'Seu perfil não possui permissão para criar transportadoras sem condomínio vinculado.',
  outroCondominio:
    'Seu perfil não possui permissão para criar transportadoras em outro condomínio.',
};

const MENSAGEM_409_NOME = 'Já existe uma transportadora com este nome.';

/** Índice único `(uuid_condominio, nome)` criado pela migration do #220. */
const INDICE_UNICO_NOME = 'transportadoras_uuid_condominio_nome_unique';

/**
 * `ER_DUP_ENTRY` no índice único de nome. Confere o texto do driver
 * (`sqlMessage`), e não a `message` do knex, que começa com o SQL inteiro e
 * citaria a coluna `nome` mesmo se a duplicidade fosse em outra chave.
 */
function ehNomeDuplicado(erro: unknown): boolean {
  if (typeof erro !== 'object' || erro === null) {
    return false;
  }

  const { code, sqlMessage, message } = erro as {
    code?: unknown;
    sqlMessage?: unknown;
    message?: unknown;
  };
  const texto =
    typeof sqlMessage === 'string'
      ? sqlMessage
      : typeof message === 'string'
        ? message
        : '';

  return code === 'ER_DUP_ENTRY' && texto.includes(INDICE_UNICO_NOME);
}

/**
 * Catálogo de transportadoras por condomínio (spec
 * `isolamento-multitenant-transportadoras`, card #220): o `super` é global; os
 * demais perfis leem (e o `admin` altera) só o catálogo do próprio condomínio,
 * e quem não tem condomínio não acessa nenhum. O escopo vem do
 * `EscopoCondominioService` e é aplicado aqui, não no controller, para valer
 * para qualquer chamador. Só quem gere o catálogo (`admin` e `super`) recebe a
 * autoria. O nome é único no condomínio da transportadora, contando as
 * excluídas.
 */
@Injectable()
export class TransportadorasService {
  constructor(
    @Inject(KNEX_CONNECTION) private readonly knex: Knex,
    private readonly escopoCondominio: EscopoCondominioService,
    // A autoria do `super` sai como "plataforma" para quem não é `super`
    // (spec `privacidade-dados-em-respostas`, card #239). Portaria e morador
    // já não recebem as colunas de autoria (`colunasPara`).
    private readonly privacidade: PrivacidadeRespostaService,
  ) {}

  private get query() {
    return this.knex<Transportadora>(TABLE).whereNull('deleted_at');
  }

  /**
   * Colunas da leitura: a linha inteira para quem gere o catálogo, e sem as
   * colunas de autoria para a portaria e o morador.
   */
  private colunasPara(user: JwtPayload): string[] {
    return user.perfil === Perfil.SUPER || user.perfil === Perfil.ADMIN
      ? ['*']
      : [...CAMPOS_TRANSPORTADORA_SEM_AUTORIA];
  }

  /**
   * Alvo de uma escrita por id, lido na transação dela: 404 se não existe (a
   * excluída, para a restauração; a ativa, para as demais) e 403 se é de outro
   * condomínio, antes de qualquer escrita. Mesma ordem das unidades (#208).
   */
  private async alvoDaEscrita(
    uuid: string,
    user: JwtPayload,
    trx: Knex.Transaction | undefined,
    opcoes: { excluida: boolean },
  ): Promise<Transportadora> {
    const consulta = (trx ?? this.knex)<Transportadora>(TABLE).where({ uuid });
    if (opcoes.excluida) {
      consulta.whereNotNull('deleted_at');
    } else {
      consulta.whereNull('deleted_at');
    }

    const alvo = await consulta.first();

    if (!alvo) {
      throw new NotFoundException(
        opcoes.excluida
          ? `Transportadora com uuid ${uuid} não encontrada para restauração.`
          : `Transportadora com uuid ${uuid} não encontrada.`,
      );
    }

    this.escopoCondominio.assertMesmoCondominio(
      await this.escopoCondominio.resolver(user, trx),
      alvo.uuid_condominio,
      MENSAGEM_403_OUTRO_CONDOMINIO,
    );

    return alvo;
  }

  /**
   * 409 se o nome já é de outra transportadora do mesmo condomínio, inclusive
   * excluída. O condomínio é o da transportadora (o resolvido na criação ou o
   * da linha), e não o de quem chama: o `super` não tem condomínio.
   */
  private async assertNomeDisponivel(
    nome: string,
    uuidCondominio: string,
    qb: Knex | Knex.Transaction,
    uuidIgnorar?: string,
  ): Promise<void> {
    const existing = await qb<Transportadora>(TABLE)
      .where({ nome, uuid_condominio: uuidCondominio })
      .modify((queryBuilder) => {
        if (uuidIgnorar) {
          queryBuilder.whereNot({ uuid: uuidIgnorar });
        }
      })
      .first('uuid');

    if (existing) {
      throw new ConflictException(MENSAGEM_409_NOME);
    }
  }

  /**
   * Escrita que pode esbarrar no índice único de nome. A checagem do service
   * vem antes, mas numa corrida o banco recusa com `ER_DUP_ENTRY`, que vira o
   * mesmo 409. Outros erros seguem como estão.
   */
  private async comNomeUnico<T>(escrita: PromiseLike<T>): Promise<T> {
    try {
      return await escrita;
    } catch (erro) {
      if (ehNomeDuplicado(erro)) {
        throw new ConflictException(MENSAGEM_409_NOME);
      }
      throw erro;
    }
  }

  private async buscarAtivaOuFalhar(
    uuid: string,
    qb: Knex | Knex.Transaction,
  ): Promise<Transportadora> {
    const transportadora = await qb<Transportadora>(TABLE)
      .where({ uuid })
      .whereNull('deleted_at')
      .first();

    if (!transportadora) {
      throw new NotFoundException(
        `Transportadora com uuid ${uuid} não encontrada.`,
      );
    }

    return transportadora;
  }

  /**
   * Ativas do escopo de quem chama, em ordem de nome. O `uuid` desempata as
   * do mesmo nome em condomínios diferentes, que só o `super` vê juntas.
   */
  async findAll(user: JwtPayload): Promise<TransportadoraResposta[]> {
    const escopo = await this.escopoCondominio.resolver(user);
    const consulta = this.query.orderBy('nome', 'asc').orderBy('uuid', 'asc');
    this.escopoCondominio.restringirConsulta(
      consulta,
      'uuid_condominio',
      escopo,
    );

    return this.privacidade.mascararAutoria(
      await consulta.select(...this.colunasPara(user)),
      user,
    );
  }

  /**
   * Excluídas do escopo de quem chama, da mais recente para a mais antiga. O
   * `deleted_at` é TIMESTAMP sem frações: o `uuid` desempata as excluídas no
   * mesmo segundo, e a ordem não depende do plano da consulta.
   */
  async findRemoved(user: JwtPayload): Promise<TransportadoraResposta[]> {
    const escopo = await this.escopoCondominio.resolver(user);
    const consulta = this.knex<Transportadora>(TABLE)
      .whereNotNull('deleted_at')
      .orderBy('deleted_at', 'desc')
      .orderBy('uuid', 'asc');
    this.escopoCondominio.restringirConsulta(
      consulta,
      'uuid_condominio',
      escopo,
    );

    return this.privacidade.mascararAutoria(
      await consulta.select(...this.colunasPara(user)),
      user,
    );
  }

  /** Ativa por uuid: 404 se não existe e 403 se é de outro condomínio. */
  async findOne(
    uuid: string,
    user: JwtPayload,
  ): Promise<TransportadoraResposta> {
    const transportadora = await this.query
      .where({ uuid })
      .first<TransportadoraResposta | undefined>(...this.colunasPara(user));

    if (!transportadora) {
      throw new NotFoundException(
        `Transportadora com uuid ${uuid} não encontrada.`,
      );
    }

    this.escopoCondominio.assertMesmoCondominio(
      await this.escopoCondominio.resolver(user),
      transportadora.uuid_condominio,
      MENSAGEM_403_OUTRO_CONDOMINIO,
    );

    return this.privacidade.mascararAutoriaDe(transportadora, user);
  }

  /**
   * Cria no condomínio de quem chama (regra do #167, helper compartilhado): o
   * `admin` no próprio, e o `super` no informado ou no único condomínio. A
   * recusa vem antes do insert, na mesma transação: nada é gravado.
   */
  async create(
    dto: CreateTransportadoraDto,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<Transportadora> {
    const qb = trx ?? this.knex;
    const uuidCondominio = await resolverCondominioDeCriacao(
      await this.escopoCondominio.resolver(user, trx),
      dto.uuid_condominio,
      qb,
      MENSAGENS_CRIACAO,
    );

    await this.assertNomeDisponivel(dto.nome, uuidCondominio, qb);

    const uuid = randomUUID();
    await this.comNomeUnico(
      qb<Transportadora>(TABLE).insert({
        uuid,
        uuid_condominio: uuidCondominio,
        nome: dto.nome,
        created_by: user.email,
        updated_by: user.email,
      }),
    );

    return this.privacidade.mascararAutoriaDe(
      await this.buscarAtivaOuFalhar(uuid, qb),
      user,
      trx,
    );
  }

  async update(
    uuid: string,
    dto: UpdateTransportadoraDto,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<Transportadora> {
    const qb = trx ?? this.knex;
    const alvo = await this.alvoDaEscrita(uuid, user, trx, { excluida: false });

    if (dto.nome !== undefined) {
      await this.assertNomeDisponivel(dto.nome, alvo.uuid_condominio, qb, uuid);
    }

    await this.comNomeUnico(
      qb<Transportadora>(TABLE)
        .where({ uuid })
        .update({
          ...(dto.nome !== undefined && { nome: dto.nome }),
          updated_at: new Date(),
          updated_by: user.email,
        }),
    );

    return this.privacidade.mascararAutoriaDe(
      await this.buscarAtivaOuFalhar(uuid, qb),
      user,
      trx,
    );
  }

  async remove(
    uuid: string,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<void> {
    await this.alvoDaEscrita(uuid, user, trx, { excluida: false });

    await (trx ?? this.knex)<Transportadora>(TABLE).where({ uuid }).update({
      deleted_at: new Date(),
      deleted_by: user.email,
      updated_at: new Date(),
      updated_by: user.email,
    });
  }

  async restore(
    uuid: string,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<Transportadora> {
    const qb = trx ?? this.knex;
    const removida = await this.alvoDaEscrita(uuid, user, trx, {
      excluida: true,
    });

    await this.assertNomeDisponivel(
      removida.nome,
      removida.uuid_condominio,
      qb,
      uuid,
    );

    await qb<Transportadora>(TABLE).where({ uuid }).update({
      deleted_at: null,
      deleted_by: null,
      updated_at: new Date(),
      updated_by: user.email,
    });

    return this.privacidade.mascararAutoriaDe(
      await this.buscarAtivaOuFalhar(uuid, qb),
      user,
      trx,
    );
  }

  /**
   * Grava a lista padrão no condomínio informado, num insert só e na
   * transação recebida (a da criação do condomínio): se falhar, nada fica
   * gravado. Sem escopo de quem chama: o condomínio já foi decidido por quem
   * chama este método.
   */
  async copiarListaPadrao(
    uuidCondominio: string,
    trx: Knex.Transaction,
  ): Promise<void> {
    await trx<Transportadora>(TABLE).insert(
      TRANSPORTADORAS_PADRAO.map((nome) => ({
        uuid: randomUUID(),
        uuid_condominio: uuidCondominio,
        nome,
        created_by: AUTORIA_LISTA_PADRAO,
        updated_by: AUTORIA_LISTA_PADRAO,
      })),
    );
  }

  /** Só o `super` chega aqui (`@Roles` da rota): global, sem escopo. */
  async hardRemove(uuid: string, trx?: Knex.Transaction): Promise<void> {
    const qb = trx ?? this.knex;
    const transportadora = await qb<Transportadora>(TABLE)
      .where({ uuid })
      .first();

    if (!transportadora) {
      throw new NotFoundException(
        `Transportadora com uuid ${uuid} não encontrada.`,
      );
    }

    await qb<Transportadora>(TABLE).where({ uuid }).delete();
  }
}
