import type { Knex } from 'knex';

/**
 * Histórico das informações do espaço (change `ciencia-da-taxa-na-reserva`,
 * card #308, design D1 e D3, spec `espacos-reservaveis`, "Histórico das
 * informações do espaço"): `espaco_historico_informacoes`, só de inserção.
 * Cada registro guarda a taxa, o prazo de cancelamento sem taxa e os termos
 * de uso vigentes de um espaço, com os termos completos e limpos (iguais a
 * `espacos.termos_uso`), quem gravou e quando. A reserva com ciência da taxa
 * referencia o registro vigente pelo `uuid`.
 * - `id` BIGINT UNSIGNED AUTO_INCREMENT: a ordem confiável dos registros, já
 *   que o `created_at` é TIMESTAMP sem frações e dois registros podem cair no
 *   mesmo segundo;
 * - `uuid` VARCHAR(36) UNIQUE: a referência externa, a que a reserva guarda;
 * - `uuid_condominio` e `uuid_espaco`, com FK RESTRICT no ON UPDATE e no ON
 *   DELETE: nenhuma mudança no pai altera um registro;
 * - os três valores com os tipos das colunas de `espacos` (os termos em
 *   MEDIUMTEXT, como `espacos.termos_uso`);
 * - sem `updated_at`/`updated_by`: o registro não muda;
 * - índice (`uuid_espaco`, `id`): o último registro do espaço, e também a FK.
 *
 * A tabela usa a colação de `espacos.uuid`: a FK de coluna de texto exige a
 * mesma colação dos dois lados (o mesmo cuidado da migration de
 * transportadoras por condomínio).
 *
 * Registro inicial: cada espaço que ainda não tem registro ganha um, com os
 * valores atuais e `created_by` = 'sistema (registro inicial)'.
 *
 * Migration aditiva: nenhuma tabela existente muda. Roda com a 1.5.0 no ar:
 * ela não conhece a tabela, e o espaço que ela criar ou alterar até o
 * restart fica sem registro novo; a reserva com ciência confere o registro
 * vigente e grava o que faltar (design D6). O DDL do MariaDB não é
 * transacional, por isso a migration roda sem a transação do knex
 * (`config`) e confere o que já existe: uma execução interrompida é retomada
 * pelo `migrate:latest`, sem duplicar o registro inicial.
 */
const TABELA = 'espaco_historico_informacoes';
const ESPACOS = 'espacos';
const INDICE_ESPACO_ID = 'espaco_historico_informacoes_espaco_id_index';
const AUTORIA_REGISTRO_INICIAL = 'sistema (registro inicial)';

export const config = { transaction: false };

/** Colação de `espacos.uuid`, que as colunas de texto da tabela repetem. */
async function colacaoDoUuidDeEspacos(knex: Knex): Promise<string> {
  const [linhas] = (await knex.raw(
    `SELECT COLLATION_NAME AS colacao FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'uuid'`,
    [ESPACOS],
  )) as [Array<{ colacao: unknown }>, unknown];
  const colacao = linhas[0]?.colacao;

  if (typeof colacao !== 'string' || !/^[A-Za-z0-9_]+$/.test(colacao)) {
    throw new Error(
      `ciencia-da-taxa-na-reserva: colação de espacos.uuid não encontrada (${String(colacao)}).`,
    );
  }

  return colacao;
}

export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable(TABELA))) {
    const colacao = await colacaoDoUuidDeEspacos(knex);

    await knex.schema.createTable(TABELA, (table) => {
      table.collate(colacao);

      table.bigIncrements('id');
      table.string('uuid', 36).notNullable().unique();
      table.string('uuid_condominio', 36).notNullable();
      table.string('uuid_espaco', 36).notNullable();

      table.decimal('taxa_valor', 10, 2).nullable();
      table.smallint('prazo_cancelamento_sem_taxa_dias').unsigned().nullable();
      table.text('termos_uso', 'mediumtext').nullable();

      table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
      table.string('created_by', 255).notNullable();

      table.index(['uuid_espaco', 'id'], INDICE_ESPACO_ID);

      table
        .foreign('uuid_condominio')
        .references('condominios.uuid')
        .onUpdate('RESTRICT')
        .onDelete('RESTRICT');
      table
        .foreign('uuid_espaco')
        .references(`${ESPACOS}.uuid`)
        .onUpdate('RESTRICT')
        .onDelete('RESTRICT');
    });
  }

  // Registro inicial, só dos espaços que ainda não têm registro: a retomada
  // não duplica.
  await knex.raw(
    `INSERT INTO ?? (uuid, uuid_condominio, uuid_espaco, taxa_valor,
                     prazo_cancelamento_sem_taxa_dias, termos_uso, created_by)
     SELECT UUID(), e.uuid_condominio, e.uuid, e.taxa_valor,
            e.prazo_cancelamento_sem_taxa_dias, e.termos_uso, ?
       FROM ?? AS e
      WHERE NOT EXISTS (SELECT 1 FROM ?? AS h WHERE h.uuid_espaco = e.uuid)
      ORDER BY e.uuid_condominio, e.nome, e.uuid`,
    [TABELA, AUTORIA_REGISTRO_INICIAL, ESPACOS, TABELA],
  );
}

/**
 * ATENÇÃO: o rollback descarta todo o histórico das informações dos espaços.
 * Rode-o só com a API de volta à 1.5.0, que não usa a tabela, e depois do
 * rollback de `alter_reservas_add_ciencia_taxa`, cuja FK aponta para cá (o
 * `migrate:rollback` do lote do deploy desfaz as duas, nessa ordem).
 */
export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(TABELA);
}
