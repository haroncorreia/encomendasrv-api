import type { Knex } from 'knex';

/**
 * Senha provisória do morador criado pela administração (change
 * `admins-e-moradores-por-condominio`, card #259):
 * - `deve_trocar_senha`: boolean NOT NULL com padrão `false`. Verdadeiro
 *   enquanto a senha for a provisória gerada pela API;
 * - `senha_provisoria_expira_em`: DATETIME nulo, o fim da validade de 7 dias
 *   da senha provisória. Nulo para quem não tem senha provisória.
 * A senha provisória em si nunca é guardada: só o hash, na coluna `senha` de
 * sempre.
 *
 * Migration aditiva: nenhuma coluna existente é alterada, e todo usuário que
 * já existe fica com o padrão (sem senha provisória). Roda com a 1.4.7 no ar:
 * ela ignora as colunas, e o INSERT dela, que não as envia, recebe o padrão. O
 * DDL do MariaDB não é transacional, por isso a migration roda sem a transação
 * do knex (`config`), e cada passo confere o que já existe: uma execução
 * interrompida é retomada pelo `migrate:latest`.
 */
const TABELA = 'usuarios';
const DEVE_TROCAR_SENHA = 'deve_trocar_senha';
const EXPIRA_EM = 'senha_provisoria_expira_em';

export const config = { transaction: false };

export async function up(knex: Knex): Promise<void> {
  const temDeveTrocar = await knex.schema.hasColumn(TABELA, DEVE_TROCAR_SENHA);
  const temExpiraEm = await knex.schema.hasColumn(TABELA, EXPIRA_EM);

  if (temDeveTrocar && temExpiraEm) {
    return;
  }

  await knex.schema.alterTable(TABELA, (table) => {
    if (!temDeveTrocar) {
      table
        .boolean(DEVE_TROCAR_SENHA)
        .notNullable()
        .defaultTo(false)
        .after('senha');
    }
    if (!temExpiraEm) {
      table.dateTime(EXPIRA_EM).nullable().after(DEVE_TROCAR_SENHA);
    }
  });
}

/**
 * ATENÇÃO: o rollback descarta quais moradores ainda estão com a senha
 * provisória e até quando ela vale. Depois dele, essas senhas continuam
 * valendo sem prazo, como qualquer senha, até o morador trocá-las.
 */
export async function down(knex: Knex): Promise<void> {
  const existentes: string[] = [];

  for (const coluna of [EXPIRA_EM, DEVE_TROCAR_SENHA]) {
    if (await knex.schema.hasColumn(TABELA, coluna)) {
      existentes.push(coluna);
    }
  }

  if (existentes.length > 0) {
    await knex.schema.alterTable(TABELA, (table) => {
      table.dropColumns(...existentes);
    });
  }
}
