import {
  DataHoraLocal,
  diasEntre,
  horaDosMinutos,
  minutosDoDia,
} from '../../common/tempo/hora-local';
import { VinculoMorador } from '../../usuarios/enums/vinculo-morador.enum';
import { LimiteTipo } from '../enums/limite-tipo.enum';
import { ModoEspaco } from '../enums/modo-espaco.enum';
import { QuemPodeReservar } from '../enums/quem-pode-reservar.enum';
import { CodigoRecusaReserva } from '../reservas.constants';
import { BloqueioRegra, bloqueioDoDia, bloqueioDoPeriodo } from './bloqueio';
import { horaCurta } from './configuracao-espaco';

/**
 * Regras de reserva, puras e sem banco (change `reservas-de-espacos`, design
 * D1 e D4, spec `reservas-de-espacos`). Datas em AAAA-MM-DD e horas em HH:MM,
 * sempre na hora local do condomínio; o "agora" chega já convertido.
 */

const MINUTOS_POR_DIA = 24 * 60;

/** O que as regras precisam de um espaço. */
export interface EspacoRegra {
  uuid: string;
  nome: string;
  ativo: boolean;
  modo: ModoEspaco;
  /** HH:MM ou HH:MM:SS (como o MariaDB devolve). */
  hora_abertura: string | null;
  hora_fechamento: string | null;
  duracao_bloco_minutos: number | null;
  antecedencia_min_dias: number | null;
  antecedencia_max_dias: number | null;
  limite_tipo: LimiteTipo | null;
  limite_valor: number | null;
  quem_pode_reservar: QuemPodeReservar | null;
}

/** Data e horas de uma reserva; horas nulas no dia inteiro. */
export interface PeriodoReserva {
  data: string;
  hora_inicio: string | null;
  hora_fim: string | null;
}

/** Recusa com o status HTTP, o `codigo` (quando há) e a mensagem pronta. */
export interface Recusa {
  status: 400 | 403 | 409;
  codigo?: CodigoRecusaReserva;
  mensagem: string;
}

export interface PedidoReserva {
  data: string;
  hora_inicio?: string | null;
}

export type ResultadoPedido =
  | { ok: true; periodo: PeriodoReserva }
  | { ok: false; recusa: Recusa };

/** Tudo o que a avaliação de um pedido precisa, já lido do banco. */
export interface ContextoPedido {
  espaco: EspacoRegra;
  pedido: PedidoReserva;
  /** Vínculo de quem pede; nulo conta como proprietário. */
  vinculo: VinculoMorador | null;
  agora: DataHoraLocal;
  /** Bloqueios do condomínio (gerais e de espaços). */
  bloqueios: readonly BloqueioRegra[];
  /** Reservas ativas do espaço na data do pedido. */
  ocupadasNoDia: readonly PeriodoReserva[];
  /** Reservas ativas da unidade no espaço, de qualquer data. */
  daUnidade: readonly PeriodoReserva[];
}

/** AAAA-MM-DD → DD/MM/AAAA, para as mensagens. */
export function formatarData(data: string): string {
  return `${data.slice(8, 10)}/${data.slice(5, 7)}/${data.slice(0, 4)}`;
}

function recusa(
  status: Recusa['status'],
  mensagem: string,
  codigo?: CodigoRecusaReserva,
): Recusa {
  return codigo ? { status, codigo, mensagem } : { status, mensagem };
}

function plural(n: number, singular: string, plural: string): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

function inicioEmMinutos(periodo: PeriodoReserva): number {
  return periodo.hora_inicio === null ? 0 : minutosDoDia(periodo.hora_inicio);
}

function fimEmMinutos(periodo: PeriodoReserva): number {
  return periodo.hora_fim === null
    ? MINUTOS_POR_DIA
    : minutosDoDia(periodo.hora_fim);
}

/** Os blocos do dia no modo `horario`, da abertura até o fechamento. */
export function blocosDoDia(
  espaco: Pick<
    EspacoRegra,
    'modo' | 'hora_abertura' | 'hora_fechamento' | 'duracao_bloco_minutos'
  >,
): Array<{ hora_inicio: string; hora_fim: string }> {
  if (
    espaco.modo !== ModoEspaco.HORARIO ||
    espaco.hora_abertura === null ||
    espaco.hora_fechamento === null ||
    !espaco.duracao_bloco_minutos
  ) {
    return [];
  }

  const duracao = espaco.duracao_bloco_minutos;
  const fechamento = minutosDoDia(espaco.hora_fechamento);
  const blocos: Array<{ hora_inicio: string; hora_fim: string }> = [];

  for (
    let inicio = minutosDoDia(espaco.hora_abertura);
    inicio + duracao <= fechamento;
    inicio += duracao
  ) {
    blocos.push({
      hora_inicio: horaDosMinutos(inicio),
      hora_fim: horaDosMinutos(inicio + duracao),
    });
  }

  return blocos;
}

/**
 * O período pedido: no modo `horario`, `hora_inicio` precisa ser o início de
 * um bloco que termina até o fechamento (400 fora disso); no `dia_inteiro`,
 * as horas ficam nulas, mesmo que venham no pedido.
 */
export function periodoDoPedido(
  espaco: EspacoRegra,
  pedido: PedidoReserva,
): ResultadoPedido {
  if (espaco.modo !== ModoEspaco.HORARIO) {
    return {
      ok: true,
      periodo: { data: pedido.data, hora_inicio: null, hora_fim: null },
    };
  }

  if (!pedido.hora_inicio) {
    return {
      ok: false,
      recusa: recusa(400, 'Informe a hora de início (HH:MM) da reserva.'),
    };
  }

  const blocos = blocosDoDia(espaco);
  const escolhido = blocos.find(
    (b) => minutosDoDia(b.hora_inicio) === minutosDoDia(pedido.hora_inicio!),
  );

  if (!escolhido) {
    const primeiro = blocos[0]?.hora_inicio ?? '';
    const ultimo = blocos[blocos.length - 1]?.hora_inicio ?? '';
    return {
      ok: false,
      recusa: recusa(
        400,
        `Escolha um horário de início entre ${primeiro} e ${ultimo}, a cada ${espaco.duracao_bloco_minutos} minutos.`,
      ),
    };
  }

  return { ok: true, periodo: { data: pedido.data, ...escolhido } };
}

/** O período já começou? O dia inteiro começa à meia-noite. */
export function jaComecou(
  periodo: PeriodoReserva,
  agora: DataHoraLocal,
): boolean {
  if (periodo.data !== agora.data) {
    return periodo.data < agora.data;
  }
  return inicioEmMinutos(periodo) <= minutosDoDia(agora.hora);
}

/** O período já terminou? O dia inteiro termina à meia-noite seguinte. */
export function jaTerminou(
  periodo: PeriodoReserva,
  agora: DataHoraLocal,
): boolean {
  if (periodo.data !== agora.data) {
    return periodo.data < agora.data;
  }
  return fimEmMinutos(periodo) <= minutosDoDia(agora.hora);
}

/** Dois períodos ativos se sobrepõem? O dia inteiro ocupa o dia todo. */
export function sobrepoe(a: PeriodoReserva, b: PeriodoReserva): boolean {
  return (
    a.data === b.data &&
    inicioEmMinutos(a) < fimEmMinutos(b) &&
    inicioEmMinutos(b) < fimEmMinutos(a)
  );
}

/** Espaço desativado ou de uso livre não aceita reserva (400). */
export function recusaDeEspaco(espaco: EspacoRegra): Recusa | null {
  if (!espaco.ativo) {
    return recusa(
      400,
      `O espaço "${espaco.nome}" não está disponível para reservas.`,
    );
  }
  if (espaco.modo === ModoEspaco.LIVRE) {
    return recusa(
      400,
      `O espaço "${espaco.nome}" é de uso livre e não aceita reservas.`,
    );
  }
  return null;
}

/** Locatário em espaço só de proprietários: 403. Sem vínculo = proprietário. */
export function recusaDeVinculo(
  espaco: EspacoRegra,
  vinculo: VinculoMorador | null,
): Recusa | null {
  if (
    espaco.quem_pode_reservar === QuemPodeReservar.PROPRIETARIO &&
    vinculo === VinculoMorador.LOCATARIO
  ) {
    return recusa(
      403,
      `O espaço "${espaco.nome}" só pode ser reservado por proprietários.`,
      CodigoRecusaReserva.VINCULO_NAO_PERMITIDO,
    );
  }
  return null;
}

/**
 * Antecedência em dias locais, inclusiva (400 `FORA_DA_ANTECEDENCIA`): só a
 * data, sem olhar a hora.
 */
export function recusaDeDias(
  espaco: EspacoRegra,
  data: string,
  agora: DataHoraLocal,
): Recusa | null {
  const min = espaco.antecedencia_min_dias ?? 0;
  const max = espaco.antecedencia_max_dias ?? 0;
  const dias = diasEntre(agora.data, data);

  if (dias >= min && dias <= max) {
    return null;
  }

  return recusa(
    400,
    `O espaço "${espaco.nome}" exige de ${min} a ${max} dias de antecedência.`,
    CodigoRecusaReserva.FORA_DA_ANTECEDENCIA,
  );
}

/**
 * Antecedência em dias locais e período já começado (400
 * `FORA_DA_ANTECEDENCIA` nos dois casos).
 */
export function recusaDeAntecedencia(
  espaco: EspacoRegra,
  periodo: PeriodoReserva,
  agora: DataHoraLocal,
): Recusa | null {
  const dosDias = recusaDeDias(espaco, periodo.data, agora);
  if (dosDias) {
    return dosDias;
  }

  if (jaComecou(periodo, agora)) {
    return recusa(
      400,
      periodo.hora_inicio === null
        ? 'Esse dia já começou. Escolha uma data futura.'
        : 'Esse horário já começou. Escolha um horário futuro.',
      CodigoRecusaReserva.FORA_DA_ANTECEDENCIA,
    );
  }

  return null;
}

/**
 * Data fechada por bloqueio de dia inteiro do espaço ou geral, semanal ou não:
 * 400 `DATA_BLOQUEADA` com o motivo. É a recusa da data na disponibilidade:
 * no modo `horario`, a faixa de horário fecha só os blocos que ela sobrepõe.
 * Fora dele (o espaço mudou de modo depois do bloqueio), a faixa fecha o dia
 * inteiro (change `bloqueios-recorrentes-por-horario`, design D3).
 */
export function recusaDeBloqueioDoDia(
  espaco: EspacoRegra,
  data: string,
  bloqueios: readonly BloqueioRegra[],
): Recusa | null {
  const bloqueio =
    bloqueioDoDia(bloqueios, espaco.uuid, data) ??
    (espaco.modo === ModoEspaco.HORARIO
      ? undefined
      : bloqueioDoPeriodo(bloqueios, espaco.uuid, {
          data,
          hora_inicio: null,
          hora_fim: null,
        }));

  if (!bloqueio) {
    return null;
  }

  return recusa(
    400,
    `O espaço "${espaco.nome}" não aceita reservas em ${formatarData(data)}. Motivo: ${bloqueio.motivo}`,
    CodigoRecusaReserva.DATA_BLOQUEADA,
  );
}

/**
 * Período coberto por bloqueio do espaço ou geral (design D4): primeiro o de
 * dia inteiro (`recusaDeBloqueioDoDia`), depois a faixa de horário que o
 * período sobrepõe. As duas recusas são 400 `DATA_BLOQUEADA` com o motivo; a
 * da faixa diz o horário bloqueado.
 */
export function recusaDeBloqueio(
  espaco: EspacoRegra,
  periodo: PeriodoReserva,
  bloqueios: readonly BloqueioRegra[],
): Recusa | null {
  const doDia = recusaDeBloqueioDoDia(espaco, periodo.data, bloqueios);
  if (doDia) {
    return doDia;
  }

  const daFaixa = bloqueioDoPeriodo(bloqueios, espaco.uuid, periodo);
  if (!daFaixa) {
    return null;
  }

  return recusa(
    400,
    `O espaço "${espaco.nome}" não aceita reservas das ${horaCurta(daFaixa.hora_inicio)} às ${horaCurta(daFaixa.hora_fim)} em ${formatarData(periodo.data)}. Motivo: ${daFaixa.motivo}`,
    CodigoRecusaReserva.DATA_BLOQUEADA,
  );
}

/** Sobreposição com uma reserva ativa do espaço: 409 `HORARIO_OCUPADO`. */
export function recusaDeSobreposicao(
  espaco: EspacoRegra,
  periodo: PeriodoReserva,
  ocupadas: readonly PeriodoReserva[],
): Recusa | null {
  if (!ocupadas.some((ocupada) => sobrepoe(periodo, ocupada))) {
    return null;
  }

  return recusa(
    409,
    periodo.hora_inicio === null
      ? `O espaço "${espaco.nome}" já está reservado em ${formatarData(periodo.data)}.`
      : `O horário das ${periodo.hora_inicio} às ${periodo.hora_fim} de ${formatarData(periodo.data)} já está reservado.`,
    CodigoRecusaReserva.HORARIO_OCUPADO,
  );
}

/**
 * Limite da unidade no espaço (409 `LIMITE_RESERVAS_UNIDADE`), somando as
 * reservas ativas dela:
 * - `horas_por_dia`: as horas no mesmo dia, mais as do pedido;
 * - `reservas_ativas`: as que ainda não terminaram, mais o pedido.
 */
export function recusaDeLimite(
  espaco: EspacoRegra,
  periodo: PeriodoReserva,
  daUnidade: readonly PeriodoReserva[],
  agora: DataHoraLocal,
): Recusa | null {
  const limite = espaco.limite_valor ?? 0;

  if (espaco.limite_tipo === LimiteTipo.HORAS_POR_DIA) {
    const duracao = (p: PeriodoReserva) => fimEmMinutos(p) - inicioEmMinutos(p);
    const minutosNoDia = daUnidade
      .filter((reserva) => reserva.data === periodo.data)
      .reduce((total, reserva) => total + duracao(reserva), 0);

    if (minutosNoDia + duracao(periodo) <= limite * 60) {
      return null;
    }

    return recusa(
      409,
      `A unidade já atingiu o limite de ${plural(limite, 'hora', 'horas')} por dia em "${espaco.nome}".`,
      CodigoRecusaReserva.LIMITE_RESERVAS_UNIDADE,
    );
  }

  if (espaco.limite_tipo === LimiteTipo.RESERVAS_ATIVAS) {
    const ativas = daUnidade.filter(
      (reserva) => !jaTerminou(reserva, agora),
    ).length;

    if (ativas + 1 <= limite) {
      return null;
    }

    return recusa(
      409,
      `A unidade já atingiu o limite de ${plural(limite, 'reserva ativa', 'reservas ativas')} em "${espaco.nome}".`,
      CodigoRecusaReserva.LIMITE_RESERVAS_UNIDADE,
    );
  }

  return null;
}

/**
 * Avalia o pedido, na ordem: espaço (400), vínculo (403), hora do bloco
 * (400), antecedência (400), bloqueio (400), sobreposição (409) e limite da
 * unidade (409). Devolve o período a gravar ou a primeira recusa.
 */
export function avaliarPedido(contexto: ContextoPedido): ResultadoPedido {
  const { espaco, agora } = contexto;

  const doEspaco =
    recusaDeEspaco(espaco) ?? recusaDeVinculo(espaco, contexto.vinculo);
  if (doEspaco) {
    return { ok: false, recusa: doEspaco };
  }

  const resultado = periodoDoPedido(espaco, contexto.pedido);
  if (!resultado.ok) {
    return resultado;
  }

  const { periodo } = resultado;
  const recusaDoPedido =
    recusaDeAntecedencia(espaco, periodo, agora) ??
    recusaDeBloqueio(espaco, periodo, contexto.bloqueios) ??
    recusaDeSobreposicao(espaco, periodo, contexto.ocupadasNoDia) ??
    recusaDeLimite(espaco, periodo, contexto.daUnidade, agora);

  return recusaDoPedido
    ? { ok: false, recusa: recusaDoPedido }
    : { ok: true, periodo };
}
