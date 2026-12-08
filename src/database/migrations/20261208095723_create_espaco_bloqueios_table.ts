import type { Knex } from 'knex';

/**
 * Datas bloqueadas para reserva (change `reservas-de-espacos`, card #271,
 * design D3, spec `espacos-reservaveis`):
 * - `data_inicio` e `data_fim` inclusivas, na data local do condomínio;
 * - `uuid_espaco` nulo bloqueia todos os espaços do condomínio;
 * - `recorrente_anual` repete o mesmo dia e mês todo ano, inclusive na virada
 *   de ano (ex.: 31/12 a 01/01);
 * - remoção física pela API, com auditoria.
 *
 * O `uuid_condominio` é duplicado do espaço, para as consultas de isolamento
 * filtrarem sem join. Migration só aditiva: a tabela nasce vazia.
 */
const TABELA = 'espaco_bloqueios';

export async function up(knex: Knex): Promise<void> {
  if (await knex.schema.hasTable(TABELA)) {
    return;
  }

  await knex.schema.createTable(TABELA, (table) => {
    table.string('uuid', 36).primary().notNullable();
    table.string('uuid_condominio', 36).notNullable();
    table.string('uuid_espaco', 36).nullable();
    table.date('data_inicio').notNullable();
    table.date('data_fim').notNullable();
    table.boolean('recorrente_anual').notNullable().defaultTo(false);
    table.string('motivo', 255).notNullable();

    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.string('created_by', 255).notNullable();
    table.timestamp('updated_at').notNullable().defaultTo(knex.fn.now());
    table.string('updated_by', 255).notNullable();

    table.index(
      ['uuid_condominio', 'data_inicio'],
      'espaco_bloqueios_condominio_data_inicio_index',
    );

    table
      .foreign('uuid_condominio')
      .references('condominios.uuid')
      .onUpdate('CASCADE')
      .onDelete('RESTRICT');
    table
      .foreign('uuid_espaco')
      .references('espacos.uuid')
      .onUpdate('CASCADE')
      .onDelete('RESTRICT');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(TABELA);
}
