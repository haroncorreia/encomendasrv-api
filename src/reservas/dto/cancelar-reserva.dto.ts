import { Transform } from 'class-transformer';
import { IsOptional } from 'class-validator';
import { aparar, TextoAte } from './validadores';

export const MENSAGEM_TAMANHO_MOTIVO = 'O motivo deve ter até 255 caracteres.';

/**
 * Corpo de `PATCH /reservas/:id/cancelar`: `motivo` obrigatório para admin e
 * super (400 sem ele, conferido no service) e opcional para o morador.
 */
export class CancelarReservaDto {
  @IsOptional()
  @Transform(aparar)
  @TextoAte(255, MENSAGEM_TAMANHO_MOTIVO)
  motivo?: string;
}
