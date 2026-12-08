import type { Knex } from 'knex';

/**
 * Vínculo do morador com a unidade (change `reservas-de-espacos`, card #271,
 * spec `vinculo-morador`): `vinculo`, ENUM('proprietario', 'locatario') NULL.
 * Nulo vale como `proprietario` nas regras de reserva.
 *
 * Migration aditiva: a coluna é nula e sem padrão, e todo usuário que já
 * existe fica com o vínculo nulo, sem mudança de comportamento. Roda com a
 * 1.4.8 no ar: ela não lê nem grava a coluna. O DDL do MariaDB não é
 * transacional, por isso a migration roda sem a transação do knex (`config`)
 * e confere o que já existe: uma execução interrompida é retomada pelo
 * `migrate:latest`.
 */
const TABELA = 'usuarios';
const COLUNA = 'vinculo';
const VALORES = ['proprietario', 'locatario'];

export const config = { transaction: false };

export async function up(knex: Knex): Promise<void> {
  if (await knex.schema.hasColumn(TABELA, COLUNA)) {
    return;
  }

  await knex.schema.alterTable(TABELA, (table) => {
    table.enu(COLUNA, VALORES).nullable().after('perfil');
  });
}

/**
 * ATENÇÃO: o rollback descarta o vínculo de cada morador. Rode-o só com a API
 * de volta à 1.4.8, que não usa a coluna.
 */
export async function down(knex: Knex): Promise<void> {
  if (await knex.schema.hasColumn(TABELA, COLUNA)) {
    await knex.schema.alterTable(TABELA, (table) => {
      table.dropColumn(COLUNA);
    });
  }
}
