import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Knex } from 'knex';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { PrivacidadeRespostaService } from '../common/privacidade/privacidade-resposta.service';
import { dataDoBanco } from '../common/tempo/hora-local';
import {
  MensagensCondominioDeCriacao,
  resolverCondominioDeCriacao,
} from '../common/tenant/condominio-de-criacao';
import { EscopoCondominioService } from '../common/tenant/escopo-condominio.service';
import { KNEX_CONNECTION } from '../database/database.constants';
import {
  consultaReservasComRelacoes,
  itemDeAgenda,
  LinhaReservaComRelacoes,
  ordenarPorData,
  periodoDaLinha,
} from './consulta-reservas';
import { CreateBloqueioDto } from './dto/create-bloqueio.dto';
import { ModoEspaco } from './enums/modo-espaco.enum';
import { STATUS_ATIVOS } from './enums/status-reserva.enum';
import { EspacosService } from './espacos.service';
import { Bloqueio, BloqueioResposta } from './interfaces/bloqueio.interface';
import { Espaco } from './interfaces/espaco.interface';
import { ReservaAgendaItem } from './interfaces/reserva.interface';
import {
  bloqueioCobrePeriodo,
  diasParaMascara,
  mascaraParaDias,
} from './regras/bloqueio';
import { horaCurta } from './regras/configuracao-espaco';
import {
  DATA_SEM_TERMINO,
  MENSAGEM_403_USAR_ESPACO,
  MENSAGEM_SUPER_SEM_CONDOMINIO,
} from './reservas.constants';
import { TempoCondominioService } from './tempo-condominio.service';

const TABELA = 'espaco_bloqueios';

const MENSAGEM_403_OUTRO_CONDOMINIO =
  'Seu perfil não possui permissão para acessar bloqueios de outro condomínio.';

const MENSAGENS_CRIACAO: MensagensCondominioDeCriacao = {
  semCondominio:
    'Seu perfil não possui permissão para criar bloqueios sem condomínio vinculado.',
  outroCondominio:
    'Seu perfil não possui permissão para criar bloqueios em outro condomínio.',
};

const MENSAGEM_400_FIM_ANTES_DO_INICIO =
  'A data de fim não pode ser anterior à data de início.';

const MENSAGEM_400_ESPACO_DE_OUTRO_CONDOMINIO =
  'O espaço informado não pertence ao condomínio informado.';

/**
 * Recusas do bloqueio semanal e por faixa que não cabem no DTO (change
 * `bloqueios-recorrentes-por-horario`, design D6): a faixa depende do modo
 * do espaço.
 */
const MENSAGEM_400_ANUAL_E_SEMANAL =
  'O bloqueio não pode ser anual e semanal ao mesmo tempo.';

const MENSAGEM_400_FAIXA_SO_EM_HORARIO =
  'A faixa de horário só vale para o bloqueio de um espaço reservado por horário.';

/** Bloqueio com o nome do espaço, como a consulta devolve. */
type LinhaBloqueio = Bloqueio & { espaco_nome: string | null };

/** Vigência, repetição e faixa do bloqueio, como a resposta as mostra. */
type PeriodoDoBloqueio = Pick<
  BloqueioResposta,
  | 'data_inicio'
  | 'data_fim'
  | 'recorrente_anual'
  | 'dias_semana'
  | 'hora_inicio'
  | 'hora_fim'
>;

/**
 * O que a auditoria registra de um bloqueio removido: o período, com os dias
 * e a faixa (design D8), e o motivo.
 */
export type BloqueioRemovido = PeriodoDoBloqueio &
  Pick<BloqueioResposta, 'motivo'>;

/** Resposta da criação: o bloqueio e as reservas ativas que caem nele. */
export type BloqueioCriado = BloqueioResposta & {
  conflitos: ReservaAgendaItem[];
};

/**
 * Datas como AAAA-MM-DD, a máscara dos dias como a lista deles e as horas
 * como HH:MM (design D1).
 */
function periodoDoBloqueio(linha: Bloqueio): PeriodoDoBloqueio {
  return {
    data_inicio: dataDoBanco(linha.data_inicio),
    data_fim: dataDoBanco(linha.data_fim),
    recorrente_anual: Boolean(linha.recorrente_anual),
    dias_semana: mascaraParaDias(linha.dias_semana),
    hora_inicio: horaCurta(linha.hora_inicio),
    hora_fim: horaCurta(linha.hora_fim),
  };
}

function normalizarBloqueio(linha: LinhaBloqueio): BloqueioResposta {
  return {
    uuid: linha.uuid,
    uuid_condominio: linha.uuid_condominio,
    uuid_espaco: linha.uuid_espaco,
    espaco:
      linha.uuid_espaco === null
        ? null
        : { uuid: linha.uuid_espaco, nome: linha.espaco_nome ?? '' },
    ...periodoDoBloqueio(linha),
    motivo: linha.motivo,
    created_at: linha.created_at,
    created_by: linha.created_by,
    updated_at: linha.updated_at,
    updated_by: linha.updated_by,
  };
}

/**
 * Bloqueios de datas (change `reservas-de-espacos`, design D3, specs
 * `espacos-reservaveis` e `isolamento-multitenant-reservas`): só admin e
 * super, no próprio condomínio. Criar não cancela reservas: a resposta lista
 * as ativas que caem no período, para o admin decidir. O bloqueio pode ser
 * semanal e por faixa de horário (change `bloqueios-recorrentes-por-horario`).
 */
@Injectable()
export class BloqueiosService {
  constructor(
    @Inject(KNEX_CONNECTION) private readonly knex: Knex,
    private readonly escopoCondominio: EscopoCondominioService,
    private readonly espacos: EspacosService,
    private readonly privacidade: PrivacidadeRespostaService,
    private readonly tempo: TempoCondominioService,
  ) {}

  private consulta(qb: Knex | Knex.Transaction): Knex.QueryBuilder {
    return qb(`${TABELA} as b`)
      .leftJoin('espacos as e', 'e.uuid', 'b.uuid_espaco')
      .select('b.*', 'e.nome as espaco_nome');
  }

  private async paraResposta(
    linhas: LinhaBloqueio[],
    ator: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<BloqueioResposta[]> {
    return this.privacidade.mascararAutoria(
      linhas.map(normalizarBloqueio),
      ator,
      trx,
    );
  }

  /**
   * Bloqueios do condomínio de quem chama, por data de início. O `super`
   * informa `uuid_condominio` (400 sem ele); para o admin, o parâmetro é
   * ignorado.
   */
  async listar(
    user: JwtPayload,
    uuidCondominioInformado?: string,
  ): Promise<BloqueioResposta[]> {
    const escopo = await this.escopoCondominio.resolver(user);
    const consulta = this.consulta(this.knex)
      .orderBy('b.data_inicio', 'asc')
      .orderBy('b.uuid', 'asc');

    if (escopo === null) {
      if (!uuidCondominioInformado) {
        throw new BadRequestException(MENSAGEM_SUPER_SEM_CONDOMINIO);
      }
      consulta.where('b.uuid_condominio', uuidCondominioInformado);
    } else {
      this.escopoCondominio.restringirConsulta(
        consulta,
        'b.uuid_condominio',
        escopo,
      );
    }

    return this.paraResposta(await consulta, user);
  }

  /**
   * Cria o bloqueio e devolve os conflitos.
   *
   * Trava as linhas dos espaços bloqueados (o do bloqueio, ou todos os do
   * condomínio no bloqueio geral) antes de qualquer outra leitura da
   * transação, como a criação de reserva (design D4): uma reserva simultânea
   * ou vê o bloqueio e é recusada, ou é gravada antes e sai nos conflitos.
   * Por isso a escolha do condomínio é lida fora da transação.
   *
   * O semanal (`dias_semana`) sem `data_fim` vale sem término e grava
   * `DATA_SEM_TERMINO`; o que não é semanal, sem `data_fim`, continua de um
   * dia só. O semanal não pode ser anual, e a faixa de horário só vale no
   * bloqueio de um espaço do modo `horario` (400 nos dois casos; change
   * `bloqueios-recorrentes-por-horario`, design D2 e D6).
   */
  async criar(
    dto: CreateBloqueioDto,
    user: JwtPayload,
    trx: Knex.Transaction,
  ): Promise<BloqueioCriado> {
    const escopo = await this.escopoCondominio.resolver(user);
    let espaco: Espaco | null = null;

    if (dto.uuid_espaco) {
      espaco = await this.espacos.alvoNoEscopo(dto.uuid_espaco, user, trx, {
        travar: true,
        mensagem403: MENSAGEM_403_USAR_ESPACO,
      });
    }

    // O `super` que só informa o espaço bloqueia no condomínio dele.
    const uuidCondominio =
      escopo === null && espaco && !dto.uuid_condominio
        ? espaco.uuid_condominio
        : await resolverCondominioDeCriacao(
            escopo,
            dto.uuid_condominio,
            this.knex,
            MENSAGENS_CRIACAO,
          );

    if (espaco && espaco.uuid_condominio !== uuidCondominio) {
      throw new BadRequestException(MENSAGEM_400_ESPACO_DE_OUTRO_CONDOMINIO);
    }

    const semanal = Boolean(dto.dias_semana);
    // O DTO garante as duas horas ou nenhuma.
    const comFaixa = Boolean(dto.hora_inicio && dto.hora_fim);

    const dataFim =
      dto.data_fim ?? (semanal ? DATA_SEM_TERMINO : dto.data_inicio);
    if (dataFim < dto.data_inicio) {
      throw new BadRequestException(MENSAGEM_400_FIM_ANTES_DO_INICIO);
    }
    if (semanal && dto.recorrente_anual) {
      throw new BadRequestException(MENSAGEM_400_ANUAL_E_SEMANAL);
    }
    if (comFaixa && espaco?.modo !== ModoEspaco.HORARIO) {
      throw new BadRequestException(MENSAGEM_400_FAIXA_SO_EM_HORARIO);
    }

    if (!espaco) {
      // Bloqueio geral: trava cada espaço do condomínio pela chave primária,
      // em ordem de uuid, para pôr em fila as reservas de todos eles (design
      // D4). Os uuids são lidos antes, fora da transação e sem trava: a trava
      // continua sendo o primeiro comando dela (#188). Travar pela faixa do
      // índice único (uuid_condominio, nome) pegaria também os vãos do
      // índice, e seguraria o cadastro e a troca de nome de espaços do
      // condomínio, com risco de deadlock.
      const uuidsDosEspacos: string[] = await this.knex('espacos')
        .where('uuid_condominio', uuidCondominio)
        .orderBy('uuid', 'asc')
        .pluck('uuid');

      if (uuidsDosEspacos.length > 0) {
        await trx('espacos')
          .whereIn('uuid', uuidsDosEspacos)
          .orderBy('uuid', 'asc')
          .forUpdate()
          .select('uuid');
      }
    }

    const uuid = randomUUID();
    await trx(TABELA).insert({
      uuid,
      uuid_condominio: uuidCondominio,
      uuid_espaco: espaco?.uuid ?? null,
      data_inicio: dto.data_inicio,
      data_fim: dataFim,
      recorrente_anual: dto.recorrente_anual ?? false,
      dias_semana: dto.dias_semana ? diasParaMascara(dto.dias_semana) : null,
      hora_inicio: comFaixa ? dto.hora_inicio : null,
      hora_fim: comFaixa ? dto.hora_fim : null,
      motivo: dto.motivo,
      created_by: user.email,
      updated_by: user.email,
    });

    const linha = (await this.consulta(trx)
      .where('b.uuid', uuid)
      .first()) as LinhaBloqueio;
    const [bloqueio] = await this.paraResposta([linha], user, trx);

    return {
      ...bloqueio,
      conflitos: await this.conflitos(bloqueio, user, trx),
    };
  }

  /**
   * Reservas ativas (pendentes ou confirmadas), de hoje em diante na data do
   * condomínio, que caem no bloqueio: do espaço, ou de todos os espaços do
   * condomínio no bloqueio geral; no semanal, só nos dias marcados, e, com
   * faixa, só as que a sobrepõem (change `bloqueios-recorrentes-por-horario`,
   * design D7). O semanal sem término não varre nada a mais: as reservas só
   * existem até a antecedência máxima dos espaços.
   */
  private async conflitos(
    bloqueio: BloqueioResposta,
    user: JwtPayload,
    trx: Knex.Transaction,
  ): Promise<ReservaAgendaItem[]> {
    const agora = await this.tempo.agoraNo(bloqueio.uuid_condominio, trx);
    const hoje = agora.data;
    const consulta = consultaReservasComRelacoes(trx)
      .where('r.uuid_condominio', bloqueio.uuid_condominio)
      .whereIn('r.status', STATUS_ATIVOS)
      .where('r.data', '>=', hoje);

    if (bloqueio.uuid_espaco !== null) {
      consulta.where('r.uuid_espaco', bloqueio.uuid_espaco);
    }
    if (!bloqueio.recorrente_anual) {
      consulta.whereBetween('r.data', [
        bloqueio.data_inicio,
        bloqueio.data_fim,
      ]);
    }

    const linhas = (await ordenarPorData(
      consulta,
    )) as LinhaReservaComRelacoes[];

    return linhas
      .filter((linha) => bloqueioCobrePeriodo(bloqueio, periodoDaLinha(linha)))
      .map((linha) => itemDeAgenda(linha, user, agora));
  }

  /**
   * Remove o bloqueio (exclusão física): 404 se não existe e 403 se é de
   * outro condomínio. Devolve o bloqueio removido, para a auditoria.
   */
  async remover(
    uuid: string,
    user: JwtPayload,
    trx: Knex.Transaction,
  ): Promise<BloqueioRemovido> {
    // Trava só a linha do bloqueio: duas remoções simultâneas dão 204 e 404.
    const bloqueio = await trx<Bloqueio>(TABELA)
      .where({ uuid })
      .forUpdate()
      .first();

    if (!bloqueio) {
      throw new NotFoundException(`Bloqueio com uuid ${uuid} não encontrado.`);
    }

    this.escopoCondominio.assertMesmoCondominio(
      await this.escopoCondominio.resolver(user, trx),
      bloqueio.uuid_condominio,
      MENSAGEM_403_OUTRO_CONDOMINIO,
    );

    await trx(TABELA).where({ uuid }).del();

    return { ...periodoDoBloqueio(bloqueio), motivo: bloqueio.motivo };
  }
}
