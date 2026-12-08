import { IsOptional, IsUUID, Matches } from 'class-validator';
import { FORMATO_HORA } from './regras-espaco.dto';
import { DataValida } from './validadores';

/**
 * Corpo de `POST /reservas` (change `reservas-de-espacos`, spec
 * `reservas-de-espacos`): o espaço, a data local do condomínio e, no modo
 * `horario`, a hora de início do bloco. A unidade é a do morador; no modo
 * `dia_inteiro`, a hora é ignorada.
 */
export class CreateReservaDto {
  @IsUUID('all', { message: 'Informe o espaço (uuid_espaco) da reserva.' })
  uuid_espaco!: string;

  @DataValida('A data deve ser uma data válida (AAAA-MM-DD).')
  data!: string;

  @IsOptional()
  @Matches(FORMATO_HORA, {
    message: 'A hora de início deve estar no formato HH:MM.',
  })
  hora_inicio?: string | null;
}
