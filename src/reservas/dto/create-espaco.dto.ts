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

/**
 * Corpo de `POST /reservas/espacos` (change `reservas-de-espacos`, spec
 * `espacos-reservaveis`). `requer_aprovacao` vale `false` e `ativo` vale
 * `true` quando não vêm. O condomínio é o de quem chama: o `super` informa
 * `uuid_condominio` (ou usa o único condomínio), e o admin que informa outro
 * recebe 403.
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

  @IsOptional()
  @IsUUID('all', { message: 'O condomínio deve ser um UUID válido.' })
  uuid_condominio?: string;
}
