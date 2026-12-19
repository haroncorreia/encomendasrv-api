import { IsUUID } from 'class-validator';
import { PedidoReservaDto } from './create-reserva.dto';

/**
 * Corpo de `POST /reservas/em-nome-de-morador` (change
 * `reserva-pela-administracao`, design D1): o pedido do `POST /reservas`,
 * com as mesmas validações e mensagens, mais o morador em nome de quem a
 * administração reserva. A unidade e o vínculo são os desse morador. Sem a
 * ciência da taxa (card #308, design D5): a reserva pela administração não a
 * exige nem a aceita (`ciente_taxa` dá 400).
 */
export class CreateReservaEmNomeDeMoradorDto extends PedidoReservaDto {
  @IsUUID('all', { message: 'Informe o morador (uuid_morador) da reserva.' })
  uuid_morador!: string;
}
