import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Knex } from 'knex';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { PrivacidadeRespostaService } from '../common/privacidade/privacidade-resposta.service';
import {
  MensagensCondominioDeCriacao,
  resolverCondominioDeCriacao,
} from '../common/tenant/condominio-de-criacao';
import { EscopoCondominioService } from '../common/tenant/escopo-condominio.service';
import { KNEX_CONNECTION } from '../database/database.constants';
import { Perfil } from '../usuarios/enums/perfil.enum';
import { CreateUnidadeDto } from './dto/create-unidade.dto';
import { FilterUnidadesDto } from './dto/filter-unidades.dto';
import { PaginationUnidadesDto } from './dto/pagination-unidades.dto';
import { Unidade } from './interfaces/unidade.interface';

const TABLE = 'unidades';
const DEFAULT_LIMIT = 50;
const DEFAULT_PAGE = 1;

const MENSAGEM_LEITURA_UNIDADE =
  'Seu perfil não possui permissão para acessar esta unidade.';
const MENSAGEM_ALTERACAO_UNIDADE =
  'Seu perfil não possui permissão para modificar esta unidade.';

/** 403 da regra de criação do #167, com o texto de unidades (card #259). */
const MENSAGENS_CRIACAO: MensagensCondominioDeCriacao = {
  semCondominio:
    'Seu perfil não possui permissão para criar unidades sem condomínio vinculado.',
  outroCondominio:
    'Seu perfil não possui permissão para criar unidades em outro condomínio.',
};

const mensagem409CodigoEmUso = (codigo: string) =>
  `A unidade '${codigo}' já existe neste condomínio.`;

/** A unidade excluída é restaurada, e não cadastrada de novo (#214). */
const mensagem409CodigoDeExcluida = (codigo: string) =>
  `A unidade '${codigo}' já existe neste condomínio, mas está excluída. Restaure-a em vez de cadastrá-la de novo.`;

/** Índice único `(uuid_condominio, unidade)` da Onda 3 (#159). */
const INDICE_UNICO_CODIGO = 'unidades_uuid_condominio_unidade_unique';

/**
 * `ER_DUP_ENTRY` no índice único do código. Confere o texto do driver
 * (`sqlMessage`), e não a `message` do knex, que começa com o SQL inteiro.
 */
function ehCodigoDuplicado(erro: unknown): boolean {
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

  return code === 'ER_DUP_ENTRY' && texto.includes(INDICE_UNICO_CODIGO);
}

/**
 * Código da unidade horizontal (decisão 1 do design do card #259): quadra e
 * lote com 2 dígitos cada, concatenados (quadra 1, lote 2 → `0102`), no
 * formato que o cadastro público e os apps antigos já usam.
 */
function quadraELoteComDoisDigitos(
  dto: Pick<CreateUnidadeDto, 'quadra' | 'lote'>,
): {
  quadra: string;
  lote: string;
  codigo: string;
} {
  const quadra = dto.quadra.padStart(2, '0');
  const lote = dto.lote.padStart(2, '0');
  return { quadra, lote, codigo: `${quadra}${lote}` };
}

/**
 * Unidades isoladas por condomínio (spec `isolamento-multitenant-unidades`,
 * card #208): o `super` é global; admin e portaria só listam, leem, excluem e
 * restauram unidades do próprio condomínio, e sem condomínio falham fechado
 * (lista vazia e 403 por id); o morador lê só a própria unidade.
 */
@Injectable()
export class UnidadesService {
  constructor(
    @Inject(KNEX_CONNECTION) private readonly knex: Knex,
    private readonly escopoCondominio: EscopoCondominioService,
    // A autoria do `super` sai como "plataforma" para quem não é `super`
    // (spec `privacidade-dados-em-respostas`, card #239).
    private readonly privacidade: PrivacidadeRespostaService,
  ) {}

  private get query() {
    return this.knex<Unidade>(TABLE).whereNull('deleted_at');
  }

  private resolvePagination(pagination: PaginationUnidadesDto): {
    page: number;
    limit: number;
    offset: number;
  } {
    const page = pagination.page ?? DEFAULT_PAGE;
    const limit = pagination.limit ?? DEFAULT_LIMIT;
    const offset = (page - 1) * limit;
    return { page, limit, offset };
  }

  private applyFilters(
    query: Knex.QueryBuilder<Unidade, Unidade[]>,
    filters: FilterUnidadesDto,
  ): void {
    if (filters.uuid) {
      query.andWhere('uuid', filters.uuid);
    }
    if (filters.uuid_condominio) {
      query.andWhere('uuid_condominio', filters.uuid_condominio);
    }
    if (filters.unidade) {
      query.andWhere('unidade', 'like', `%${filters.unidade}%`);
    }
    if (filters.quadra) {
      query.andWhere('quadra', 'like', `%${filters.quadra}%`);
    }
    if (filters.lote) {
      query.andWhere('lote', 'like', `%${filters.lote}%`);
    }
  }

  async findAll(
    pagination: PaginationUnidadesDto,
    user: JwtPayload,
  ): Promise<Unidade[]> {
    const { offset, limit } = this.resolvePagination(pagination);
    const query = this.query.select('*');
    this.escopoCondominio.restringirConsulta(
      query,
      'uuid_condominio',
      await this.escopoCondominio.resolver(user),
    );

    return this.privacidade.mascararAutoria(
      await query
        .orderBy('created_at', 'desc')
        .orderBy('uuid', 'asc')
        .offset(offset)
        .limit(limit),
      user,
    );
  }

  /**
   * O `uuid_condominio` do filtro soma-se ao escopo: o de outro condomínio dá
   * lista vazia (não 403, por ser listagem), e o `super` filtra qualquer um.
   */
  async findByFilters(
    filters: FilterUnidadesDto,
    user: JwtPayload,
  ): Promise<Unidade[]> {
    const { offset, limit } = this.resolvePagination(filters);
    const query = this.query.select('*');
    this.escopoCondominio.restringirConsulta(
      query,
      'uuid_condominio',
      await this.escopoCondominio.resolver(user),
    );
    this.applyFilters(query, filters);

    return this.privacidade.mascararAutoria(
      await query
        .orderBy('created_at', 'desc')
        .orderBy('uuid', 'asc')
        .offset(offset)
        .limit(limit),
      user,
    );
  }

  async findOne(uuid: string, user: JwtPayload): Promise<Unidade> {
    const unidade = await this.query.where({ uuid }).first();

    if (!unidade) {
      throw new NotFoundException(`Unidade com uuid ${uuid} não encontrada.`);
    }

    if (user.perfil === Perfil.MORADOR) {
      const usuario = await this.knex('usuarios')
        .where({ uuid: user.sub })
        .whereNull('deleted_at')
        .first<{ uuid_unidade: string }>('uuid_unidade');

      if (!usuario || usuario.uuid_unidade !== uuid) {
        throw new ForbiddenException(MENSAGEM_LEITURA_UNIDADE);
      }

      return this.privacidade.mascararAutoriaDe(unidade, user);
    }

    this.escopoCondominio.assertMesmoCondominio(
      await this.escopoCondominio.resolver(user),
      unidade.uuid_condominio,
      MENSAGEM_LEITURA_UNIDADE,
    );

    return this.privacidade.mascararAutoriaDe(unidade, user);
  }

  /**
   * Cria uma unidade (spec `cadastro-unidades`, card #259). O condomínio segue
   * a regra dos outros cadastros (`resolverCondominioDeCriacao`): o admin cria
   * só no próprio; o `super`, no informado ou no único não excluído. O código
   * não se repete no condomínio, nem com uma unidade excluída: o 409 orienta a
   * restauração. Roda na transação da auditoria: quando recusa, nada é gravado.
   */
  async create(
    dto: CreateUnidadeDto,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<Unidade> {
    const qb = trx ?? this.knex;
    const uuidCondominio = await resolverCondominioDeCriacao(
      await this.escopoCondominio.resolver(user, trx),
      dto.uuid_condominio,
      qb,
      MENSAGENS_CRIACAO,
    );
    const { quadra, lote, codigo } = quadraELoteComDoisDigitos(dto);

    // Inclusive as excluídas: o índice único também as considera.
    const existente = await qb<Unidade>(TABLE)
      .where({ uuid_condominio: uuidCondominio, unidade: codigo })
      .first('uuid', 'deleted_at');

    if (existente) {
      throw new ConflictException(
        existente.deleted_at
          ? mensagem409CodigoDeExcluida(codigo)
          : mensagem409CodigoEmUso(codigo),
      );
    }

    const uuid = randomUUID();
    try {
      await qb<Unidade>(TABLE).insert({
        uuid,
        uuid_condominio: uuidCondominio,
        unidade: codigo,
        quadra,
        lote,
        created_by: user.email,
        updated_by: user.email,
      });
    } catch (erro) {
      // Numa corrida, a checagem acima passa e o índice único recusa.
      if (ehCodigoDuplicado(erro)) {
        throw new ConflictException(mensagem409CodigoEmUso(codigo));
      }
      throw erro;
    }

    const criada = await qb<Unidade>(TABLE)
      .where({ uuid })
      .whereNull('deleted_at')
      .first();

    if (!criada) {
      throw new NotFoundException(`Unidade com uuid ${uuid} não encontrada.`);
    }

    return this.privacidade.mascararAutoriaDe(criada, user, trx);
  }

  async remove(
    uuid: string,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<void> {
    const qb = trx ?? this.knex;
    const unidade = await qb<Unidade>(TABLE)
      .where({ uuid })
      .whereNull('deleted_at')
      .first();

    if (!unidade) {
      throw new NotFoundException(`Unidade com uuid ${uuid} não encontrada.`);
    }

    this.escopoCondominio.assertMesmoCondominio(
      await this.escopoCondominio.resolver(user, trx),
      unidade.uuid_condominio,
      MENSAGEM_ALTERACAO_UNIDADE,
    );

    await qb<Unidade>(TABLE).where({ uuid }).update({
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
  ): Promise<Unidade> {
    const qb = trx ?? this.knex;
    const unidade = await qb<Unidade>(TABLE)
      .where({ uuid })
      .whereNotNull('deleted_at')
      .first();

    if (!unidade) {
      throw new NotFoundException(
        `Unidade com uuid ${uuid} não encontrada para restauração.`,
      );
    }

    this.escopoCondominio.assertMesmoCondominio(
      await this.escopoCondominio.resolver(user, trx),
      unidade.uuid_condominio,
      MENSAGEM_ALTERACAO_UNIDADE,
    );

    await qb<Unidade>(TABLE).where({ uuid }).update({
      deleted_at: null,
      deleted_by: null,
      updated_at: new Date(),
      updated_by: user.email,
    });

    const restaurada = await qb<Unidade>(TABLE)
      .where({ uuid })
      .whereNull('deleted_at')
      .first();

    if (!restaurada) {
      throw new NotFoundException(`Unidade com uuid ${uuid} não encontrada.`);
    }

    return this.privacidade.mascararAutoriaDe(restaurada, user, trx);
  }

  async hardRemove(uuid: string, trx?: Knex.Transaction): Promise<void> {
    const qb = trx ?? this.knex;
    const unidade = await qb<Unidade>(TABLE).where({ uuid }).first();

    if (!unidade) {
      throw new NotFoundException(`Unidade com uuid ${uuid} não encontrada.`);
    }

    await qb<Unidade>(TABLE).where({ uuid }).delete();
  }
}
