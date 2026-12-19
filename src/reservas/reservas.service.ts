import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Knex } from 'knex';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { PaginatedResult } from '../common/interfaces/paginated-result.interface';
import {
  DataHoraLocal,
  dataDoBanco,
  somarMeses,
} from '../common/tempo/hora-local';
import {
  EscopoCondominioService,
  SEM_CONDOMINIO,
} from '../common/tenant/escopo-condominio.service';
import { KNEX_CONNECTION } from '../database/database.constants';
import { excecaoModuloInativo } from '../modulos/modulo-ativo.guard';
import { ModulosService } from '../modulos/modulos.service';
import { Perfil } from '../usuarios/enums/perfil.enum';
import { VinculoMorador } from '../usuarios/enums/vinculo-morador.enum';
import {
  consultaReservasComRelacoes,
  itemDeAgenda,
  itemDoMorador,
  LinhaReservaComRelacoes,
  ordenarPorData,
  periodoDaLinha,
  quemReservou,
} from './consulta-reservas';
import { AgendaQueryDto, LIMITE_PADRAO_AGENDA } from './dto/agenda-query.dto';
import { CreateReservaEmNomeDeMoradorDto } from './dto/create-reserva-em-nome-de-morador.dto';
import { CreateReservaDto } from './dto/create-reserva.dto';
import { ModoEspaco } from './enums/modo-espaco.enum';
import { StatusReserva, STATUS_ATIVOS } from './enums/status-reserva.enum';
import { normalizarEspaco, EspacosService } from './espacos.service';
import { excecaoDaRecusa } from './excecao-recusa';
import { registroVigente } from './historico-espaco';
import { Bloqueio } from './interfaces/bloqueio.interface';
import { Espaco, EspacoResposta } from './interfaces/espaco.interface';
import {
  BlocoDisponibilidade,
  Disponibilidade,
  Reserva,
  ReservadoPor,
  ReservaAgendaItem,
  ReservaMoradorItem,
  SituacaoBloco,
} from './interfaces/reserva.interface';
import {
  BloqueioRegra,
  bloqueioDoPeriodo,
  mascaraParaDias,
} from './regras/bloqueio';
import { exigeCiencia } from './regras/ciencia-taxa';
import { horaCurta } from './regras/configuracao-espaco';
import {
  avaliarPedido,
  blocosDoDia,
  jaComecou,
  jaTerminou,
  PedidoReserva,
  PeriodoReserva,
  recusaDeBloqueioDoDia,
  recusaDeDias,
  recusaDeEspaco,
  recusaDeVinculo,
  sobrepoe,
} from './regras/regras-reserva';
import {
  MENSAGEM_403_USAR_ESPACO,
  MENSAGEM_SUPER_SEM_CONDOMINIO,
  MESES_HISTORICO_MINHAS,
} from './reservas.constants';
import { TempoCondominioService } from './tempo-condominio.service';

const TABELA = 'reservas';

const MENSAGEM_403_OUTRO_CONDOMINIO =
  'Seu perfil não possui permissão para acessar reservas de outro condomínio.';

const MENSAGEM_403_SO_O_AUTOR = 'Só quem fez a reserva pode cancelá-la.';

const MENSAGEM_403_UNIDADE_ANTERIOR =
  'A reserva é da sua unidade anterior. Peça o cancelamento à administração.';

const MENSAGEM_400_NAO_ATIVA =
  'Só reservas pendentes ou confirmadas podem ser canceladas.';

const MENSAGEM_400_COMECOU =
  'A reserva já começou e não pode mais ser cancelada pelo morador.';

const MENSAGEM_400_TERMINOU =
  'A reserva já terminou e não pode mais ser cancelada.';

const MENSAGEM_400_MOTIVO_CANCELAMENTO = 'Informe o motivo do cancelamento.';

const MENSAGEM_400_NAO_PENDENTE =
  'Só reservas pendentes podem ser aprovadas ou recusadas.';

const MENSAGEM_400_DECISAO_TERMINOU =
  'A reserva já terminou e não pode mais ser aprovada ou recusada.';

/** Decisão do admin ou do super sobre uma reserva pendente. */
export type Decisao =
  | { status: StatusReserva.CONFIRMADA }
  | { status: StatusReserva.RECUSADA; motivo: string };

/**
 * Resultado de cancelar, aprovar, recusar ou reservar pela administração: a
 * reserva como quem chama a vê, a linha gravada e o nome do espaço (para o
 * aviso ao morador).
 */
export interface ReservaAlterada<T> {
  resposta: T;
  reserva: Reserva;
  espacoNome: string;
}

const MENSAGEM_400_PERIODO_INVERTIDO =
  'A data final (ate) não pode ser anterior à inicial (de).';

const MENSAGEM_400_SEM_UNIDADE =
  'Seu cadastro não tem unidade vinculada. Procure a administração do condomínio.';

/**
 * 400 do morador que envia `ciente_taxa: false` num espaço com taxa maior
 * que zero (card #308, change `ciencia-da-taxa-na-reserva`, design D5).
 */
const MENSAGEM_400_CIENCIA_TAXA =
  'Para reservar este espaço, é preciso declarar ciência da taxa de uso.';

/**
 * Respostas sobre o morador escolhido na reserva pela administração (change
 * `reserva-pela-administracao`, design D4).
 */
const MENSAGEM_404_MORADOR = 'Morador não encontrado.';

const MENSAGEM_403_MORADOR_OUTRO_CONDOMINIO =
  'Seu perfil não possui permissão para reservar em nome de morador de outro condomínio.';

const MENSAGEM_400_NAO_MORADOR = 'O usuário escolhido não é morador.';

const MENSAGEM_400_MORADOR_NAO_APROVADO =
  'O morador não está com o acesso aprovado.';

const MENSAGEM_400_MORADOR_SEM_UNIDADE = 'O morador não tem unidade vinculada.';

/**
 * Morador dono da reserva: quem reserva para a própria unidade, ou o
 * escolhido pela administração. As regras usam o vínculo e a unidade dele.
 */
interface MoradorDaReserva {
  uuid: string;
  uuid_unidade: string;
  vinculo: VinculoMorador | null;
}

/** Usuário escolhido pela administração, como lido do banco. */
interface UsuarioEscolhido {
  uuid: string;
  perfil: Perfil;
  aproved_at: Date | null;
  deleted_at: Date | null;
  uuid_condominio: string | null;
  uuid_unidade: string | null;
  vinculo: VinculoMorador | null;
}

/**
 * Como a reserva é gravada: `autor` é o e-mail de quem chama, e
 * `registradaPor`, o uuid de quem registra a reserva pela administração
 * (design D2 e D5): com ele, a reserva nasce `confirmada`, decidida por quem
 * a registrou, agora, mesmo no espaço com aprovação.
 *
 * `ciencia` é a ciência da taxa declarada pelo morador, já pronta (card
 * #308, change `ciencia-da-taxa-na-reserva`, design D5 e D6): o registro do
 * histórico do espaço vigente. A reserva grava a referência e o instante da
 * ciência, o do banco no mesmo INSERT (igual ao `created_at`). Sem ela, os
 * dois ficam nulos, como na reserva pela administração.
 */
interface GravacaoReserva {
  autor: string;
  registradaPor?: string;
  ciencia?: { uuid_historico_espaco: string };
}

/**
 * Reserva ativa que ocupa o espaço no dia, na disponibilidade: o período, a
 * unidade e, só no espaço com `exibir_quem_reservou`, quem reservou (change
 * `exibir-quem-reservou-por-espaco`, design D2).
 */
interface Ocupacao extends PeriodoReserva {
  uuid_unidade: string;
  reservado_por: ReservadoPor | null;
}

/**
 * Reservas de espaços (change `reservas-de-espacos`, design D4 e D5, spec
 * `reservas-de-espacos`). As regras ficam em `regras/regras-reserva.ts`; aqui
 * ficam as leituras, a trava e a gravação.
 */
@Injectable()
export class ReservasService {
  constructor(
    @Inject(KNEX_CONNECTION) private readonly knex: Knex,
    private readonly escopoCondominio: EscopoCondominioService,
    private readonly espacos: EspacosService,
    private readonly tempo: TempoCondominioService,
    private readonly modulos: ModulosService,
  ) {}

  /**
   * Bloqueios que podem cobrir a data no espaço (gerais e do espaço): o
   * anual, ou o que tem a data na vigência (o semanal sem término vai até
   * `DATA_SEM_TERMINO`). Os dias da semana e a faixa (change
   * `bloqueios-recorrentes-por-horario`, design D1) ficam para a regra pura.
   */
  private async bloqueiosDoEspaco(
    espaco: Pick<Espaco, 'uuid' | 'uuid_condominio'>,
    data: string,
    qb: Knex | Knex.Transaction,
  ): Promise<BloqueioRegra[]> {
    const bloqueios = await qb<Bloqueio>('espaco_bloqueios')
      .where('uuid_condominio', espaco.uuid_condominio)
      .where((q) => {
        q.whereNull('uuid_espaco').orWhere('uuid_espaco', espaco.uuid);
      })
      .where((q) => {
        q.where('recorrente_anual', true).orWhere((intervalo) => {
          intervalo
            .where('data_inicio', '<=', data)
            .where('data_fim', '>=', data);
        });
      })
      .select(
        'uuid_espaco',
        'data_inicio',
        'data_fim',
        'recorrente_anual',
        'dias_semana',
        'hora_inicio',
        'hora_fim',
        'motivo',
      );

    return bloqueios.map((bloqueio) => ({
      uuid_espaco: bloqueio.uuid_espaco,
      data_inicio: dataDoBanco(bloqueio.data_inicio),
      data_fim: dataDoBanco(bloqueio.data_fim),
      recorrente_anual: Boolean(bloqueio.recorrente_anual),
      dias_semana: mascaraParaDias(bloqueio.dias_semana),
      hora_inicio: horaCurta(bloqueio.hora_inicio),
      hora_fim: horaCurta(bloqueio.hora_fim),
      motivo: bloqueio.motivo,
    }));
  }

  /** Períodos das reservas ativas da consulta. */
  private async periodosAtivos(
    consulta: Knex.QueryBuilder<Reserva>,
  ): Promise<PeriodoReserva[]> {
    const linhas = await consulta
      .whereIn('status', STATUS_ATIVOS)
      .select('data', 'hora_inicio', 'hora_fim');

    return linhas.map(periodoDaLinha);
  }

  /** Unidade e vínculo de quem chama, lidos do banco. */
  private async moradorDe(
    user: JwtPayload,
    qb: Knex | Knex.Transaction,
  ): Promise<{ uuid_unidade: string | null; vinculo: VinculoMorador | null }> {
    const morador = await qb('usuarios')
      .where({ uuid: user.sub })
      .first<
        | { uuid_unidade: string | null; vinculo: VinculoMorador | null }
        | undefined
      >('uuid_unidade', 'vinculo');

    return morador ?? { uuid_unidade: null, vinculo: null };
  }

  /**
   * Reservas ativas do espaço na data (change
   * `exibir-quem-reservou-por-espaco`, design D2). Com
   * `exibir_quem_reservou` desligado, a consulta de sempre, sem nada de quem
   * reservou. Ligado, a da agenda (`consultaReservasComRelacoes`), na ordem
   * de hora de início e uuid, com `quemReservou`. O espaço já foi conferido
   * no escopo de quem chama, e as reservas dele são do condomínio dele: o
   * filtro pelo espaço basta.
   */
  private async ocupadasNoDia(
    espaco: Pick<EspacoResposta, 'uuid' | 'exibir_quem_reservou'>,
    data: string,
  ): Promise<Ocupacao[]> {
    if (!espaco.exibir_quem_reservou) {
      const linhas = await this.knex<Reserva>(TABELA)
        .where({ uuid_espaco: espaco.uuid, data })
        .whereIn('status', STATUS_ATIVOS)
        .select('data', 'hora_inicio', 'hora_fim', 'uuid_unidade');

      return linhas.map((linha) => ({
        ...periodoDaLinha(linha),
        uuid_unidade: linha.uuid_unidade,
        reservado_por: null,
      }));
    }

    const linhas = (await ordenarPorData(
      consultaReservasComRelacoes(this.knex)
        .where('r.uuid_espaco', espaco.uuid)
        .where('r.data', data)
        .whereIn('r.status', STATUS_ATIVOS),
    )) as LinhaReservaComRelacoes[];

    return linhas.map((linha) => ({
      ...periodoDaLinha(linha),
      uuid_unidade: linha.uuid_unidade,
      reservado_por: quemReservou(linha),
    }));
  }

  /**
   * Disponibilidade do espaço na data, para morador, admin e super: hoje no
   * condomínio, se a data é reservável (e, se não, o motivo) e os blocos do
   * dia. Ao morador, o bloco ocupado só diz se é da unidade dele; no espaço
   * com `exibir_quem_reservou`, o bloco ocupado diz também, a todos, o nome e
   * a unidade de quem reservou (`reservado_por`).
   *
   * Bloqueios (change `bloqueios-recorrentes-por-horario`, design D5): o de
   * dia inteiro, semanal ou não, torna a data não reservável, como sempre. A
   * faixa de horário, no modo `horario`, deixa a data reservável e marca os
   * blocos que ela sobrepõe e que ainda não começaram: `ocupado` (o valor que
   * o app 1.5.0 já entende), com `bloqueado` e `motivo_bloqueio`, sem dizer
   * de quem é uma reserva feita antes do bloqueio no mesmo bloco (ela sai nos
   * conflitos do bloqueio). Os demais blocos trazem `bloqueado` falso.
   */
  async disponibilidade(
    uuidEspaco: string,
    data: string,
    user: JwtPayload,
  ): Promise<Disponibilidade> {
    const espaco = normalizarEspaco(
      await this.espacos.alvoNoEscopo(uuidEspaco, user),
    );
    const agora = await this.tempo.agoraNo(espaco.uuid_condominio);
    const morador =
      user.perfil === Perfil.MORADOR
        ? await this.moradorDe(user, this.knex)
        : null;

    const bloqueios = await this.bloqueiosDoEspaco(espaco, data, this.knex);

    const recusa =
      recusaDeEspaco(espaco) ??
      (morador ? recusaDeVinculo(espaco, morador.vinculo) : null) ??
      recusaDeDias(espaco, data, agora) ??
      recusaDeBloqueioDoDia(espaco, data, bloqueios);

    const ocupadas = await this.ocupadasNoDia(espaco, data);

    const horarios: Array<Pick<PeriodoReserva, 'hora_inicio' | 'hora_fim'>> =
      espaco.modo === ModoEspaco.HORARIO
        ? blocosDoDia(espaco)
        : espaco.modo === ModoEspaco.DIA_INTEIRO
          ? [{ hora_inicio: null, hora_fim: null }]
          : [];

    const blocos = horarios.map((horario): BlocoDisponibilidade => {
      const periodo: PeriodoReserva = { data, ...horario };
      const passado = jaComecou(periodo, agora);

      // A faixa bloqueada que o bloco ainda não começado sobrepõe. Só no modo
      // `horario`: fora dele, a faixa fecha o dia inteiro, na recusa da data
      // (design D3).
      const faixa =
        !passado && espaco.modo === ModoEspaco.HORARIO
          ? bloqueioDoPeriodo(bloqueios, espaco.uuid, periodo)
          : undefined;
      if (faixa) {
        return {
          hora_inicio: periodo.hora_inicio,
          hora_fim: periodo.hora_fim,
          situacao: 'ocupado',
          da_minha_unidade: false,
          reservado_por: null,
          bloqueado: true,
          motivo_bloqueio: faixa.motivo,
        };
      }

      const sobre = ocupadas.filter((o) => sobrepoe(periodo, o));
      const situacao: SituacaoBloco = passado
        ? 'passado'
        : sobre.length > 0
          ? 'ocupado'
          : 'livre';
      // A reserva da unidade de quem chama, só para o morador com unidade.
      const daMinhaUnidade = morador?.uuid_unidade
        ? sobre.find((o) => o.uuid_unidade === morador.uuid_unidade)
        : undefined;

      return {
        hora_inicio: periodo.hora_inicio,
        hora_fim: periodo.hora_fim,
        situacao,
        da_minha_unidade: daMinhaUnidade !== undefined,
        // Só o bloco ocupado diz quem reservou. Pela regra de sobreposição há
        // uma reserva só, salvo reservas de antes de uma mudança nos blocos
        // (duração, abertura ou modo): aí, ao morador, a da unidade dele (a de
        // `da_minha_unidade`, para os dois não se contradizerem); aos demais,
        // a primeira que cobre o bloco, por hora de início e uuid.
        reservado_por:
          situacao === 'ocupado'
            ? (daMinhaUnidade ?? sobre[0]).reservado_por
            : null,
        bloqueado: false,
        motivo_bloqueio: null,
      };
    });

    return {
      hoje: agora.data,
      data,
      uuid_espaco: espaco.uuid,
      modo: espaco.modo,
      reservavel: recusa === null,
      codigo: recusa?.codigo ?? null,
      motivo: recusa?.mensagem ?? null,
      blocos,
    };
  }

  /**
   * Reservas da unidade do morador, de todos os status e de qualquer
   * morador dela: primeiro as que ainda não terminaram, em ordem
   * cronológica; depois as terminadas, da mais recente para a mais antiga.
   */
  async minhas(user: JwtPayload): Promise<ReservaMoradorItem[]> {
    const escopo = await this.escopoCondominio.resolver(user);
    const morador = await this.moradorDe(user, this.knex);

    if (!morador.uuid_unidade || escopo === null || escopo === SEM_CONDOMINIO) {
      return [];
    }

    // Só a data entra no corte: as não encerradas são de hoje em diante, e
    // as encerradas valem pelos últimos 12 meses (spec, "Histórico antigo").
    const agora = await this.tempo.agoraNo(escopo);
    const consulta = consultaReservasComRelacoes(this.knex)
      .where('r.uuid_unidade', morador.uuid_unidade)
      .where('r.data', '>=', somarMeses(agora.data, -MESES_HISTORICO_MINHAS));
    this.escopoCondominio.restringirConsulta(
      consulta,
      'r.uuid_condominio',
      escopo,
    );

    const itens = ((await consulta) as LinhaReservaComRelacoes[]).map((linha) =>
      itemDoMorador(linha, user, agora),
    );

    const chave = (item: ReservaMoradorItem) =>
      `${item.data} ${item.hora_inicio ?? '00:00'}`;
    const cronologica = (a: ReservaMoradorItem, b: ReservaMoradorItem) =>
      chave(a).localeCompare(chave(b)) || a.uuid.localeCompare(b.uuid);
    const recente = (a: ReservaMoradorItem, b: ReservaMoradorItem) =>
      chave(b).localeCompare(chave(a)) || a.uuid.localeCompare(b.uuid);

    return [
      ...itens.filter((item) => !item.encerrada).sort(cronologica),
      ...itens.filter((item) => item.encerrada).sort(recente),
    ];
  }

  /**
   * Agenda do condomínio para admin e super: filtros por período, espaço e
   * status, paginada e ordenada por data, hora de início e uuid. O `super`
   * informa `uuid_condominio` (400 sem ele).
   */
  async agenda(
    query: AgendaQueryDto,
    user: JwtPayload,
  ): Promise<PaginatedResult<ReservaAgendaItem>> {
    if (query.de && query.ate && query.ate < query.de) {
      throw new BadRequestException(MENSAGEM_400_PERIODO_INVERTIDO);
    }

    const escopo = await this.escopoCondominio.resolver(user);
    const consulta = consultaReservasComRelacoes(this.knex);

    if (escopo === null) {
      if (!query.uuid_condominio) {
        throw new BadRequestException(MENSAGEM_SUPER_SEM_CONDOMINIO);
      }
      consulta.where('r.uuid_condominio', query.uuid_condominio);
    } else {
      this.escopoCondominio.restringirConsulta(
        consulta,
        'r.uuid_condominio',
        escopo,
      );
    }

    if (query.de) {
      consulta.where('r.data', '>=', query.de);
    }
    if (query.ate) {
      consulta.where('r.data', '<=', query.ate);
    }
    if (query.uuid_espaco) {
      consulta.where('r.uuid_espaco', query.uuid_espaco);
    }
    if (query.status) {
      consulta.where('r.status', query.status);
    }

    const page = query.page ?? 1;
    const limit = query.limit ?? LIMITE_PADRAO_AGENDA;

    const contagem = await consulta
      .clone()
      .clearSelect()
      .clearOrder()
      .count<{ count: string | number }>('r.uuid as count')
      .first();
    const total = Number(contagem?.count ?? 0);

    const linhas = (await ordenarPorData(consulta)
      .offset((page - 1) * limit)
      .limit(limit)) as LinhaReservaComRelacoes[];

    // Todas as linhas são do mesmo condomínio (o de quem chama, ou o que o
    // `super` informou): um só "agora" para o `encerrada`.
    const agora =
      linhas.length > 0
        ? await this.tempo.agoraNo(linhas[0].uuid_condominio)
        : null;

    return {
      data: agora
        ? linhas.map((linha) => itemDeAgenda(linha, user, agora))
        : [],
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  /** A reserva como o morador a vê. */
  async itemDoMorador(
    uuid: string,
    user: JwtPayload,
    agora: DataHoraLocal,
    trx?: Knex.Transaction,
  ): Promise<ReservaMoradorItem> {
    const linha = (await consultaReservasComRelacoes(trx ?? this.knex)
      .where('r.uuid', uuid)
      .first()) as LinhaReservaComRelacoes;

    return itemDoMorador(linha, user, agora);
  }

  /** A reserva como quem chama a vê: morador ou admin/super. */
  private async resposta(
    uuid: string,
    user: JwtPayload,
    agora: DataHoraLocal,
    trx: Knex.Transaction,
  ): Promise<ReservaMoradorItem | ReservaAgendaItem> {
    const linha = (await consultaReservasComRelacoes(trx)
      .where('r.uuid', uuid)
      .first()) as LinhaReservaComRelacoes;

    return user.perfil === Perfil.MORADOR
      ? itemDoMorador(linha, user, agora)
      : itemDeAgenda(linha, user, agora);
  }

  /** 404 se não existe e 403 se é de outro condomínio. */
  private async assertNoEscopo(
    reserva: Reserva | undefined,
    uuid: string,
    user: JwtPayload,
    trx: Knex.Transaction,
  ): Promise<Reserva> {
    if (!reserva) {
      throw new NotFoundException(`Reserva com uuid ${uuid} não encontrada.`);
    }

    this.escopoCondominio.assertMesmoCondominio(
      await this.escopoCondominio.resolver(user, trx),
      reserva.uuid_condominio,
      MENSAGEM_403_OUTRO_CONDOMINIO,
    );

    return reserva;
  }

  private async nomeDoEspaco(
    uuidEspaco: string,
    trx: Knex.Transaction,
  ): Promise<string> {
    const espaco = await trx<Espaco>('espacos')
      .where({ uuid: uuidEspaco })
      .first('nome');
    return espaco?.nome ?? '';
  }

  /**
   * Cancela a reserva (spec `reservas-de-espacos`). Sem a trava do espaço
   * (design D4: só libera recursos), mas com a da linha da reserva, para
   * decisões simultâneas não gravarem por cima uma da outra.
   * - morador: só o autor, ainda vinculado à unidade da reserva, e antes do
   *   início; o motivo é opcional;
   * - admin e super: do próprio condomínio, com motivo, antes do fim.
   */
  async cancelar(
    uuid: string,
    motivoInformado: string | undefined,
    user: JwtPayload,
    trx: Knex.Transaction,
  ): Promise<ReservaAlterada<ReservaMoradorItem | ReservaAgendaItem>> {
    const reserva = await this.assertNoEscopo(
      await trx<Reserva>(TABELA).where({ uuid }).forUpdate().first(),
      uuid,
      user,
      trx,
    );
    const motivo = motivoInformado || null;
    const ehMorador = user.perfil === Perfil.MORADOR;

    if (ehMorador) {
      if (reserva.uuid_usuario !== user.sub) {
        throw new ForbiddenException(MENSAGEM_403_SO_O_AUTOR);
      }
      const morador = await this.moradorDe(user, trx);
      if (morador.uuid_unidade !== reserva.uuid_unidade) {
        throw new ForbiddenException(MENSAGEM_403_UNIDADE_ANTERIOR);
      }
    } else if (!motivo) {
      throw new BadRequestException(MENSAGEM_400_MOTIVO_CANCELAMENTO);
    }

    if (!STATUS_ATIVOS.includes(reserva.status)) {
      throw new BadRequestException(MENSAGEM_400_NAO_ATIVA);
    }

    const agora = await this.tempo.agoraNo(reserva.uuid_condominio, trx);
    const periodo = periodoDaLinha(reserva);
    if (ehMorador && jaComecou(periodo, agora)) {
      throw new BadRequestException(MENSAGEM_400_COMECOU);
    }
    if (!ehMorador && jaTerminou(periodo, agora)) {
      throw new BadRequestException(MENSAGEM_400_TERMINOU);
    }

    const instante = new Date();
    await trx(TABELA).where({ uuid }).update({
      status: StatusReserva.CANCELADA,
      motivo,
      cancelada_por: user.sub,
      cancelada_em: instante,
      updated_at: instante,
      updated_by: user.email,
    });

    return {
      resposta: await this.resposta(uuid, user, agora, trx),
      reserva: (await trx<Reserva>(TABELA).where({ uuid }).first())!,
      espacoNome: await this.nomeDoEspaco(reserva.uuid_espaco, trx),
    };
  }

  /**
   * Aprova ou recusa uma reserva pendente (admin e super). As travas são os
   * primeiros comandos da transação, antes de qualquer leitura sem trava
   * (padrão do #188; com `innodb_snapshot_isolation=ON`, do MariaDB 11.6.2 em
   * diante, card #200, travar uma linha alterada depois da primeira leitura
   * comum falha): a linha da reserva, que traz o espaço, e depois a do espaço
   * (design D4). Só então o escopo, o status e o horário: a pendente que já
   * terminou não é decidida (400).
   */
  async decidir(
    uuid: string,
    decisao: Decisao,
    user: JwtPayload,
    trx: Knex.Transaction,
  ): Promise<ReservaAlterada<ReservaAgendaItem>> {
    const travada = await trx<Reserva>(TABELA)
      .where({ uuid })
      .forUpdate()
      .first();
    if (travada) {
      await trx('espacos')
        .where({ uuid: travada.uuid_espaco })
        .forUpdate()
        .first('uuid');
    }

    const reserva = await this.assertNoEscopo(travada, uuid, user, trx);

    if (reserva.status !== StatusReserva.PENDENTE) {
      throw new BadRequestException(MENSAGEM_400_NAO_PENDENTE);
    }

    const agora = await this.tempo.agoraNo(reserva.uuid_condominio, trx);
    if (jaTerminou(periodoDaLinha(reserva), agora)) {
      throw new BadRequestException(MENSAGEM_400_DECISAO_TERMINOU);
    }

    const instante = new Date();
    await trx(TABELA)
      .where({ uuid })
      .update({
        status: decisao.status,
        ...(decisao.status === StatusReserva.RECUSADA && {
          motivo: decisao.motivo,
        }),
        decidida_por: user.sub,
        decidida_em: instante,
        updated_at: instante,
        updated_by: user.email,
      });

    return {
      resposta: (await this.resposta(
        uuid,
        user,
        agora,
        trx,
      )) as ReservaAgendaItem,
      reserva: (await trx<Reserva>(TABELA).where({ uuid }).first())!,
      espacoNome: await this.nomeDoEspaco(reserva.uuid_espaco, trx),
    };
  }

  /**
   * Núcleo da criação, o mesmo para toda reserva (change
   * `reserva-pela-administracao`, design D3): recebe o espaço já travado
   * pela primeira leitura da transação e o morador dono da reserva; lê os
   * bloqueios e as reservas ativas, sem trava, aplica as regras
   * (`avaliarPedido`) para o vínculo e a unidade desse morador e grava. A
   * do morador nasce `confirmada`, ou `pendente` no espaço com aprovação; a
   * da administração, sempre `confirmada` (`GravacaoReserva`). Devolve o
   * uuid gravado e o "agora" do condomínio.
   */
  private async gravarNoEspacoTravado(
    espaco: Espaco,
    morador: MoradorDaReserva,
    pedido: PedidoReserva,
    gravacao: GravacaoReserva,
    trx: Knex.Transaction,
  ): Promise<{ uuid: string; agora: DataHoraLocal }> {
    const agora = await this.tempo.agoraNo(espaco.uuid_condominio, trx);
    const resultado = avaliarPedido({
      espaco: normalizarEspaco(espaco),
      pedido: { data: pedido.data, hora_inicio: pedido.hora_inicio },
      vinculo: morador.vinculo,
      agora,
      bloqueios: await this.bloqueiosDoEspaco(espaco, pedido.data, trx),
      ocupadasNoDia: await this.periodosAtivos(
        trx<Reserva>(TABELA).where({
          uuid_espaco: espaco.uuid,
          data: pedido.data,
        }),
      ),
      // Só as que ainda podem contar no limite: de hoje em diante.
      daUnidade: await this.periodosAtivos(
        trx<Reserva>(TABELA)
          .where({
            uuid_unidade: morador.uuid_unidade,
            uuid_espaco: espaco.uuid,
          })
          .where('data', '>=', agora.data),
      ),
    });

    if (!resultado.ok) {
      throw excecaoDaRecusa(resultado.recusa);
    }

    const uuid = randomUUID();
    await trx(TABELA).insert({
      uuid,
      uuid_condominio: espaco.uuid_condominio,
      uuid_espaco: espaco.uuid,
      uuid_unidade: morador.uuid_unidade,
      uuid_usuario: morador.uuid,
      ...resultado.periodo,
      ...(gravacao.registradaPor
        ? {
            status: StatusReserva.CONFIRMADA,
            registrada_por: gravacao.registradaPor,
            decidida_por: gravacao.registradaPor,
            decidida_em: new Date(),
          }
        : {
            status: espaco.requer_aprovacao
              ? StatusReserva.PENDENTE
              : StatusReserva.CONFIRMADA,
          }),
      ...(gravacao.ciencia && {
        ciencia_em: this.knex.fn.now(),
        uuid_historico_espaco: gravacao.ciencia.uuid_historico_espaco,
      }),
      created_by: gravacao.autor,
      updated_by: gravacao.autor,
    });

    return { uuid, agora };
  }

  /**
   * O morador escolhido pela administração, lido sem trava e sem filtro de
   * exclusão, para distinguir os casos (design D4). O condomínio de
   * referência é o do espaço, também para o `super`. O 403 de outro
   * condomínio vem logo depois do 404: de quem é de outro condomínio não se
   * revela o perfil, a aprovação nem a unidade (spec
   * `isolamento-multitenant-reservas`).
   */
  private async moradorEscolhido(
    uuid: string,
    espaco: Pick<Espaco, 'uuid_condominio'>,
    trx: Knex.Transaction,
  ): Promise<MoradorDaReserva> {
    const usuario = await trx('usuarios')
      .where({ uuid })
      .first<
        UsuarioEscolhido | undefined
      >('uuid', 'perfil', 'aproved_at', 'deleted_at', 'uuid_condominio', 'uuid_unidade', 'vinculo');

    if (!usuario || usuario.deleted_at !== null) {
      throw new NotFoundException(MENSAGEM_404_MORADOR);
    }
    if (usuario.uuid_condominio !== espaco.uuid_condominio) {
      throw new ForbiddenException(MENSAGEM_403_MORADOR_OUTRO_CONDOMINIO);
    }
    if (usuario.perfil !== Perfil.MORADOR) {
      throw new BadRequestException(MENSAGEM_400_NAO_MORADOR);
    }
    if (usuario.aproved_at === null) {
      throw new BadRequestException(MENSAGEM_400_MORADOR_NAO_APROVADO);
    }
    if (!usuario.uuid_unidade) {
      throw new BadRequestException(MENSAGEM_400_MORADOR_SEM_UNIDADE);
    }

    return {
      uuid: usuario.uuid,
      uuid_unidade: usuario.uuid_unidade,
      vinculo: usuario.vinculo,
    };
  }

  /**
   * Reserva feita pela administração (admin ou super) em nome de um morador
   * (change `reserva-pela-administracao`, design D3 a D5), nesta ordem:
   * 1. trava a linha do espaço, como primeira leitura da transação: a mesma
   *    fila das reservas do morador. O admin com espaço de outro condomínio
   *    recebe 403;
   * 2. confere o módulo `reservas` no condomínio do espaço, na transação: o
   *    `ModuloAtivoGuard` deixa o `super` passar sempre, mas ele não reserva
   *    nem avisa morador de condomínio com Reservas desligado. Desligado, a
   *    mesma recusa do guard (403 `MODULO_INATIVO`), para todos;
   * 3. lê o morador escolhido, sem trava, e o valida (`moradorEscolhido`);
   * 4. o núcleo (`gravarNoEspacoTravado`) aplica as regras do morador e
   *    grava `confirmada`, registrada e decidida por quem chama.
   * Devolve a reserva como a agenda a mostra, a linha gravada e o nome do
   * espaço, para a auditoria e o aviso.
   */
  async criarEmNomeDeMorador(
    dto: CreateReservaEmNomeDeMoradorDto,
    user: JwtPayload,
    trx: Knex.Transaction,
  ): Promise<ReservaAlterada<ReservaAgendaItem>> {
    const espaco = await this.espacos.alvoNoEscopo(dto.uuid_espaco, user, trx, {
      travar: true,
      mensagem403: MENSAGEM_403_USAR_ESPACO,
    });

    if (
      !(await this.modulos.estaAtivo(espaco.uuid_condominio, 'reservas', trx))
    ) {
      throw excecaoModuloInativo('reservas');
    }

    const morador = await this.moradorEscolhido(dto.uuid_morador, espaco, trx);

    const { uuid, agora } = await this.gravarNoEspacoTravado(
      espaco,
      morador,
      dto,
      { autor: user.email, registradaPor: user.sub },
      trx,
    );

    return {
      resposta: (await this.resposta(
        uuid,
        user,
        agora,
        trx,
      )) as ReservaAgendaItem,
      reserva: (await trx<Reserva>(TABELA).where({ uuid }).first())!,
      espacoNome: espaco.nome,
    };
  }

  /**
   * Cria a reserva do morador para a própria unidade (design D4):
   * 1. trava a linha do espaço, como primeira leitura da transação: as
   *    reservas do mesmo espaço ficam em fila, e cada uma lê as anteriores
   *    já gravadas;
   * 2. no espaço com taxa maior que zero (card #308, design D5),
   *    `ciente_taxa: false` dá 400; nos demais espaços o campo é ignorado;
   * 3. lê o morador, sem trava;
   * 4. com `ciente_taxa: true` no espaço com taxa, confere o registro
   *    vigente do histórico do espaço, gravando o que faltar (design D6);
   *    sem o campo, como no app 1.5.0, a ciência fica nula;
   * 5. o núcleo (`gravarNoEspacoTravado`) aplica as regras e grava. Uma
   *    recusa desfaz a transação inteira, inclusive o registro do passo 4.
   * A resposta não muda: a ciência não vai para o morador.
   */
  async criar(
    dto: CreateReservaDto,
    user: JwtPayload,
    trx: Knex.Transaction,
  ): Promise<ReservaMoradorItem> {
    const espaco = await this.espacos.alvoNoEscopo(dto.uuid_espaco, user, trx, {
      travar: true,
      mensagem403: MENSAGEM_403_USAR_ESPACO,
    });

    const exige = exigeCiencia(espaco);
    if (exige && dto.ciente_taxa === false) {
      throw new BadRequestException(MENSAGEM_400_CIENCIA_TAXA);
    }

    const morador = await this.moradorDe(user, trx);

    if (!morador.uuid_unidade) {
      throw new BadRequestException(MENSAGEM_400_SEM_UNIDADE);
    }

    const ciencia =
      exige && dto.ciente_taxa === true
        ? { uuid_historico_espaco: await registroVigente(trx, espaco) }
        : undefined;

    const { uuid, agora } = await this.gravarNoEspacoTravado(
      espaco,
      {
        uuid: user.sub,
        uuid_unidade: morador.uuid_unidade,
        vinculo: morador.vinculo,
      },
      dto,
      { autor: user.email, ciencia },
      trx,
    );

    return this.itemDoMorador(uuid, user, agora, trx);
  }
}
