import {
  BadRequestException,
  ConflictException,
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
import { CreateEspacoDto } from './dto/create-espaco.dto';
import { UpdateEspacoDto } from './dto/update-espaco.dto';
import { mudouInformacoes, registrarHistorico } from './historico-espaco';
import { Espaco, EspacoResposta } from './interfaces/espaco.interface';
import {
  ConfiguracaoEspaco,
  erroDaTaxaDoPrazo,
  errosDaConfiguracao,
  horaCurta,
  normalizarConfiguracao,
} from './regras/configuracao-espaco';
import { limparTermosDeUso } from './regras/termos-de-uso';
import { MENSAGEM_SUPER_SEM_CONDOMINIO } from './reservas.constants';

const TABELA = 'espacos';

const MENSAGEM_403_OUTRO_CONDOMINIO =
  'Seu perfil não possui permissão para acessar espaços de outro condomínio.';

const MENSAGENS_CRIACAO: MensagensCondominioDeCriacao = {
  semCondominio:
    'Seu perfil não possui permissão para criar espaços sem condomínio vinculado.',
  outroCondominio:
    'Seu perfil não possui permissão para criar espaços em outro condomínio.',
};

const MENSAGEM_409_NOME = 'Já existe um espaço com este nome no condomínio.';

/** Índice único `(uuid_condominio, nome)` da migration de `espacos`. */
const INDICE_UNICO_NOME = 'espacos_uuid_condominio_nome_unique';

/** Colunas de autoria, que só quem gere os espaços recebe. */
const CAMPOS_AUTORIA = [
  'created_at',
  'created_by',
  'updated_at',
  'updated_by',
] as const;

/**
 * `ER_DUP_ENTRY` no índice único de nome, pelo texto do driver: a `message`
 * do knex começa com o SQL inteiro e citaria `nome` mesmo se a duplicidade
 * fosse em outra chave (mesmo critério de transportadoras).
 */
function ehNomeDuplicado(erro: unknown): boolean {
  if (typeof erro !== 'object' || erro === null) {
    return false;
  }

  const { code, sqlMessage } = erro as { code?: unknown; sqlMessage?: unknown };
  return (
    code === 'ER_DUP_ENTRY' &&
    typeof sqlMessage === 'string' &&
    sqlMessage.includes(INDICE_UNICO_NOME)
  );
}

/** A taxa (DECIMAL, texto no mysql2) como número. */
function numeroOuNulo(valor: string | number | null): number | null {
  return valor === null ? null : Number(valor);
}

/** Espaço com os tipos da resposta: booleanos, horas `HH:MM` e taxa numérica. */
export function normalizarEspaco(espaco: Espaco): EspacoResposta {
  return {
    ...espaco,
    ativo: Boolean(espaco.ativo),
    requer_aprovacao: Boolean(espaco.requer_aprovacao),
    exibir_quem_reservou: Boolean(espaco.exibir_quem_reservou),
    hora_abertura: horaCurta(espaco.hora_abertura),
    hora_fechamento: horaCurta(espaco.hora_fechamento),
    taxa_valor: numeroOuNulo(espaco.taxa_valor),
  };
}

/** A configuração (o que o modo decide) de um espaço gravado. */
function configuracaoDe(espaco: Espaco): ConfiguracaoEspaco {
  return {
    modo: espaco.modo,
    hora_abertura: espaco.hora_abertura,
    hora_fechamento: espaco.hora_fechamento,
    duracao_bloco_minutos: espaco.duracao_bloco_minutos,
    antecedencia_min_dias: espaco.antecedencia_min_dias,
    antecedencia_max_dias: espaco.antecedencia_max_dias,
    limite_tipo: espaco.limite_tipo,
    limite_valor: espaco.limite_valor,
    quem_pode_reservar: espaco.quem_pode_reservar,
    requer_aprovacao: Boolean(espaco.requer_aprovacao),
  };
}

/** O valor enviado no PATCH, ou o gravado quando o campo não veio. */
function novoOuAtual<T>(enviado: T | undefined, atual: T): T {
  return enviado === undefined ? atual : enviado;
}

/**
 * Espaços reserváveis de cada condomínio (change `reservas-de-espacos`, spec
 * `espacos-reservaveis` e `isolamento-multitenant-reservas`):
 * - o morador lista só os ativos do próprio condomínio; o admin, também os
 *   inativos; o `super`, os do condomínio que informar (400 sem ele);
 * - o admin cria e altera só no próprio condomínio, e o `super`, em qualquer
 *   um;
 * - o nome é único no condomínio (409), e a configuração de cada modo é
 *   validada sobre o estado final do espaço (400);
 * - os termos de uso (card #307, change `termos-de-uso-por-espaco`) são
 *   gravados limpos (`limparTermosDeUso`): só a formatação simples, sem
 *   atributos, e nulo quando não sobra texto. Vão em todas as respostas de
 *   espaço, a todos os perfis, e o PATCH sem eles mantém os gravados;
 * - a taxa, o prazo e os termos têm histórico próprio (card #308, change
 *   `ciencia-da-taxa-na-reserva`, design D2): a criação grava um registro, e
 *   a alteração, só quando um dos três muda, na mesma transação;
 * - não há exclusão: o admin desativa.
 *
 * O escopo vem do `EscopoCondominioService`, aplicado aqui, e não no
 * controller, para valer para qualquer chamador.
 */
@Injectable()
export class EspacosService {
  constructor(
    @Inject(KNEX_CONNECTION) private readonly knex: Knex,
    private readonly escopoCondominio: EscopoCondominioService,
    private readonly privacidade: PrivacidadeRespostaService,
  ) {}

  /**
   * Espaços como o `ator` os recebe: o morador sem a autoria, o admin com a
   * do `super` trocada por "plataforma", e o `super` com tudo.
   */
  private async paraResposta(
    espacos: Espaco[],
    ator: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<EspacoResposta[]> {
    const normalizados = espacos.map(normalizarEspaco);

    if (ator.perfil === Perfil.SUPER || ator.perfil === Perfil.ADMIN) {
      return this.privacidade.mascararAutoria(normalizados, ator, trx);
    }

    return normalizados.map((espaco) => {
      const semAutoria: Partial<EspacoResposta> = { ...espaco };
      for (const campo of CAMPOS_AUTORIA) {
        delete semAutoria[campo];
      }
      return semAutoria as EspacoResposta;
    });
  }

  private async umParaResposta(
    espaco: Espaco,
    ator: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<EspacoResposta> {
    const [resposta] = await this.paraResposta([espaco], ator, trx);
    return resposta;
  }

  /**
   * Espaço por uuid, lido na transação de quem o usa: 404 se não existe e 403
   * se é de outro condomínio (`mensagem403` troca a mensagem padrão, de
   * acesso, pela de quem usa o espaço). Com `travar`, a linha fica presa até o fim da
   * transação (`FOR UPDATE`): é a trava que serializa as escritas no espaço e
   * as reservas dele (design D4).
   */
  async alvoNoEscopo(
    uuid: string,
    user: JwtPayload,
    trx?: Knex.Transaction,
    opcoes: { travar?: boolean; mensagem403?: string } = {},
  ): Promise<Espaco> {
    const consulta = (trx ?? this.knex)<Espaco>(TABELA).where({ uuid });
    if (opcoes.travar) {
      consulta.forUpdate();
    }
    const espaco = await consulta.first();

    if (!espaco) {
      throw new NotFoundException(`Espaço com uuid ${uuid} não encontrado.`);
    }

    this.escopoCondominio.assertMesmoCondominio(
      await this.escopoCondominio.resolver(user, trx),
      espaco.uuid_condominio,
      opcoes.mensagem403 ?? MENSAGEM_403_OUTRO_CONDOMINIO,
    );

    return espaco;
  }

  /** 409 se o nome já é de outro espaço do mesmo condomínio. */
  private async assertNomeDisponivel(
    nome: string,
    uuidCondominio: string,
    qb: Knex | Knex.Transaction,
    uuidIgnorar?: string,
  ): Promise<void> {
    const existente = await qb<Espaco>(TABELA)
      .where({ nome, uuid_condominio: uuidCondominio })
      .modify((consulta) => {
        if (uuidIgnorar) {
          consulta.whereNot({ uuid: uuidIgnorar });
        }
      })
      .first('uuid');

    if (existente) {
      throw new ConflictException(MENSAGEM_409_NOME);
    }
  }

  /** Escrita que, numa corrida, pode esbarrar no índice único de nome. */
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

  /** A configuração validada (400 com todas as mensagens) e normalizada. */
  private configuracaoValida(config: ConfiguracaoEspaco): ConfiguracaoEspaco {
    const erros = errosDaConfiguracao(config);
    if (erros.length > 0) {
      throw new BadRequestException(erros);
    }
    return normalizarConfiguracao(config);
  }

  /**
   * 400 se o estado final tiver prazo de cancelamento sem taxa maior que zero
   * (card #306, spec `espacos-reservaveis`, "Taxa obrigatória com prazo de
   * cancelamento"). Na alteração, só é chamada quando o corpo traz a taxa ou
   * o prazo: o `PATCH { ativo }` de um espaço gravado antes da regra, com
   * prazo e sem taxa, continua aceito (inclusive o do app 1.5.0).
   */
  private assertTaxaDoPrazo(
    taxa: number | string | null,
    prazo: number | null,
  ): void {
    const erro = erroDaTaxaDoPrazo(taxa, prazo);
    if (erro) {
      throw new BadRequestException([erro]);
    }
  }

  async listar(
    user: JwtPayload,
    uuidCondominioInformado?: string,
  ): Promise<EspacoResposta[]> {
    const escopo = await this.escopoCondominio.resolver(user);
    const consulta = this.knex<Espaco>(TABELA)
      .orderBy('nome', 'asc')
      .orderBy('uuid', 'asc');

    if (escopo === null) {
      if (!uuidCondominioInformado) {
        throw new BadRequestException(MENSAGEM_SUPER_SEM_CONDOMINIO);
      }
      consulta.where('uuid_condominio', uuidCondominioInformado);
    } else {
      // Para os demais perfis, o filtro informado é ignorado: o escopo já é o
      // próprio condomínio.
      this.escopoCondominio.restringirConsulta(
        consulta,
        'uuid_condominio',
        escopo,
      );
    }

    if (user.perfil === Perfil.MORADOR) {
      consulta.where('ativo', true);
    }

    return this.paraResposta(await consulta.select('*'), user);
  }

  async criar(
    dto: CreateEspacoDto,
    user: JwtPayload,
    trx: Knex.Transaction,
  ): Promise<EspacoResposta> {
    const uuidCondominio = await resolverCondominioDeCriacao(
      await this.escopoCondominio.resolver(user, trx),
      dto.uuid_condominio,
      trx,
      MENSAGENS_CRIACAO,
    );

    const config = this.configuracaoValida({
      modo: dto.modo,
      hora_abertura: dto.hora_abertura ?? null,
      hora_fechamento: dto.hora_fechamento ?? null,
      duracao_bloco_minutos: dto.duracao_bloco_minutos ?? null,
      antecedencia_min_dias: dto.antecedencia_min_dias ?? null,
      antecedencia_max_dias: dto.antecedencia_max_dias ?? null,
      limite_tipo: dto.limite_tipo ?? null,
      limite_valor: dto.limite_valor ?? null,
      quem_pode_reservar: dto.quem_pode_reservar ?? null,
      requer_aprovacao: dto.requer_aprovacao ?? false,
    });
    this.assertTaxaDoPrazo(
      dto.taxa_valor ?? null,
      dto.prazo_cancelamento_sem_taxa_dias ?? null,
    );

    await this.assertNomeDisponivel(dto.nome, uuidCondominio, trx);

    const uuid = randomUUID();
    await this.comNomeUnico(
      trx<Espaco>(TABELA).insert({
        uuid,
        uuid_condominio: uuidCondominio,
        nome: dto.nome,
        ativo: dto.ativo ?? true,
        ...config,
        exibir_quem_reservou: dto.exibir_quem_reservou ?? false,
        capacidade_pessoas: dto.capacidade_pessoas ?? null,
        taxa_valor: dto.taxa_valor ?? null,
        prazo_cancelamento_sem_taxa_dias:
          dto.prazo_cancelamento_sem_taxa_dias ?? null,
        observacoes: dto.observacoes ?? null,
        // Sem o campo (o corpo da 1.5.0), o espaço nasce sem termos.
        termos_uso: limparTermosDeUso(dto.termos_uso ?? null),
        created_by: user.email,
        updated_by: user.email,
      }),
    );

    const criado = (await trx<Espaco>(TABELA).where({ uuid }).first())!;
    // Card #308: o histórico nasce com os valores gravados no espaço.
    await registrarHistorico(trx, criado, user.email);

    return this.umParaResposta(criado, user, trx);
  }

  /**
   * Altera o espaço: 404 → 403 de condomínio → 400 da configuração final →
   * 409 de nome. A linha fica travada durante a alteração, para duas
   * alterações simultâneas não gravarem juntas uma configuração que nenhuma
   * das duas validou. As reservas existentes não mudam. O histórico (card
   * #308) ganha um registro só quando a taxa, o prazo ou os termos gravados
   * mudam: o PATCH que reenvia os mesmos valores, como o do app 1.5.0, não
   * grava.
   */
  async alterar(
    uuid: string,
    dto: UpdateEspacoDto,
    user: JwtPayload,
    trx: Knex.Transaction,
  ): Promise<EspacoResposta> {
    const atual = await this.alvoNoEscopo(uuid, user, trx, { travar: true });
    const gravada = configuracaoDe(atual);

    const config = this.configuracaoValida({
      modo: novoOuAtual(dto.modo, gravada.modo),
      hora_abertura: novoOuAtual(dto.hora_abertura, gravada.hora_abertura),
      hora_fechamento: novoOuAtual(
        dto.hora_fechamento,
        gravada.hora_fechamento,
      ),
      duracao_bloco_minutos: novoOuAtual(
        dto.duracao_bloco_minutos,
        gravada.duracao_bloco_minutos,
      ),
      antecedencia_min_dias: novoOuAtual(
        dto.antecedencia_min_dias,
        gravada.antecedencia_min_dias,
      ),
      antecedencia_max_dias: novoOuAtual(
        dto.antecedencia_max_dias,
        gravada.antecedencia_max_dias,
      ),
      limite_tipo: novoOuAtual(dto.limite_tipo, gravada.limite_tipo),
      limite_valor: novoOuAtual(dto.limite_valor, gravada.limite_valor),
      quem_pode_reservar: novoOuAtual(
        dto.quem_pode_reservar,
        gravada.quem_pode_reservar,
      ),
      requer_aprovacao: novoOuAtual(
        dto.requer_aprovacao,
        gravada.requer_aprovacao,
      ),
    });
    if (
      dto.taxa_valor !== undefined ||
      dto.prazo_cancelamento_sem_taxa_dias !== undefined
    ) {
      this.assertTaxaDoPrazo(
        novoOuAtual(dto.taxa_valor, atual.taxa_valor),
        novoOuAtual(
          dto.prazo_cancelamento_sem_taxa_dias,
          atual.prazo_cancelamento_sem_taxa_dias,
        ),
      );
    }

    if (dto.nome !== undefined) {
      await this.assertNomeDisponivel(
        dto.nome,
        atual.uuid_condominio,
        trx,
        uuid,
      );
    }

    await this.comNomeUnico(
      trx<Espaco>(TABELA)
        .where({ uuid })
        .update({
          ...(dto.nome !== undefined && { nome: dto.nome }),
          ...(dto.ativo !== undefined && { ativo: dto.ativo }),
          ...config,
          // Não é regra de reserva (fica fora da configuração validada): o
          // PATCH sem o campo, como o da 1.5.0, mantém a opção gravada.
          exibir_quem_reservou: novoOuAtual(
            dto.exibir_quem_reservou,
            Boolean(atual.exibir_quem_reservou),
          ),
          ...(dto.capacidade_pessoas !== undefined && {
            capacidade_pessoas: dto.capacidade_pessoas,
          }),
          ...(dto.taxa_valor !== undefined && { taxa_valor: dto.taxa_valor }),
          ...(dto.prazo_cancelamento_sem_taxa_dias !== undefined && {
            prazo_cancelamento_sem_taxa_dias:
              dto.prazo_cancelamento_sem_taxa_dias,
          }),
          ...(dto.observacoes !== undefined && {
            observacoes: dto.observacoes,
          }),
          // Card #307: o PATCH sem os termos, como o do web e do app 1.5.0,
          // mantém os gravados; nulo (ou HTML sem texto) os apaga.
          ...(dto.termos_uso !== undefined && {
            termos_uso: limparTermosDeUso(dto.termos_uso),
          }),
          updated_at: new Date(),
          updated_by: user.email,
        }),
    );

    const gravado = (await trx<Espaco>(TABELA).where({ uuid }).first())!;
    if (mudouInformacoes(atual, gravado)) {
      await registrarHistorico(trx, gravado, user.email);
    }

    return this.umParaResposta(gravado, user, trx);
  }
}
