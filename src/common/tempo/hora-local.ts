import type { Relogio } from './relogio';

/**
 * Data e hora locais de um fuso (change `reservas-de-espacos`, design D1):
 * `data` em AAAA-MM-DD e `hora` em HH:MM (24 h).
 */
export interface DataHoraLocal {
  data: string;
  hora: string;
}

const MINUTOS_POR_DIA = 24 * 60;
const MILISSEGUNDOS_POR_DIA = 24 * 60 * 60 * 1000;

/** AAAA-MM-DD, só o formato (a data real é conferida em `ehDataValida`). */
const FORMATO_DATA = /^(\d{4})-(\d{2})-(\d{2})$/;

/** HH:MM ou HH:MM:SS, como o MariaDB devolve o TIME. */
const FORMATO_HORA = /^(\d{2}):(\d{2})(?::\d{2})?$/;

/** Um formatador por fuso: criar o `Intl.DateTimeFormat` é a parte cara. */
const formatadores = new Map<string, Intl.DateTimeFormat>();

function formatadorDe(fuso: string): Intl.DateTimeFormat {
  let formatador = formatadores.get(fuso);

  if (!formatador) {
    // Lança `RangeError` para fuso desconhecido. `h23` evita o "24:00" que
    // alguns ICU devolvem para a meia-noite com `hour12: false`.
    formatador = new Intl.DateTimeFormat('en-US', {
      timeZone: fuso,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    formatadores.set(fuso, formatador);
  }

  return formatador;
}

/**
 * Data e hora locais de `instante` no `fuso` (IANA), pelo `Intl` do Node, que
 * já resolve o horário de verão histórico. Independe do `TZ` do processo.
 */
export function dataHoraLocal(instante: Date, fuso: string): DataHoraLocal {
  const partes: Record<string, string> = {};

  for (const parte of formatadorDe(fuso).formatToParts(instante)) {
    partes[parte.type] = parte.value;
  }

  return {
    data: `${partes.year}-${partes.month}-${partes.day}`,
    hora: `${partes.hour}:${partes.minute}`,
  };
}

/**
 * "Agora" na hora local do condomínio: o único ponto de conversão usado pelas
 * regras de reserva (antecedência, "hoje", bloco já começado).
 */
export function agoraLocal(
  fuso: string,
  relogio: Pick<Relogio, 'agora'>,
): DataHoraLocal {
  return dataHoraLocal(relogio.agora(), fuso);
}

/** Meia-noite UTC da data (AAAA-MM-DD), só para contas sobre datas puras. */
function diaUtc(data: string): number {
  const partes = FORMATO_DATA.exec(data);

  if (!partes) {
    throw new RangeError(`Data fora do formato AAAA-MM-DD: ${data}`);
  }

  return Date.UTC(Number(partes[1]), Number(partes[2]) - 1, Number(partes[3]));
}

/**
 * Dias de `de` até `ate` (`ate - de`), sobre datas puras: o resultado não
 * depende de fuso nem de horário de verão.
 */
export function diasEntre(de: string, ate: string): number {
  return Math.round((diaUtc(ate) - diaUtc(de)) / MILISSEGUNDOS_POR_DIA);
}

/**
 * Dia da semana da data (AAAA-MM-DD), de 0 (domingo) a 6 (sábado), sobre a
 * data pura: o resultado não depende do fuso do processo.
 */
export function diaDaSemana(data: string): number {
  return new Date(diaUtc(data)).getUTCDay();
}

/** A data `dias` depois (ou antes, se negativo) de `data`. */
export function somarDias(data: string, dias: number): string {
  return new Date(diaUtc(data) + dias * MILISSEGUNDOS_POR_DIA)
    .toISOString()
    .slice(0, 10);
}

/**
 * A data `meses` depois (ou antes, se negativo) de `data`, no mesmo dia do
 * mês; se o dia não existe no mês de destino, o último dia dele (31/03 menos
 * um mês é 28/02 ou 29/02).
 */
export function somarMeses(data: string, meses: number): string {
  const [ano, mes, dia] = data.split('-').map(Number);
  const indice = ano * 12 + (mes - 1) + meses;
  const anoDestino = Math.floor(indice / 12);
  const mesDestino = indice - anoDestino * 12 + 1;
  const ultimoDia = new Date(Date.UTC(anoDestino, mesDestino, 0)).getUTCDate();

  return [
    String(anoDestino).padStart(4, '0'),
    String(mesDestino).padStart(2, '0'),
    String(Math.min(dia, ultimoDia)).padStart(2, '0'),
  ].join('-');
}

/** `true` só para uma data real no formato AAAA-MM-DD (ex.: recusa 30/02). */
export function ehDataValida(data: unknown): data is string {
  if (typeof data !== 'string' || !FORMATO_DATA.test(data)) {
    return false;
  }

  return somarDias(data, 0) === data;
}

/**
 * AAAA-MM-DD de uma coluna DATE lida pelo mysql2. Com o `timezone` padrão
 * (`local`), o driver cria o DATE com `new Date(ano, mês, dia)`, na
 * meia-noite local do processo: os getters locais devolvem a data gravada,
 * seja qual for o fuso do processo. Texto já no formato passa como está.
 */
export function dataDoBanco(valor: Date | string): string {
  if (typeof valor === 'string') {
    return valor.slice(0, 10);
  }

  const ano = String(valor.getFullYear()).padStart(4, '0');
  const mes = String(valor.getMonth() + 1).padStart(2, '0');
  const dia = String(valor.getDate()).padStart(2, '0');

  return `${ano}-${mes}-${dia}`;
}

/** Minutos desde a meia-noite de "HH:MM" ou "HH:MM:SS" ("24:00" = 1440). */
export function minutosDoDia(hora: string): number {
  const partes = FORMATO_HORA.exec(hora);

  if (!partes) {
    throw new RangeError(`Hora fora do formato HH:MM: ${hora}`);
  }

  return Number(partes[1]) * 60 + Number(partes[2]);
}

/** "HH:MM" dos minutos desde a meia-noite (1440 = "24:00"). */
export function horaDosMinutos(minutos: number): string {
  if (!Number.isInteger(minutos) || minutos < 0 || minutos > MINUTOS_POR_DIA) {
    throw new RangeError(`Minutos fora do dia: ${minutos}`);
  }

  const horas = String(Math.floor(minutos / 60)).padStart(2, '0');
  const resto = String(minutos % 60).padStart(2, '0');

  return `${horas}:${resto}`;
}
