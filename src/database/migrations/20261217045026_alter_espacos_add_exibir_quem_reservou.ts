import type { Knex } from 'knex';

/**
 * Opção do espaço de mostrar quem reservou (change
 * `exibir-quem-reservou-por-espaco`, card #280, design D1, spec
 * `espacos-reservaveis`): `exibir_quem_reservou`, BOOLEAN NOT NULL com padrão
 * `false`. Ligada, a disponibilidade do espaço traz o nome e a unidade de
 * quem reservou cada bloco ocupado.
 *
 * Migration aditiva: nenhuma coluna existente é alterada, e todo espaço que
 * já existe fica com a opção desligada, sem mudança de comportamento. Roda
 * com a 1.5.0 no ar: ela ignora a coluna, e o INSERT dela, que não a envia,
 * recebe o padrão. O DDL do MariaDB não é transacional, por isso a migration
 * roda sem a transação do knex (`config`) e confere o que já existe: uma
 * execução interrompida é retomada pelo `migrate:latest`.
 */
const TABELA = 'espacos';
const COLUNA = 'exibir_quem_reservou';

export const config = { transaction: false };

export async function up(knex: Knex): Promise<void> {
  if (await knex.schema.hasColumn(TABELA, COLUNA)) {
    return;
  }

  await knex.schema.alterTable(TABELA, (table) => {
    table
      .boolean(COLUNA)
      .notNullable()
      .defaultTo(false)
      .after('requer_aprovacao');
  });
}

/**
 * ATENÇÃO: o rollback descarta em quais espaços a opção estava ligada. Rode-o
 * só com a API de volta à 1.5.0, que não usa a coluna.
 */
export async function down(knex: Knex): Promise<void> {
  if (await knex.schema.hasColumn(TABELA, COLUNA)) {
    await knex.schema.alterTable(TABELA, (table) => {
      table.dropColumn(COLUNA);
    });
  }
}
