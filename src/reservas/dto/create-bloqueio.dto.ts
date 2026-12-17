import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsUUID, ValidateIf } from 'class-validator';
import { FORMATO_HORA, FORMATO_HORA_FECHAMENTO } from './regras-espaco.dto';
import {
  aparar,
  DataValida,
  HoraDaFaixa,
  ListaDeInteirosSemRepeticao,
  MensagensDaFaixa,
  PontaDaFaixa,
  TextoObrigatorio,
} from './validadores';

/** As duas horas da faixa: o fim pode ser a meia-noite (24:00). */
const INICIO_DA_FAIXA: PontaDaFaixa = {
  campo: 'hora_inicio',
  formato: FORMATO_HORA,
};
const FIM_DA_FAIXA: PontaDaFaixa = {
  campo: 'hora_fim',
  formato: FORMATO_HORA_FECHAMENTO,
};

const MENSAGENS_DA_FAIXA: MensagensDaFaixa = {
  formatoInicio: 'A hora de início do bloqueio deve estar no formato HH:MM.',
  formatoFim:
    'A hora de fim do bloqueio deve estar no formato HH:MM (até 24:00).',
  soUmaHora:
    'Informe a hora de início e a de fim do bloqueio, ou nenhuma das duas.',
  fimAntesDoInicio:
    'A hora de fim do bloqueio deve ser posterior à hora de início.',
};

/**
 * Corpo de `POST /reservas/bloqueios` (change `reservas-de-espacos`, spec
 * `espacos-reservaveis`, "Bloqueios de datas pelo admin"):
 * - `data_inicio` e `data_fim` inclusivas, na data local do condomínio; sem
 *   `data_fim`, o bloqueio é de um dia só (o semanal, sem término);
 * - `uuid_espaco` nulo ou ausente bloqueia todos os espaços do condomínio;
 * - `recorrente_anual` repete o dia e o mês todo ano (padrão `false`);
 * - `motivo` obrigatório, até 255 caracteres.
 *
 * Bloqueio semanal e por faixa (change `bloqueios-recorrentes-por-horario`,
 * card #279, design D6), campos opcionais que o app 1.5.0 não envia:
 * - `dias_semana`: lista não vazia, sem repetição, de 0 (domingo) a 6
 *   (sábado); o bloqueio vale só nesses dias da vigência;
 * - `hora_inicio` e `hora_fim`: HH:MM (o fim até 24:00), as duas ou nenhuma,
 *   com o fim depois do início; o bloqueio vale só na faixa.
 * Nulo vale como ausente. A faixa só é aceita no bloqueio de um espaço do
 * modo `horario`, e o anual não se combina com o semanal: isso é conferido
 * no serviço.
 *
 * O `super` informa `uuid_condominio` (ou só o espaço, cujo condomínio vale).
 */
export class CreateBloqueioDto {
  @DataValida('A data de início deve ser uma data válida (AAAA-MM-DD).')
  data_inicio!: string;

  @ValidateIf((dto: CreateBloqueioDto) => dto.data_fim !== undefined)
  @DataValida('A data de fim deve ser uma data válida (AAAA-MM-DD).')
  data_fim?: string;

  @Transform(aparar)
  @TextoObrigatorio(255, {
    obrigatorio: 'O motivo do bloqueio é obrigatório.',
    tamanho: 'O motivo deve ter até 255 caracteres.',
  })
  motivo!: string;

  @ValidateIf((dto: CreateBloqueioDto) => dto.recorrente_anual !== undefined)
  @IsBoolean({
    message: 'O campo recorrente_anual deve ser verdadeiro ou falso.',
  })
  recorrente_anual?: boolean = false;

  @IsOptional()
  @ListaDeInteirosSemRepeticao(
    0,
    6,
    'Os dias da semana devem ser uma lista não vazia, sem repetição, de inteiros de 0 (domingo) a 6 (sábado).',
  )
  dias_semana?: number[] | null;

  @IsOptional()
  @HoraDaFaixa('inicio', INICIO_DA_FAIXA, FIM_DA_FAIXA, MENSAGENS_DA_FAIXA)
  hora_inicio?: string | null;

  @IsOptional()
  @HoraDaFaixa('fim', INICIO_DA_FAIXA, FIM_DA_FAIXA, MENSAGENS_DA_FAIXA)
  hora_fim?: string | null;

  @IsOptional()
  @IsUUID('all', { message: 'O espaço deve ser um UUID válido.' })
  uuid_espaco?: string | null;

  @IsOptional()
  @IsUUID('all', { message: 'O condomínio deve ser um UUID válido.' })
  uuid_condominio?: string;
}
