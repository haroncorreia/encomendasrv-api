import type { Knex } from 'knex';

/**
 * Bloqueio semanal e por faixa de horário (change
 * `bloqueios-recorrentes-por-horario`, card #279, design D1, spec
 * `espacos-reservaveis`), em `espaco_bloqueios`, logo depois de
 * `recorrente_anual`:
 * - `dias_semana`, TINYINT UNSIGNED NULL: máscara de bits dos dias em que o
 *   bloqueio vale, com o bit `d` para o dia `d` (0 = domingo … 6 = sábado;
 *   seg + qua + sex = 42). Nula: todos os dias da vigência;
 * - `hora_inicio` e `hora_fim`, TIME NULL: a faixa bloqueada, na hora local
 *   do condomínio, com o fim exclusivo. Nulas: o dia inteiro.
 *
 * Migration aditiva: nenhuma coluna existente é alterada, e todo bloqueio que
 * já existe fica com as três colunas nulas, sem mudança de comportamento.
 * Roda com a 1.5.0 no ar: ela não lê as colunas, e o INSERT dela, que não as
 * envia, grava nulo. O DDL do MariaDB não é transacional, por isso a
 * migration roda sem a transação do knex (`config`) e cria (ou remove) cada
 * coluna só se ela ainda não existir (ou ainda existir): uma execução
 * interrompida é retomada pelo `migrate:latest`.
 */
const TABELA = 'espaco_bloqueios';

export const config = { transaction: false };

export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasColumn(TABELA, 'dias_semana'))) {
    await knex.schema.alterTable(TABELA, (table) => {
      table
        .tinyint('dias_semana')
        .unsigned()
        .nullable()
        .after('recorrente_anual');
    });
  }

  if (!(await knex.schema.hasColumn(TABELA, 'hora_inicio'))) {
    await knex.schema.alterTable(TABELA, (table) => {
      table.time('hora_inicio').nullable().after('dias_semana');
    });
  }

  if (!(await knex.schema.hasColumn(TABELA, 'hora_fim'))) {
    await knex.schema.alterTable(TABELA, (table) => {
      table.time('hora_fim').nullable().after('hora_inicio');
    });
  }
}

/**
 * ATENÇÃO: o rollback descarta os dias da semana e a faixa de cada bloqueio:
 * os semanais e os por faixa passam a valer em todos os dias da vigência, o
 * dia inteiro (o semanal sem término, até 31/12/9999). Antes de rodá-lo,
 * remova esses bloqueios e volte a API à 1.5.0, que não usa as colunas.
 */
export async function down(knex: Knex): Promise<void> {
  for (const coluna of ['hora_fim', 'hora_inicio', 'dias_semana']) {
    if (await knex.schema.hasColumn(TABELA, coluna)) {
      await knex.schema.alterTable(TABELA, (table) => {
        table.dropColumn(coluna);
      });
    }
  }
}
