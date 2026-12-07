import { Transform } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsUUID, Matches } from 'class-validator';

/**
 * Quadra e lote chegam como texto ou número inteiro (ex.: `3`) e são
 * comparados sem os espaços das pontas. O resto é recusado pela validação.
 */
const comoTexto = ({ value }: { value: unknown }): unknown => {
  if (typeof value === 'number' && Number.isInteger(value)) {
    return String(value);
  }
  return typeof value === 'string' ? value.trim() : value;
};

/**
 * Unidade nova do modelo horizontal (spec `cadastro-unidades`, change
 * `admins-e-moradores-por-condominio`, card #259, decisão 1 do design): o
 * código não é informado, é montado pela API com a quadra e o lote completados
 * com zero à esquerda (quadra 1, lote 2 → `0102`).
 */
export class CreateUnidadeDto {
  @Transform(comoTexto)
  @IsNotEmpty({ message: 'A quadra é obrigatória.' })
  @Matches(/^\d{1,2}$/, { message: 'A quadra deve ter 1 ou 2 dígitos.' })
  quadra!: string;

  @Transform(comoTexto)
  @IsNotEmpty({ message: 'O lote é obrigatório.' })
  @Matches(/^\d{1,2}$/, { message: 'O lote deve ter 1 ou 2 dígitos.' })
  lote!: string;

  /**
   * Condomínio da unidade. O admin cria só no próprio e pode omiti-lo; o
   * `super` informa em qual (regra do `resolverCondominioDeCriacao`).
   */
  @IsOptional()
  @IsUUID('all', { message: 'O condomínio deve ser um UUID válido.' })
  uuid_condominio?: string;
}
