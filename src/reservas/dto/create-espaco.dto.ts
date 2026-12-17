import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsUUID,
  ValidateIf,
} from 'class-validator';
import { ModoEspaco } from '../enums/modo-espaco.enum';
import { RegrasEspacoDto } from './regras-espaco.dto';
import { aparar, TextoObrigatorio } from './validadores';

export const MODOS_ESPACO = [
  ModoEspaco.LIVRE,
  ModoEspaco.HORARIO,
  ModoEspaco.DIA_INTEIRO,
];
export const MENSAGEM_MODO_INVALIDO =
  'O modo deve ser livre, horario ou dia_inteiro.';
export const MENSAGENS_NOME_ESPACO = {
  obrigatorio: 'O nome do espaço é obrigatório.',
  tamanho: 'O nome do espaço deve ter até 100 caracteres.',
};
export const MENSAGEM_ATIVO_INVALIDO =
  'O campo ativo deve ser verdadeiro ou falso.';
export const MENSAGEM_REQUER_APROVACAO_INVALIDO =
  'O campo requer_aprovacao deve ser verdadeiro ou falso.';
export const MENSAGEM_EXIBIR_QUEM_RESERVOU_INVALIDO =
  'O campo exibir_quem_reservou deve ser verdadeiro ou falso.';

/**
 * Corpo de `POST /reservas/espacos` (change `reservas-de-espacos`, spec
 * `espacos-reservaveis`). `requer_aprovacao` e `exibir_quem_reservou` valem
 * `false` e `ativo` vale `true` quando não vêm (o corpo da 1.5.0, sem
 * `exibir_quem_reservou`, continua aceito). O condomínio é o de quem chama: o
 * `super` informa `uuid_condominio` (ou usa o único condomínio), e o admin
 * que informa outro recebe 403.
 */
export class CreateEspacoDto extends RegrasEspacoDto {
  @Transform(aparar)
  @TextoObrigatorio(100, MENSAGENS_NOME_ESPACO)
  nome!: string;

  @IsIn(MODOS_ESPACO, { message: MENSAGEM_MODO_INVALIDO })
  modo!: ModoEspaco;

  @ValidateIf((dto: CreateEspacoDto) => dto.ativo !== undefined)
  @IsBoolean({ message: MENSAGEM_ATIVO_INVALIDO })
  ativo?: boolean = true;

  @ValidateIf((dto: CreateEspacoDto) => dto.requer_aprovacao !== undefined)
  @IsBoolean({ message: MENSAGEM_REQUER_APROVACAO_INVALIDO })
  requer_aprovacao?: boolean = false;

  /**
   * Mostrar, na disponibilidade, o nome e a unidade de quem reservou cada
   * bloco (change `exibir-quem-reservou-por-espaco`, design D1). Vale para
   * qualquer modo, com efeito só nos que têm blocos (`horario` e
   * `dia_inteiro`).
   */
  @ValidateIf((dto: CreateEspacoDto) => dto.exibir_quem_reservou !== undefined)
  @IsBoolean({ message: MENSAGEM_EXIBIR_QUEM_RESERVOU_INVALIDO })
  exibir_quem_reservou?: boolean = false;

  @IsOptional()
  @IsUUID('all', { message: 'O condomínio deve ser um UUID válido.' })
  uuid_condominio?: string;
}
