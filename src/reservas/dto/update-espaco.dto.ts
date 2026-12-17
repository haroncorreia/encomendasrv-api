import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, ValidateIf } from 'class-validator';
import { ModoEspaco } from '../enums/modo-espaco.enum';
import {
  MENSAGEM_ATIVO_INVALIDO,
  MENSAGEM_EXIBIR_QUEM_RESERVOU_INVALIDO,
  MENSAGEM_MODO_INVALIDO,
  MENSAGEM_REQUER_APROVACAO_INVALIDO,
  MENSAGENS_NOME_ESPACO,
  MODOS_ESPACO,
} from './create-espaco.dto';
import { RegrasEspacoDto } from './regras-espaco.dto';
import { aparar, TextoObrigatorio } from './validadores';

/**
 * Corpo de `PATCH /reservas/espacos/:id`: só muda o que vem. `nome`, `modo`,
 * `ativo`, `requer_aprovacao` e `exibir_quem_reservou` não aceitam nulo; os
 * demais campos aceitam, para apagar o valor. O resultado (o espaço gravado
 * com a alteração por cima) passa pelas regras do modo. O espaço não muda de
 * condomínio. `ativo: false` desativa o espaço: ele deixa de aceitar reservas
 * novas, e as feitas continuam valendo. O PATCH sem `exibir_quem_reservou`
 * (o da 1.5.0) mantém a opção gravada.
 */
export class UpdateEspacoDto extends RegrasEspacoDto {
  @Transform(aparar)
  @ValidateIf((dto: UpdateEspacoDto) => dto.nome !== undefined)
  @TextoObrigatorio(100, MENSAGENS_NOME_ESPACO)
  nome?: string;

  @ValidateIf((dto: UpdateEspacoDto) => dto.modo !== undefined)
  @IsIn(MODOS_ESPACO, { message: MENSAGEM_MODO_INVALIDO })
  modo?: ModoEspaco;

  @ValidateIf((dto: UpdateEspacoDto) => dto.ativo !== undefined)
  @IsBoolean({ message: MENSAGEM_ATIVO_INVALIDO })
  ativo?: boolean;

  @ValidateIf((dto: UpdateEspacoDto) => dto.requer_aprovacao !== undefined)
  @IsBoolean({ message: MENSAGEM_REQUER_APROVACAO_INVALIDO })
  requer_aprovacao?: boolean;

  @ValidateIf((dto: UpdateEspacoDto) => dto.exibir_quem_reservou !== undefined)
  @IsBoolean({ message: MENSAGEM_EXIBIR_QUEM_RESERVOU_INVALIDO })
  exibir_quem_reservou?: boolean;
}
