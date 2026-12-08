import { Type } from 'class-transformer';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { StatusReserva } from '../enums/status-reserva.enum';
import { DataValida, InteiroNaFaixa } from './validadores';

/** Limite padrão da página da agenda. */
export const LIMITE_PADRAO_AGENDA = 20;

/**
 * Query de `GET /reservas` (agenda do admin, change `reservas-de-espacos`,
 * design D5): período inclusivo (`de`, `ate`), espaço, status e paginação.
 * O `super` informa `uuid_condominio`.
 */
export class AgendaQueryDto {
  @IsOptional()
  @DataValida('A data inicial (de) deve ser uma data válida (AAAA-MM-DD).')
  de?: string;

  @IsOptional()
  @DataValida('A data final (ate) deve ser uma data válida (AAAA-MM-DD).')
  ate?: string;

  @IsOptional()
  @IsUUID('all', { message: 'O espaço deve ser um UUID válido.' })
  uuid_espaco?: string;

  @IsOptional()
  @IsIn(Object.values(StatusReserva), {
    message: 'O status deve ser pendente, confirmada, cancelada ou recusada.',
  })
  status?: StatusReserva;

  @IsOptional()
  @IsUUID('all', { message: 'O condomínio deve ser um UUID válido.' })
  uuid_condominio?: string;

  @IsOptional()
  @Type(() => Number)
  @InteiroNaFaixa(
    1,
    Number.MAX_SAFE_INTEGER,
    'A página deve ser um número inteiro maior ou igual a 1.',
  )
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @InteiroNaFaixa(1, 100, 'O limite deve ser um número inteiro de 1 a 100.')
  limit?: number;
}
