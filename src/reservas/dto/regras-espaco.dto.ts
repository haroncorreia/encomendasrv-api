import { Transform } from 'class-transformer';
import { IsIn, IsOptional, Matches } from 'class-validator';
import { LimiteTipo } from '../enums/limite-tipo.enum';
import { QuemPodeReservar } from '../enums/quem-pode-reservar.enum';
import { DecimalNaFaixa, InteiroNaFaixa, TextoAte } from './validadores';

/** `HH:MM`, de 00:00 a 23:59. */
export const FORMATO_HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
/** `HH:MM`, de 00:00 a 24:00 (o fechamento pode ser a meia-noite). */
export const FORMATO_HORA_FECHAMENTO = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;

/** Maior antecedência e prazo aceitos, em dias (10 anos). */
export const MAXIMO_DIAS = 3650;

/** Tamanho máximo do HTML dos termos de uso recebido (card #307, design D3). */
export const MAXIMO_TERMOS_USO = 20000;

/** Texto vazio (ou só com espaços) vale como nulo; o resto é aparado. */
const textoOuNulo = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() || null : value;

/**
 * Campos do espaço que se comportam igual na criação e na alteração (change
 * `reservas-de-espacos`, spec `espacos-reservaveis`): todos opcionais, e o
 * nulo apaga o valor. Aqui fica o tipo e a faixa de cada um; o que o modo
 * exige é validado sobre o estado final do espaço
 * (`regras/configuracao-espaco.ts`).
 */
export class RegrasEspacoDto {
  @IsOptional()
  @Matches(FORMATO_HORA, {
    message: 'A hora de abertura deve estar no formato HH:MM.',
  })
  hora_abertura?: string | null;

  @IsOptional()
  @Matches(FORMATO_HORA_FECHAMENTO, {
    message: 'A hora de fechamento deve estar no formato HH:MM (até 24:00).',
  })
  hora_fechamento?: string | null;

  @IsOptional()
  @InteiroNaFaixa(
    5,
    1440,
    'A duração do bloco deve ser um número inteiro de 5 a 1440 minutos.',
  )
  duracao_bloco_minutos?: number | null;

  @IsOptional()
  @InteiroNaFaixa(
    0,
    MAXIMO_DIAS,
    `A antecedência mínima deve ser um número inteiro de 0 a ${MAXIMO_DIAS} dias.`,
  )
  antecedencia_min_dias?: number | null;

  @IsOptional()
  @InteiroNaFaixa(
    0,
    MAXIMO_DIAS,
    `A antecedência máxima deve ser um número inteiro de 0 a ${MAXIMO_DIAS} dias.`,
  )
  antecedencia_max_dias?: number | null;

  @IsOptional()
  @IsIn([LimiteTipo.HORAS_POR_DIA, LimiteTipo.RESERVAS_ATIVAS], {
    message: 'O tipo de limite deve ser horas_por_dia ou reservas_ativas.',
  })
  limite_tipo?: LimiteTipo | null;

  @IsOptional()
  @InteiroNaFaixa(
    1,
    999,
    'O valor do limite deve ser um número inteiro de 1 a 999.',
  )
  limite_valor?: number | null;

  @IsOptional()
  @IsIn(
    [QuemPodeReservar.PROPRIETARIO, QuemPodeReservar.PROPRIETARIO_E_LOCATARIO],
    {
      message:
        'Quem pode reservar deve ser proprietario ou proprietario_e_locatario.',
    },
  )
  quem_pode_reservar?: QuemPodeReservar | null;

  // Informativos: o sistema os exibe, sem cobrar nem bloquear nada.

  @IsOptional()
  @InteiroNaFaixa(
    1,
    99999,
    'A capacidade deve ser um número inteiro de 1 a 99999 pessoas.',
  )
  capacidade_pessoas?: number | null;

  @IsOptional()
  @DecimalNaFaixa(
    0,
    99999999.99,
    2,
    'A taxa deve ser um valor de 0 a 99999999.99, com até duas casas decimais.',
  )
  taxa_valor?: number | null;

  @IsOptional()
  @InteiroNaFaixa(
    0,
    MAXIMO_DIAS,
    `O prazo de cancelamento sem taxa deve ser um número inteiro de 0 a ${MAXIMO_DIAS} dias.`,
  )
  prazo_cancelamento_sem_taxa_dias?: number | null;

  @Transform(textoOuNulo)
  @IsOptional()
  @TextoAte(500, 'As observações devem ter até 500 caracteres.')
  observacoes?: string | null;

  /**
   * Termos de uso do espaço (change `termos-de-uso-por-espaco`, card #307,
   * spec `espacos-reservaveis`): o HTML do editor, validado como veio (texto
   * de até 20.000 caracteres, ou nulo) e limpo pelo service antes de gravar
   * (`regras/termos-de-uso.ts`). Opcional nos dois corpos: o POST sem ele
   * cria o espaço sem termos, e o PATCH sem ele (o dos apps 1.5.0) mantém os
   * gravados. Nulo apaga os termos.
   */
  @IsOptional()
  @TextoAte(
    MAXIMO_TERMOS_USO,
    'Os termos de uso devem ser um texto de até 20.000 caracteres.',
  )
  termos_uso?: string | null;
}
