import type { Knex } from 'knex';

/**
 * Reservas de espaços (change `reservas-de-espacos`, card #271, design D1 e
 * D3, spec `reservas-de-espacos`):
 * - `data`, `hora_inicio` e `hora_fim` na hora local do condomínio, sem
 *   instante UTC; as horas ficam nulas no modo `dia_inteiro`;
 * - a reserva é da unidade (`uuid_unidade`) e guarda quem a fez
 *   (`uuid_usuario`); continua valendo se o morador for revogado, excluído ou
 *   mudar de unidade;
 * - `pendente` e `confirmada` são as ativas: ocupam o bloco e contam no
 *   limite;
 * - decisão do admin: `motivo`, `cancelada_por`/`cancelada_em` e
 *   `decidida_por`/`decidida_em` (aprovar ou recusar), com o uuid de quem
 *   decidiu.
 *
 * O `uuid_condominio` é duplicado do espaço, para as consultas de isolamento
 * filtrarem sem join. Índices: (`uuid_espaco`, `data`, `status`), para a
 * ocupação do dia, e (`uuid_unidade`, `uuid_espaco`, `status`), para o limite
 * da unidade. Migration só aditiva: a tabela nasce vazia.
 */
const TABELA = 'reservas';

export async function up(knex: Knex): Promise<void> {
  if (await knex.schema.hasTable(TABELA)) {
    return;
  }

  await knex.schema.createTable(TABELA, (table) => {
    table.string('uuid', 36).primary().notNullable();
    table.string('uuid_condominio', 36).notNullable();
    table.string('uuid_espaco', 36).notNullable();
    table.string('uuid_unidade', 36).notNullable();
    table.string('uuid_usuario', 36).notNullable();
    table.date('data').notNullable();
    table.time('hora_inicio').nullable();
    table.time('hora_fim').nullable();
    table
      .enu('status', ['pendente', 'confirmada', 'cancelada', 'recusada'])
      .notNullable();

    table.string('motivo', 255).nullable();
    table.string('cancelada_por', 36).nullable();
    table.timestamp('cancelada_em').nullable();
    table.string('decidida_por', 36).nullable();
    table.timestamp('decidida_em').nullable();

    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.string('created_by', 255).notNullable();
    table.timestamp('updated_at').notNullable().defaultTo(knex.fn.now());
    table.string('updated_by', 255).notNullable();

    table.index(
      ['uuid_espaco', 'data', 'status'],
      'reservas_espaco_data_status_index',
    );
    table.index(
      ['uuid_unidade', 'uuid_espaco', 'status'],
      'reservas_unidade_espaco_status_index',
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
    table
      .foreign('uuid_unidade')
      .references('unidades.uuid')
      .onUpdate('CASCADE')
      .onDelete('RESTRICT');
    table
      .foreign('uuid_usuario')
      .references('usuarios.uuid')
      .onUpdate('CASCADE')
      .onDelete('RESTRICT');
    table
      .foreign('cancelada_por')
      .references('usuarios.uuid')
      .onUpdate('CASCADE')
      .onDelete('RESTRICT');
    table
      .foreign('decidida_por')
      .references('usuarios.uuid')
      .onUpdate('CASCADE')
      .onDelete('RESTRICT');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(TABELA);
}
