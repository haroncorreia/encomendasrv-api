import { Transform } from 'class-transformer';
import { MENSAGEM_TAMANHO_MOTIVO } from './cancelar-reserva.dto';
import { aparar, TextoObrigatorio } from './validadores';

/** Corpo de `PATCH /reservas/:id/recusar`: `motivo` obrigatório. */
export class RecusarReservaDto {
  @Transform(aparar)
  @TextoObrigatorio(255, {
    obrigatorio: 'Informe o motivo da recusa.',
    tamanho: MENSAGEM_TAMANHO_MOTIVO,
  })
  motivo!: string;
}
