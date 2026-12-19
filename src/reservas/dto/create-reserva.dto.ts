import { IsBoolean, IsOptional, IsUUID, Matches } from 'class-validator';
import { FORMATO_HORA } from './regras-espaco.dto';
import { DataValida } from './validadores';

/**
 * O pedido de reserva, comum a `POST /reservas` e a
 * `POST /reservas/em-nome-de-morador` (change `reservas-de-espacos`, spec
 * `reservas-de-espacos`): o espaço, a data local do condomínio e, no modo
 * `horario`, a hora de início do bloco. No modo `dia_inteiro`, a hora é
 * ignorada.
 */
export class PedidoReservaDto {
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

/**
 * Corpo de `POST /reservas`: o pedido, para a unidade do morador, e a
 * ciência da taxa (card #308, change `ciencia-da-taxa-na-reserva`, design
 * D5). `ciente_taxa` é opcional e só vale no espaço com taxa maior que zero:
 * `true` grava a ciência, e `false` dá 400. Sem o campo (ou nulo), como no
 * corpo do app 1.5.0, a reserva é aceita com a ciência nula. A reserva pela
 * administração não tem o campo.
 */
export class CreateReservaDto extends PedidoReservaDto {
  @IsOptional()
  @IsBoolean({ message: 'O campo ciente_taxa deve ser verdadeiro ou falso.' })
  ciente_taxa?: boolean | null;
}
