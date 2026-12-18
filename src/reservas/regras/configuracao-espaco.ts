import { minutosDoDia } from '../../common/tempo/hora-local';
import { LimiteTipo } from '../enums/limite-tipo.enum';
import { ModoEspaco } from '../enums/modo-espaco.enum';
import { QuemPodeReservar } from '../enums/quem-pode-reservar.enum';

/**
 * Regras de configuração de um espaço por modo (change `reservas-de-espacos`,
 * spec `espacos-reservaveis`, "Modos de espaço" e "Regras de reserva
 * ajustáveis por espaço"). Funções puras, aplicadas ao estado final do espaço:
 * o corpo do `POST`, ou o espaço gravado com o `PATCH` por cima. Tipo e faixa
 * de cada campo ficam nos DTOs; aqui fica o que depende do modo e de mais de
 * um campo.
 */

/** O que o modo decide: horário de funcionamento e regras de reserva. */
export interface ConfiguracaoEspaco {
  modo: ModoEspaco;
  /** `HH:MM` (ou `HH:MM:SS`, como o banco devolve). */
  hora_abertura: string | null;
  hora_fechamento: string | null;
  duracao_bloco_minutos: number | null;
  antecedencia_min_dias: number | null;
  antecedencia_max_dias: number | null;
  limite_tipo: LimiteTipo | null;
  limite_valor: number | null;
  quem_pode_reservar: QuemPodeReservar | null;
  requer_aprovacao: boolean;
}

export const MENSAGENS_CONFIGURACAO = {
  horaAberturaObrigatoria:
    'Informe a hora de abertura (HH:MM) do espaço de modo horário.',
  horaFechamentoObrigatoria:
    'Informe a hora de fechamento (HH:MM) do espaço de modo horário.',
  duracaoBlocoObrigatoria:
    'Informe a duração do bloco, em minutos, do espaço de modo horário.',
  fechamentoAntesDaAbertura:
    'A hora de fechamento deve ser posterior à hora de abertura.',
  semBlocoNoHorario:
    'O horário de funcionamento precisa comportar ao menos um bloco.',
  antecedenciaMinObrigatoria: 'Informe a antecedência mínima, em dias.',
  antecedenciaMaxObrigatoria: 'Informe a antecedência máxima, em dias.',
  antecedenciaMinMaiorQueMax:
    'A antecedência mínima não pode ser maior que a máxima.',
  limiteTipoObrigatorio:
    'Informe o tipo de limite (horas_por_dia ou reservas_ativas).',
  limiteValorObrigatorio: 'Informe o valor do limite (1 ou mais).',
  quemPodeReservarObrigatorio:
    'Informe quem pode reservar (proprietario ou proprietario_e_locatario).',
  diaInteiroSoComReservasAtivas:
    'No modo dia inteiro, o limite deve ser de reservas ativas.',
  taxaComPrazo:
    'Informe uma taxa de uso maior que zero para definir o prazo de cancelamento sem taxa.',
} as const;

const M = MENSAGENS_CONFIGURACAO;

/**
 * Taxa obrigatória com prazo de cancelamento (card #306, change
 * `exigir-taxa-com-prazo-de-cancelamento`, spec `espacos-reservaveis`): o
 * prazo de cancelamento sem taxa só faz sentido com uma taxa maior que zero
 * (0 é "Sem taxa de uso"); a taxa sem prazo continua válida. Aplicada ao
 * estado final do espaço. A taxa gravada chega do MariaDB como texto
 * ("273.00"), por isso o texto também é aceito.
 */
export function erroDaTaxaDoPrazo(
  taxa: number | string | null,
  prazo: number | null,
): string | null {
  if (prazo === null) {
    return null;
  }
  return taxa !== null && Number(taxa) > 0 ? null : M.taxaComPrazo;
}

/** Modos que aceitam reserva e, por isso, têm regras. */
export function modoReservavel(modo: ModoEspaco): boolean {
  return modo === ModoEspaco.HORARIO || modo === ModoEspaco.DIA_INTEIRO;
}

const ausente = (valor: unknown) => valor === null || valor === undefined;

/** `HH:MM:SS` → `HH:MM`; nulo continua nulo. */
export function horaCurta(hora: string | null): string | null {
  return hora === null ? null : hora.slice(0, 5);
}

/**
 * Mensagens do 400, na ordem dos campos; vazio quando a configuração é
 * válida. O modo `horario` exige o horário de funcionamento com ao menos um
 * bloco; os modos que aceitam reserva exigem as regras, com a antecedência
 * mínima até a máxima. O que o modo ignora não é validado.
 */
export function errosDaConfiguracao(config: ConfiguracaoEspaco): string[] {
  const erros: string[] = [];

  if (config.modo === ModoEspaco.HORARIO) {
    erros.push(...errosDoHorario(config));
  }

  if (!modoReservavel(config.modo)) {
    return erros;
  }

  if (ausente(config.antecedencia_min_dias)) {
    erros.push(M.antecedenciaMinObrigatoria);
  }
  if (ausente(config.antecedencia_max_dias)) {
    erros.push(M.antecedenciaMaxObrigatoria);
  }
  const { antecedencia_min_dias: min, antecedencia_max_dias: max } = config;
  if (!ausente(min) && !ausente(max) && Number(min) > Number(max)) {
    erros.push(M.antecedenciaMinMaiorQueMax);
  }
  if (ausente(config.limite_tipo)) {
    erros.push(M.limiteTipoObrigatorio);
  }
  if (ausente(config.limite_valor)) {
    erros.push(M.limiteValorObrigatorio);
  }
  if (ausente(config.quem_pode_reservar)) {
    erros.push(M.quemPodeReservarObrigatorio);
  }
  // A reserva do dia inteiro não tem horas: o limite em horas não a mede.
  if (
    config.modo === ModoEspaco.DIA_INTEIRO &&
    config.limite_tipo === LimiteTipo.HORAS_POR_DIA
  ) {
    erros.push(M.diaInteiroSoComReservasAtivas);
  }

  return erros;
}

function errosDoHorario(config: ConfiguracaoEspaco): string[] {
  const erros: string[] = [];

  if (ausente(config.hora_abertura)) {
    erros.push(M.horaAberturaObrigatoria);
  }
  if (ausente(config.hora_fechamento)) {
    erros.push(M.horaFechamentoObrigatoria);
  }
  if (ausente(config.duracao_bloco_minutos)) {
    erros.push(M.duracaoBlocoObrigatoria);
  }
  if (erros.length > 0) {
    return erros;
  }

  const abertura = minutosDoDia(config.hora_abertura!);
  const fechamento = minutosDoDia(config.hora_fechamento!);

  if (fechamento <= abertura) {
    return [M.fechamentoAntesDaAbertura];
  }
  if (fechamento - abertura < config.duracao_bloco_minutos!) {
    return [M.semBlocoNoHorario];
  }

  return [];
}

/**
 * A configuração como é gravada: as horas em `HH:MM`, o horário nulo fora do
 * modo `horario` e, no modo `livre`, as regras nulas e a aprovação desligada.
 */
export function normalizarConfiguracao(
  config: ConfiguracaoEspaco,
): ConfiguracaoEspaco {
  const horario = config.modo === ModoEspaco.HORARIO;
  const reservavel = modoReservavel(config.modo);

  return {
    modo: config.modo,
    hora_abertura: horario ? horaCurta(config.hora_abertura) : null,
    hora_fechamento: horario ? horaCurta(config.hora_fechamento) : null,
    duracao_bloco_minutos: horario ? config.duracao_bloco_minutos : null,
    antecedencia_min_dias: reservavel ? config.antecedencia_min_dias : null,
    antecedencia_max_dias: reservavel ? config.antecedencia_max_dias : null,
    limite_tipo: reservavel ? config.limite_tipo : null,
    limite_valor: reservavel ? config.limite_valor : null,
    quem_pode_reservar: reservavel ? config.quem_pode_reservar : null,
    requer_aprovacao: reservavel ? config.requer_aprovacao : false,
  };
}
