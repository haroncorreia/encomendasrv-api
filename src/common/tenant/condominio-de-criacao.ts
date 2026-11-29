import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Knex } from 'knex';
import { EscopoCondominio, SEM_CONDOMINIO } from './escopo-condominio.service';

/**
 * 403 de quem não é `super`, com o texto de cada recurso (ex.: "criar
 * usuários" ou "criar transportadoras").
 */
export interface MensagensCondominioDeCriacao {
  /** Quem chama não tem condomínio. */
  semCondominio: string;
  /** Quem chama informou um condomínio que não é o dele. */
  outroCondominio: string;
}

/**
 * Condomínio de um registro criado por quem chama (regra do card #167, spec
 * `isolamento-multitenant-usuarios`, compartilhada com transportadoras pelo
 * card #220). Recebe o escopo já resolvido pelo `EscopoCondominioService`:
 * - quem não é `super` cria só no próprio condomínio: 403 se não tiver
 *   condomínio ou se informar outro;
 * - o `super` usa o condomínio informado, que precisa existir e não estar
 *   excluído, ou, sem ele, o único condomínio não excluído. Com nenhum ou
 *   mais de um, recusa (400) em vez de adivinhar.
 *
 * Roda antes do insert e na transação dele (`qb`): quando recusa, nada é
 * gravado.
 */
export async function resolverCondominioDeCriacao(
  escopo: EscopoCondominio,
  informado: string | undefined,
  qb: Knex | Knex.Transaction,
  mensagens: MensagensCondominioDeCriacao,
): Promise<string> {
  if (escopo === null) {
    return condominioEscolhidoPeloSuper(informado, qb);
  }

  if (escopo === SEM_CONDOMINIO) {
    throw new ForbiddenException(mensagens.semCondominio);
  }

  // O `@IsUUID` aceita maiúsculas: compara sem diferenciar caixa.
  if (informado && informado.toLowerCase() !== escopo.toLowerCase()) {
    throw new ForbiddenException(mensagens.outroCondominio);
  }

  return escopo;
}

async function condominioEscolhidoPeloSuper(
  informado: string | undefined,
  qb: Knex | Knex.Transaction,
): Promise<string> {
  if (informado) {
    const condominio = await qb('condominios')
      .where({ uuid: informado })
      .whereNull('deleted_at')
      .first<{ uuid: string } | undefined>('uuid');

    if (!condominio) {
      throw new BadRequestException(
        `Condomínio '${informado}' não encontrado.`,
      );
    }

    return condominio.uuid;
  }

  const condominios: string[] = await qb('condominios')
    .whereNull('deleted_at')
    .limit(2)
    .pluck('uuid');

  if (condominios.length !== 1) {
    throw new BadRequestException('Informe o condomínio (uuid_condominio).');
  }

  return condominios[0];
}
