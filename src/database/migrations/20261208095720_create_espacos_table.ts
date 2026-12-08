import type { Knex } from 'knex';

/**
 * Espaços comuns reservados pelos moradores (change `reservas-de-espacos`,
 * card #271, design D3, spec `espacos-reservaveis`):
 * - `modo`: `livre` (só informativo), `horario` (blocos de
 *   `duracao_bloco_minutos` entre `hora_abertura` e `hora_fechamento`) ou
 *   `dia_inteiro`;
 * - as colunas de horário ficam nulas fora do modo `horario`, e as regras de
 *   reserva (antecedência, limite, quem pode reservar), no modo `livre`;
 * - `capacidade_pessoas`, `taxa_valor`, `prazo_cancelamento_sem_taxa_dias` e
 *   `observacoes` são só informativos;
 * - não há exclusão: o admin desativa (`ativo = false`).
 *
 * UNIQUE(`uuid_condominio`, `nome`): o nome é único no condomínio (409 na
 * API) e o índice serve à busca por condomínio. Migration só aditiva: nenhuma
 * tabela existente muda, e a tabela nasce vazia.
 */
const TABELA = 'espacos';

export async function up(knex: Knex): Promise<void> {
  if (await knex.schema.hasTable(TABELA)) {
    return;
  }

  await knex.schema.createTable(TABELA, (table) => {
    table.string('uuid', 36).primary().notNullable();
    table.string('uuid_condominio', 36).notNullable();
    table.string('nome', 100).notNullable();
    table.enu('modo', ['livre', 'horario', 'dia_inteiro']).notNullable();
    table.boolean('ativo').notNullable().defaultTo(true);

    // Modo `horario`.
    table.time('hora_abertura').nullable();
    table.time('hora_fechamento').nullable();
    table.smallint('duracao_bloco_minutos').unsigned().nullable();

    // Regras de reserva (modos `horario` e `dia_inteiro`).
    table.smallint('antecedencia_min_dias').unsigned().nullable();
    table.smallint('antecedencia_max_dias').unsigned().nullable();
    table.enu('limite_tipo', ['horas_por_dia', 'reservas_ativas']).nullable();
    table.smallint('limite_valor').unsigned().nullable();
    table
      .enu('quem_pode_reservar', ['proprietario', 'proprietario_e_locatario'])
      .nullable();
    table.boolean('requer_aprovacao').notNullable().defaultTo(false);

    // Informativos.
    table.integer('capacidade_pessoas').unsigned().nullable();
    table.decimal('taxa_valor', 10, 2).nullable();
    table.smallint('prazo_cancelamento_sem_taxa_dias').unsigned().nullable();
    table.string('observacoes', 500).nullable();

    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.string('created_by', 255).notNullable();
    table.timestamp('updated_at').notNullable().defaultTo(knex.fn.now());
    table.string('updated_by', 255).notNullable();

    table.unique(['uuid_condominio', 'nome'], {
      indexName: 'espacos_uuid_condominio_nome_unique',
    });

    table
      .foreign('uuid_condominio')
      .references('condominios.uuid')
      .onUpdate('CASCADE')
      .onDelete('RESTRICT');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(TABELA);
}
