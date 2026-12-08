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
import { Perfil } from '../usuarios/enums/perfil.enum';
import { VinculoMorador } from '../usuarios/enums/vinculo-morador.enum';
import {
  consultaReservasComRelacoes,
  itemDeAgenda,
  itemDoMorador,
  LinhaReservaComRelacoes,
  ordenarPorData,
  periodoDaLinha,
} from './consulta-reservas';
import { AgendaQueryDto, LIMITE_PADRAO_AGENDA } from './dto/agenda-query.dto';
import { CreateReservaDto } from './dto/create-reserva.dto';
import { ModoEspaco } from './enums/modo-espaco.enum';
import { StatusReserva, STATUS_ATIVOS } from './enums/status-reserva.enum';
import { normalizarEspaco, EspacosService } from './espacos.service';
import { excecaoDaRecusa } from './excecao-recusa';
import { Bloqueio } from './interfaces/bloqueio.interface';
import { Espaco } from './interfaces/espaco.interface';
import {
  BlocoDisponibilidade,
  Disponibilidade,
  Reserva,
  ReservaAgendaItem,
  ReservaMoradorItem,
} from './interfaces/reserva.interface';
import { BloqueioRegra } from './regras/bloqueio';
import {
  avaliarPedido,
  blocosDoDia,
  jaComecou,
  jaTerminou,
  PeriodoReserva,
  recusaDeBloqueio,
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
 * Resultado de cancelar, aprovar ou recusar: a reserva como quem chama a vê,
 * a linha gravada e o nome do espaço (para o aviso ao morador).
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
  ) {}

  /** Bloqueios que podem cobrir a data no espaço (gerais e do espaço). */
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
        'motivo',
      );

    return bloqueios.map((bloqueio) => ({
      uuid_espaco: bloqueio.uuid_espaco,
      data_inicio: dataDoBanco(bloqueio.data_inicio),
      data_fim: dataDoBanco(bloqueio.data_fim),
      recorrente_anual: Boolean(bloqueio.recorrente_anual),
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
   * Disponibilidade do espaço na data, para morador, admin e super: hoje no
   * condomínio, se a data é reservável (e, se não, o motivo) e os blocos do
   * dia. Ao morador, o bloco ocupado só diz se é da unidade dele.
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

    const recusa =
      recusaDeEspaco(espaco) ??
      (morador ? recusaDeVinculo(espaco, morador.vinculo) : null) ??
      recusaDeDias(espaco, data, agora) ??
      recusaDeBloqueio(
        espaco,
        data,
        await this.bloqueiosDoEspaco(espaco, data, this.knex),
      );

    const ocupadas = await this.knex<Reserva>(TABELA)
      .where({ uuid_espaco: espaco.uuid, data })
      .whereIn('status', STATUS_ATIVOS)
      .select('data', 'hora_inicio', 'hora_fim', 'uuid_unidade');
    const periodosOcupados = ocupadas.map((linha) => ({
      ...periodoDaLinha(linha),
      uuid_unidade: linha.uuid_unidade,
    }));

    const horarios: Array<Pick<PeriodoReserva, 'hora_inicio' | 'hora_fim'>> =
      espaco.modo === ModoEspaco.HORARIO
        ? blocosDoDia(espaco)
        : espaco.modo === ModoEspaco.DIA_INTEIRO
          ? [{ hora_inicio: null, hora_fim: null }]
          : [];

    const blocos = horarios.map((horario): BlocoDisponibilidade => {
      const periodo: PeriodoReserva = { data, ...horario };
      const sobre = periodosOcupados.filter((o) => sobrepoe(periodo, o));

      return {
        hora_inicio: periodo.hora_inicio,
        hora_fim: periodo.hora_fim,
        situacao: jaComecou(periodo, agora)
          ? 'passado'
          : sobre.length > 0
            ? 'ocupado'
            : 'livre',
        da_minha_unidade:
          !!morador?.uuid_unidade &&
          sobre.some((o) => o.uuid_unidade === morador.uuid_unidade),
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
   * Cria a reserva do morador para a própria unidade (design D4):
   * 1. trava a linha do espaço, como primeira leitura da transação: as
   *    reservas do mesmo espaço ficam em fila, e cada uma lê as anteriores
   *    já gravadas;
   * 2. lê o morador, os bloqueios e as reservas ativas, sem trava;
   * 3. aplica as regras (`avaliarPedido`) e grava `confirmada`, ou
   *    `pendente` no espaço com aprovação.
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

    const morador = await this.moradorDe(user, trx);

    if (!morador.uuid_unidade) {
      throw new BadRequestException(MENSAGEM_400_SEM_UNIDADE);
    }

    const agora = await this.tempo.agoraNo(espaco.uuid_condominio, trx);
    const resultado = avaliarPedido({
      espaco: normalizarEspaco(espaco),
      pedido: { data: dto.data, hora_inicio: dto.hora_inicio },
      vinculo: morador.vinculo,
      agora,
      bloqueios: await this.bloqueiosDoEspaco(espaco, dto.data, trx),
      ocupadasNoDia: await this.periodosAtivos(
        trx<Reserva>(TABELA).where({
          uuid_espaco: espaco.uuid,
          data: dto.data,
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
      uuid_usuario: user.sub,
      ...resultado.periodo,
      status: espaco.requer_aprovacao
        ? StatusReserva.PENDENTE
        : StatusReserva.CONFIRMADA,
      created_by: user.email,
      updated_by: user.email,
    });

    return this.itemDoMorador(uuid, user, agora, trx);
  }
}
