import { IsIn } from 'class-validator';
import { VinculoMorador } from '../enums/vinculo-morador.enum';

export const MENSAGEM_VINCULO_INVALIDO =
  'O vínculo deve ser proprietario, locatario ou nulo.';

/**
 * Corpo de `PATCH /usuarios/:id/vinculo` (change `reservas-de-espacos`, spec
 * `vinculo-morador`, design D7). O campo é obrigatório, mas aceita `null`, que
 * apaga o vínculo (nulo vale como proprietário). Sem `@IsOptional`: o corpo
 * sem o campo dá 400.
 */
export class UpdateVinculoUsuarioDto {
  @IsIn([VinculoMorador.PROPRIETARIO, VinculoMorador.LOCATARIO, null], {
    message: MENSAGEM_VINCULO_INVALIDO,
  })
  vinculo!: VinculoMorador | null;
}
