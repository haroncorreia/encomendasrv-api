import { IsUUID } from 'class-validator';
import { CreateReservaDto } from './create-reserva.dto';

/**
 * Corpo de `POST /reservas/em-nome-de-morador` (change
 * `reserva-pela-administracao`, design D1): o do `POST /reservas`, com as
 * mesmas validações e mensagens, mais o morador em nome de quem a
 * administração reserva. A unidade e o vínculo são os desse morador.
 */
export class CreateReservaEmNomeDeMoradorDto extends CreateReservaDto {
  @IsUUID('all', { message: 'Informe o morador (uuid_morador) da reserva.' })
  uuid_morador!: string;
}
