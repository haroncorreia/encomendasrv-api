import { diasEntre } from '../../common/tempo/hora-local';

/**
 * "Data bloqueada?" (change `reservas-de-espacos`, design D3, spec
 * `espacos-reservaveis`, "Bloqueios de datas pelo admin"). Funções puras,
 * sobre datas AAAA-MM-DD na hora local do condomínio.
 */

/** O que a regra precisa de um bloqueio. */
export interface BloqueioRegra {
  /** Nulo: todos os espaços do condomínio. */
  uuid_espaco: string | null;
  data_inicio: string;
  data_fim: string;
  recorrente_anual: boolean;
  motivo: string;
}

/** Mês e dia como número comparável (25/12 → 1225). */
function mesDia(data: string): number {
  return Number(data.slice(5, 7)) * 100 + Number(data.slice(8, 10));
}

/**
 * O bloqueio cobre a data? Datas inclusivas. O anual compara só o dia e o
 * mês, em qualquer ano, inclusive na virada (31/12 a 01/01); o que dura um
 * ano ou mais cobre qualquer data.
 */
export function bloqueioCobreData(
  bloqueio: BloqueioRegra,
  data: string,
): boolean {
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
 * O bloqueio que impede a reserva do espaço na data, ou `undefined`. Vale o
 * bloqueio do espaço e o geral (sem espaço); com os dois, o do espaço, cujo
 * motivo é o mais específico.
 */
export function bloqueioDaData<T extends BloqueioRegra>(
  bloqueios: readonly T[],
  uuidEspaco: string,
  data: string,
): T | undefined {
  const cobrem = bloqueios.filter(
    (bloqueio) =>
      (bloqueio.uuid_espaco === null || bloqueio.uuid_espaco === uuidEspaco) &&
      bloqueioCobreData(bloqueio, data),
  );

  return (
    cobrem.find((bloqueio) => bloqueio.uuid_espaco === uuidEspaco) ?? cobrem[0]
  );
}
