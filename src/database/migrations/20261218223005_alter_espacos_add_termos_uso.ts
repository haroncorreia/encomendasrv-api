import type { Knex } from 'knex';

/**
 * Termos de uso do espaço (change `termos-de-uso-por-espaco`, card #307,
 * design D3, spec `espacos-reservaveis`): `termos_uso`, MEDIUMTEXT NULL, logo
 * depois de `observacoes`. Guarda o HTML de formatação simples que a API
 * limpa antes de gravar. Nulo: o espaço não tem termos. É MEDIUMTEXT, e não
 * TEXT, porque o HTML limpo dos 20.000 caracteres aceitos pode passar dos
 * 65.535 bytes de um TEXT: o texto sai escapado (`&` vira `&amp;`) e cada
 * caractere ocupa até 4 bytes em utf8mb4.
 *
 * Migration aditiva: nenhuma coluna existente é alterada, e todo espaço que
 * já existe fica sem termos, sem mudança de comportamento. Roda com a 1.5.0
 * no ar: ela ignora a coluna, e o INSERT dela, que não a envia, grava nulo.
 * O DDL do MariaDB não é transacional, por isso a migration roda sem a
 * transação do knex (`config`) e confere o que já existe: uma execução
 * interrompida é retomada pelo `migrate:latest`.
 */
const TABELA = 'espacos';
const COLUNA = 'termos_uso';

export const config = { transaction: false };

export async function up(knex: Knex): Promise<void> {
  if (await knex.schema.hasColumn(TABELA, COLUNA)) {
    return;
  }

  await knex.schema.alterTable(TABELA, (table) => {
    table.text(COLUNA, 'mediumtext').nullable().after('observacoes');
  });
}

/**
 * ATENÇÃO: o rollback descarta os termos de uso de todos os espaços. Rode-o
 * só com a API de volta à 1.5.0, que não usa a coluna.
 */
export async function down(knex: Knex): Promise<void> {
  if (await knex.schema.hasColumn(TABELA, COLUNA)) {
    await knex.schema.alterTable(TABELA, (table) => {
      table.dropColumn(COLUNA);
    });
  }
}
