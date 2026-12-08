import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsUUID, ValidateIf } from 'class-validator';
import { aparar, DataValida, TextoObrigatorio } from './validadores';

/**
 * Corpo de `POST /reservas/bloqueios` (change `reservas-de-espacos`, spec
 * `espacos-reservaveis`, "Bloqueios de datas pelo admin"):
 * - `data_inicio` e `data_fim` inclusivas, na data local do condomínio; sem
 *   `data_fim`, o bloqueio é de um dia só;
 * - `uuid_espaco` nulo ou ausente bloqueia todos os espaços do condomínio;
 * - `recorrente_anual` repete o dia e o mês todo ano (padrão `false`);
 * - `motivo` obrigatório, até 255 caracteres.
 *
 * O `super` informa `uuid_condominio` (ou só o espaço, cujo condomínio vale).
 */
export class CreateBloqueioDto {
  @DataValida('A data de início deve ser uma data válida (AAAA-MM-DD).')
  data_inicio!: string;

  @ValidateIf((dto: CreateBloqueioDto) => dto.data_fim !== undefined)
  @DataValida('A data de fim deve ser uma data válida (AAAA-MM-DD).')
  data_fim?: string;

  @Transform(aparar)
  @TextoObrigatorio(255, {
    obrigatorio: 'O motivo do bloqueio é obrigatório.',
    tamanho: 'O motivo deve ter até 255 caracteres.',
  })
  motivo!: string;

  @ValidateIf((dto: CreateBloqueioDto) => dto.recorrente_anual !== undefined)
  @IsBoolean({
    message: 'O campo recorrente_anual deve ser verdadeiro ou falso.',
  })
  recorrente_anual?: boolean = false;

  @IsOptional()
  @IsUUID('all', { message: 'O espaço deve ser um UUID válido.' })
  uuid_espaco?: string | null;

  @IsOptional()
  @IsUUID('all', { message: 'O condomínio deve ser um UUID válido.' })
  uuid_condominio?: string;
}
