import type { Knex } from 'knex';

/**
 * Fuso horário do condomínio (change `reservas-de-espacos`, card #271, design
 * D2): `fuso_horario`, VARCHAR(64) NOT NULL com padrão `America/Rio_Branco`.
 * É o fuso IANA em que as regras de reserva calculam "hoje", a antecedência e
 * os horários de funcionamento.
 *
 * Migration aditiva: nenhuma coluna existente é alterada, e todo condomínio
 * que já existe fica com o padrão. Roda com a 1.4.8 no ar: ela ignora a
 * coluna, e o INSERT dela, que não a envia, recebe o padrão. O DDL do MariaDB
 * não é transacional, por isso a migration roda sem a transação do knex
 * (`config`) e confere o que já existe: uma execução interrompida é retomada
 * pelo `migrate:latest`.
 */
const TABELA = 'condominios';
const COLUNA = 'fuso_horario';
const FUSO_PADRAO = 'America/Rio_Branco';

export const config = { transaction: false };

export async function up(knex: Knex): Promise<void> {
  if (await knex.schema.hasColumn(TABELA, COLUNA)) {
    return;
  }

  await knex.schema.alterTable(TABELA, (table) => {
    table
      .string(COLUNA, 64)
      .notNullable()
      .defaultTo(FUSO_PADRAO)
      .after('cadastro_publico');
  });
}

/**
 * ATENÇÃO: o rollback descarta o fuso de cada condomínio. Rode-o só com a API
 * de volta à 1.4.8, que não usa a coluna.
 */
export async function down(knex: Knex): Promise<void> {
  if (await knex.schema.hasColumn(TABELA, COLUNA)) {
    await knex.schema.alterTable(TABELA, (table) => {
      table.dropColumn(COLUNA);
    });
  }
}
