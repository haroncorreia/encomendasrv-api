import type { Knex } from 'knex';

/**
 * Quem registrou a reserva feita pela administração em nome do morador
 * (change `reserva-pela-administracao`, card #281, design D2):
 * `reservas.registrada_por`, VARCHAR(36) NULL, com FK para `usuarios.uuid`
 * (`ON UPDATE CASCADE`, `ON DELETE RESTRICT`, como as outras colunas de
 * pessoa da tabela). Nula quando o próprio morador reservou: "feita pela
 * administração" é `registrada_por IS NOT NULL`. A coluna herda a colação da
 * tabela, a mesma de `decidida_por`, que já tem FK para `usuarios.uuid`.
 *
 * Migration aditiva: toda reserva que já existe fica com a coluna nula, sem
 * mudança de comportamento. Roda com a 1.5.0 no ar: ela não lê nem grava a
 * coluna, e o INSERT dela, que não a envia, grava nulo. O DDL do MariaDB não
 * é transacional, por isso a migration roda sem a transação do knex
 * (`config`) e confere o que já existe: uma execução interrompida é retomada
 * pelo `migrate:latest`.
 */
const TABELA = 'reservas';
const COLUNA = 'registrada_por';
const FK = 'reservas_registrada_por_foreign';

export const config = { transaction: false };

async function fkExiste(knex: Knex): Promise<boolean> {
  const [linhas] = (await knex.raw(
    `SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ?
        AND CONSTRAINT_NAME = ? AND CONSTRAINT_TYPE = 'FOREIGN KEY'`,
    [TABELA, FK],
  )) as [unknown[], unknown];

  return linhas.length > 0;
}

export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasColumn(TABELA, COLUNA))) {
    await knex.schema.alterTable(TABELA, (table) => {
      table.string(COLUNA, 36).nullable().after('decidida_em');
    });
  }

  if (!(await fkExiste(knex))) {
    await knex.schema.alterTable(TABELA, (table) => {
      table
        .foreign(COLUNA, FK)
        .references('usuarios.uuid')
        .onUpdate('CASCADE')
        .onDelete('RESTRICT');
    });
  }
}

/**
 * ATENÇÃO: o rollback descarta quem registrou cada reserva feita pela
 * administração; elas continuam válidas como reservas comuns do morador, só
 * sem a marcação. Rode-o só com a API de volta à 1.5.0, que não usa a coluna.
 */
export async function down(knex: Knex): Promise<void> {
  if (await fkExiste(knex)) {
    await knex.schema.alterTable(TABELA, (table) => {
      table.dropForeign([COLUNA], FK);
    });
  }

  if (await knex.schema.hasColumn(TABELA, COLUNA)) {
    await knex.schema.alterTable(TABELA, (table) => {
      table.dropColumn(COLUNA);
    });
  }
}
