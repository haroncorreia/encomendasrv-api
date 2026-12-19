import type { Knex } from 'knex';

/**
 * Ciência da taxa na reserva (change `ciencia-da-taxa-na-reserva`, card
 * #308, design D4 e D5, spec `reservas-de-espacos`, "Ciência da taxa na
 * reserva"), logo depois de `registrada_por`:
 * - `reservas.ciencia_em`, TIMESTAMP NULL: o instante em que o morador
 *   declarou ciência da taxa de uso;
 * - `reservas.uuid_historico_espaco`, VARCHAR(36) NULL, com FK para
 *   `espaco_historico_informacoes.uuid` (RESTRICT no ON UPDATE e no ON
 *   DELETE): o registro do histórico do espaço que estava valendo, com a
 *   taxa, o prazo e os termos que o morador viu. A reserva não copia esses
 *   valores.
 * As duas ficam nulas na reserva sem ciência: a do espaço sem taxa, a feita
 * pela administração e a do app 1.5.0, que não envia o campo.
 *
 * A coluna da referência usa a colação de `espaco_historico_informacoes.uuid`:
 * a FK de coluna de texto exige a mesma colação dos dois lados.
 *
 * Migration aditiva: toda reserva que já existe fica com as duas nulas, sem
 * mudança de comportamento. Roda com a 1.5.0 no ar: ela não lê nem grava as
 * colunas, e o INSERT dela, que não as envia, grava nulo. O DDL do MariaDB
 * não é transacional, por isso a migration roda sem a transação do knex
 * (`config`) e confere o que já existe: uma execução interrompida é retomada
 * pelo `migrate:latest`.
 */
const TABELA = 'reservas';
const HISTORICO = 'espaco_historico_informacoes';
const COLUNA_CIENCIA = 'ciencia_em';
const COLUNA_HISTORICO = 'uuid_historico_espaco';
const FK = 'reservas_uuid_historico_espaco_foreign';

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

/** Colação de `espaco_historico_informacoes.uuid`, que a coluna repete. */
async function colacaoDoUuidDoHistorico(knex: Knex): Promise<string> {
  const [linhas] = (await knex.raw(
    `SELECT COLLATION_NAME AS colacao FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'uuid'`,
    [HISTORICO],
  )) as [Array<{ colacao: unknown }>, unknown];
  const colacao = linhas[0]?.colacao;

  if (typeof colacao !== 'string' || !/^[A-Za-z0-9_]+$/.test(colacao)) {
    throw new Error(
      `ciencia-da-taxa-na-reserva: colação de ${HISTORICO}.uuid não encontrada (${String(colacao)}).`,
    );
  }

  return colacao;
}

export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasColumn(TABELA, COLUNA_CIENCIA))) {
    await knex.schema.alterTable(TABELA, (table) => {
      table.timestamp(COLUNA_CIENCIA).nullable().after('registrada_por');
    });
  }

  if (!(await knex.schema.hasColumn(TABELA, COLUNA_HISTORICO))) {
    const colacao = await colacaoDoUuidDoHistorico(knex);
    await knex.schema.alterTable(TABELA, (table) => {
      table
        .string(COLUNA_HISTORICO, 36)
        .collate(colacao)
        .nullable()
        .after(COLUNA_CIENCIA);
    });
  }

  if (!(await fkExiste(knex))) {
    await knex.schema.alterTable(TABELA, (table) => {
      table
        .foreign(COLUNA_HISTORICO, FK)
        .references(`${HISTORICO}.uuid`)
        .onUpdate('RESTRICT')
        .onDelete('RESTRICT');
    });
  }
}

/**
 * ATENÇÃO: o rollback descarta a ciência de todas as reservas; elas
 * continuam válidas, só sem o registro da ciência. Rode-o só com a API de
 * volta à 1.5.0, que não usa as colunas, e antes do rollback de
 * `create_espaco_historico_informacoes` (o `migrate:rollback` do lote do
 * deploy desfaz as duas, nessa ordem).
 */
export async function down(knex: Knex): Promise<void> {
  if (await fkExiste(knex)) {
    await knex.schema.alterTable(TABELA, (table) => {
      table.dropForeign([COLUNA_HISTORICO], FK);
    });
  }

  if (await knex.schema.hasColumn(TABELA, COLUNA_HISTORICO)) {
    await knex.schema.alterTable(TABELA, (table) => {
      table.dropColumn(COLUNA_HISTORICO);
    });
  }

  if (await knex.schema.hasColumn(TABELA, COLUNA_CIENCIA)) {
    await knex.schema.alterTable(TABELA, (table) => {
      table.dropColumn(COLUNA_CIENCIA);
    });
  }
}
