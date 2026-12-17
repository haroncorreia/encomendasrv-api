import {
  diaDaSemana,
  diasEntre,
  minutosDoDia,
} from '../../common/tempo/hora-local';
import { DATA_SEM_TERMINO } from '../reservas.constants';
import { horaCurta } from './configuracao-espaco';
import type { PeriodoReserva } from './regras-reserva';

/**
 * "Data bloqueada?" (change `reservas-de-espacos`, design D3, spec
 * `espacos-reservaveis`, "Bloqueios de datas pelo admin"), com o bloqueio
 * semanal e o por faixa de horário (change `bloqueios-recorrentes-por-horario`,
 * design D1 e D3). Funções puras, sobre datas AAAA-MM-DD e horas HH:MM na
 * hora local do condomínio.
 */

/** O que a regra precisa de um bloqueio. */
export interface BloqueioRegra {
  /** Nulo: todos os espaços do condomínio. */
  uuid_espaco: string | null;
  data_inicio: string;
  data_fim: string;
  recorrente_anual: boolean;
  /**
   * Dias da semana em que o bloqueio vale (0 = domingo … 6 = sábado). Nulo:
   * todos os dias da vigência.
   */
  dias_semana: readonly number[] | null;
  /**
   * Faixa bloqueada (HH:MM, ou HH:MM:SS como o MariaDB devolve), com o fim
   * exclusivo. Nulas: o dia inteiro.
   */
  hora_inicio: string | null;
  hora_fim: string | null;
  motivo: string;
}

const DIAS_DA_SEMANA = [0, 1, 2, 3, 4, 5, 6];

/** Dias da semana → máscara de bits, com o bit `d` para o dia `d`. */
export function diasParaMascara(dias: readonly number[]): number {
  return dias.reduce((mascara, dia) => mascara | (1 << dia), 0);
}

/**
 * Máscara de bits → dias da semana, em ordem crescente (0 = domingo). Nula
 * (bloqueio que não é semanal) continua nula; bits além do sábado são
 * ignorados.
 */
export function mascaraParaDias(mascara: number | null): number[] | null {
  if (mascara === null) {
    return null;
  }
  return DIAS_DA_SEMANA.filter((dia) => (mascara & (1 << dia)) !== 0);
}

/** O bloqueio é por faixa de horário (e não do dia inteiro)? */
export function temFaixa(
  bloqueio: Pick<BloqueioRegra, 'hora_inicio' | 'hora_fim'>,
): boolean {
  return Boolean(bloqueio.hora_inicio && bloqueio.hora_fim);
}

/** Mês e dia como número comparável (25/12 → 1225). */
function mesDia(data: string): number {
  return Number(data.slice(5, 7)) * 100 + Number(data.slice(8, 10));
}

/** A data está na vigência? Datas inclusivas; o anual pelo dia e mês. */
function naVigencia(bloqueio: BloqueioRegra, data: string): boolean {
  if (!bloqueio.recorrente_anual) {
    // AAAA-MM-DD ordena como texto.
    return bloqueio.data_inicio <= data && data <= bloqueio.data_fim;
  }

  if (diasEntre(bloqueio.data_inicio, bloqueio.data_fim) >= 365) {
    return true;
  }

  const inicio = mesDia(bloqueio.data_inicio);
  const fim = mesDia(bloqueio.data_fim);
  const alvo = mesDia(data);

  return inicio <= fim
    ? alvo >= inicio && alvo <= fim
    : alvo >= inicio || alvo <= fim;
}

/**
 * O bloqueio cobre a data? Datas inclusivas. O anual compara só o dia e o
 * mês, em qualquer ano, inclusive na virada (31/12 a 01/01); o que dura um
 * ano ou mais cobre qualquer data. O semanal cobre só os dias da semana
 * marcados, dentro da vigência. Não olha a faixa de horário.
 */
export function bloqueioCobreData(
  bloqueio: BloqueioRegra,
  data: string,
): boolean {
  if (
    bloqueio.dias_semana &&
    !bloqueio.dias_semana.includes(diaDaSemana(data))
  ) {
    return false;
  }

  return naVigencia(bloqueio, data);
}

/**
 * O bloqueio cobre o período? A data está coberta e, se o bloqueio tem faixa,
 * o período a sobrepõe, com o fim exclusivo (o bloco 10:00–11:00 não encosta
 * na faixa 08:00–10:00). O período de dia inteiro (horas nulas) sobrepõe
 * qualquer faixa.
 */
export function bloqueioCobrePeriodo(
  bloqueio: BloqueioRegra,
  periodo: PeriodoReserva,
): boolean {
  if (!bloqueioCobreData(bloqueio, periodo.data)) {
    return false;
  }

  const { hora_inicio: inicioDaFaixa, hora_fim: fimDaFaixa } = bloqueio;
  if (
    !inicioDaFaixa ||
    !fimDaFaixa ||
    periodo.hora_inicio === null ||
    periodo.hora_fim === null
  ) {
    return true;
  }

  return (
    minutosDoDia(inicioDaFaixa) < minutosDoDia(periodo.hora_fim) &&
    minutosDoDia(periodo.hora_inicio) < minutosDoDia(fimDaFaixa)
  );
}

/**
 * Dos bloqueios que valem no espaço (o dele e o geral, sem espaço), o do
 * espaço, cujo motivo é o mais específico; senão, o primeiro.
 */
function maisEspecifico<T extends BloqueioRegra>(
  bloqueios: readonly T[],
  uuidEspaco: string,
  cobre: (bloqueio: T) => boolean,
): T | undefined {
  const cobrem = bloqueios.filter(
    (bloqueio) =>
      (bloqueio.uuid_espaco === null || bloqueio.uuid_espaco === uuidEspaco) &&
      cobre(bloqueio),
  );

  return (
    cobrem.find((bloqueio) => bloqueio.uuid_espaco === uuidEspaco) ?? cobrem[0]
  );
}

/**
 * O bloqueio de dia inteiro (sem faixa) que fecha o espaço na data, ou
 * `undefined`. As faixas ficam com `bloqueioDoPeriodo`.
 */
export function bloqueioDoDia<T extends BloqueioRegra>(
  bloqueios: readonly T[],
  uuidEspaco: string,
  data: string,
): T | undefined {
  return maisEspecifico(
    bloqueios,
    uuidEspaco,
    (bloqueio) => !temFaixa(bloqueio) && bloqueioCobreData(bloqueio, data),
  );
}

/**
 * O bloqueio por faixa de horário que o período sobrepõe, ou `undefined`.
 * Os de dia inteiro ficam com `bloqueioDoDia`.
 */
export function bloqueioDoPeriodo<T extends BloqueioRegra>(
  bloqueios: readonly T[],
  uuidEspaco: string,
  periodo: PeriodoReserva,
): T | undefined {
  return maisEspecifico(
    bloqueios,
    uuidEspaco,
    (bloqueio) => temFaixa(bloqueio) && bloqueioCobrePeriodo(bloqueio, periodo),
  );
}

const NOMES_DOS_DIAS = [
  'domingo',
  'segunda',
  'terça',
  'quarta',
  'quinta',
  'sexta',
  'sábado',
];

/** De segunda a domingo, como o app mostra os dias. */
const ORDEM_DE_SEGUNDA_A_DOMINGO = [1, 2, 3, 4, 5, 6, 0];

/** ["a", "b", "c"] → "a, b e c". */
function emLista(itens: string[]): string {
  return itens.length < 2
    ? itens.join('')
    : `${itens.slice(0, -1).join(', ')} e ${itens[itens.length - 1]}`;
}

/** "toda terça e quinta", "todo sábado e domingo", "toda sexta e todo sábado". */
function descreverDias(dias: readonly number[]): string {
  const emOrdem = ORDEM_DE_SEGUNDA_A_DOMINGO.filter((dia) =>
    dias.includes(dia),
  );
  const nomes = (doGrupo: (dia: number) => boolean) =>
    emOrdem.filter(doGrupo).map((dia) => NOMES_DOS_DIAS[dia]);
  const uteis = nomes((dia) => dia >= 1 && dia <= 5);
  const fimDeSemana = nomes((dia) => dia === 0 || dia === 6);

  return [
    uteis.length > 0 ? `toda ${emLista(uteis)}` : null,
    fimDeSemana.length > 0 ? `todo ${emLista(fimDeSemana)}` : null,
  ]
    .filter((parte) => parte !== null)
    .join(' e ');
}

/**
 * O período do bloqueio por extenso, para a auditoria da criação e da
 * remoção (change `bloqueios-recorrentes-por-horario`, design D8):
 * - o que não é semanal: "início a fim", como a remoção sempre registrou,
 *   mais "todo ano" no anual e a faixa, se houver
 *   ("2026-12-25 a 2026-12-25, todo ano");
 * - o semanal: os dias, a faixa, se houver, e a vigência ("toda segunda,
 *   quarta e sexta, 08:00–10:00, de 2027-01-04 a 2027-03-31"; sem término,
 *   "a partir de 2027-01-04").
 */
export function descreverPeriodoDoBloqueio(
  bloqueio: Pick<
    BloqueioRegra,
    | 'data_inicio'
    | 'data_fim'
    | 'recorrente_anual'
    | 'dias_semana'
    | 'hora_inicio'
    | 'hora_fim'
  >,
): string {
  const faixa = temFaixa(bloqueio)
    ? `${horaCurta(bloqueio.hora_inicio)}–${horaCurta(bloqueio.hora_fim)}`
    : null;

  const partes = bloqueio.dias_semana
    ? [
        descreverDias(bloqueio.dias_semana),
        faixa,
        bloqueio.data_fim === DATA_SEM_TERMINO
          ? `a partir de ${bloqueio.data_inicio}`
          : `de ${bloqueio.data_inicio} a ${bloqueio.data_fim}`,
      ]
    : [
        `${bloqueio.data_inicio} a ${bloqueio.data_fim}`,
        bloqueio.recorrente_anual ? 'todo ano' : null,
        faixa,
      ];

  return partes.filter((parte) => parte !== null).join(', ');
}
