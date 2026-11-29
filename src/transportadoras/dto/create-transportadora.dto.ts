import {
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

export class CreateTransportadoraDto {
  @IsString()
  @IsNotEmpty({ message: 'O nome da transportadora é obrigatório.' })
  @MaxLength(100)
  nome!: string;

  /**
   * Condomínio da transportadora (card #220). Opcional: os clientes legados não
   * o enviam, e o service resolve o condomínio pelo ator (spec
   * `isolamento-multitenant-transportadoras`), como no cadastro de funcionário.
   */
  @IsOptional()
  @IsUUID('all', { message: 'O condomínio deve ser um UUID válido.' })
  uuid_condominio?: string;
}
