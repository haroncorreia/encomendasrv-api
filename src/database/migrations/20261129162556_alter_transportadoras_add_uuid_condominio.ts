import type { Knex } from 'knex';

/**
 * Transportadoras por condomínio (change `transportadoras-por-condominio`, card
 * #220; spec `isolamento-multitenant-transportadoras`):
 * - coluna `transportadoras.uuid_condominio`, com o tipo e a colação de
 *   `condominios.uuid`. Nasce nula, recebe o condomínio e passa a NOT NULL;
 * - todas as transportadoras que já existem, inclusive as excluídas, vão para o
 *   único condomínio não excluído (em produção, o Recanto Verde);
 * - o nome passa a ser único por condomínio: o índice único global
 *   `transportadoras_nome_unique` dá lugar ao composto `(uuid_condominio,
 *   nome)`, criado antes de o global sair, para a unicidade nunca ficar
 *   descoberta. O composto também atende a FK;
 * - FK para `condominios.uuid`, com `ON DELETE RESTRICT`: a exclusão de
 *   condomínio é lógica, e `CASCADE` apagaria o catálogo junto.
 *
 * Guarda: com mais de um condomínio não excluído, a atribuição é ambígua, e a
 * migration recusa rodar antes de alterar qualquer coisa. Sem nenhum, também
 * recusa, se houver transportadora a atribuir. A guarda só vale enquanto há o
 * que atribuir (a coluna ainda não existe ou há linhas sem condomínio, nulas ou
 * vazias): numa retomada com tudo atribuído, ela não bloqueia. A vazia aparece
 * se a API 1.4.3 gravar entre o NOT NULL e a FK num servidor sem modo estrito:
 * o MariaDB grava `''` no lugar do condomínio que ela não envia, e a FK falha.
 *
 * O DDL do MariaDB não é transacional, por isso a migration roda sem a
 * transação do knex (`config`), e cada passo confere o que já existe: uma
 * execução interrompida é retomada pelo `migrate:latest`.
 *
 * Ordem do deploy: a API 1.4.3 grava transportadora sem condomínio, e o
 * `POST /transportadoras` dela falha (500) depois do NOT NULL. O build da API
 * nova vem antes da migration, e o restart logo depois dela.
 */
const TABELA = 'transportadoras';
const COLUNA = 'uuid_condominio';
const CONDOMINIOS = 'condominios';

/** Nomes conferidos com `SHOW INDEX FROM transportadoras` no banco de teste. */
const INDICE_GLOBAL = 'transportadoras_nome_unique';
const INDICE_COMPOSTO = 'transportadoras_uuid_condominio_nome_unique';
const FK = 'transportadoras_uuid_condominio_foreign';

export const config = { transaction: false };

async function indiceExiste(knex: Knex, indice: string): Promise<boolean> {
  const [linhas] = (await knex.raw('SHOW INDEX FROM ?? WHERE Key_name = ?', [
    TABELA,
    indice,
  ])) as [unknown[], unknown];

  return linhas.length > 0;
}

async function fkExiste(knex: Knex): Promise<boolean> {
  const [linhas] = (await knex.raw(
    `SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ?
        AND CONSTRAINT_NAME = ? AND CONSTRAINT_TYPE = 'FOREIGN KEY'`,
    [TABELA, FK],
  )) as [unknown[], unknown];

  return linhas.length > 0;
}

/** A coluna aceita nulo? (`false` também se ela não existir.) */
async function colunaNula(knex: Knex): Promise<boolean> {
  const [linhas] = (await knex.raw(
    `SELECT IS_NULLABLE AS nula FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [TABELA, COLUNA],
  )) as [Array<{ nula: string }>, unknown];

  return linhas[0]?.nula === 'YES';
}

/**
 * Colação de `condominios.uuid`, que a coluna nova precisa repetir: a FK de
 * coluna de texto exige a mesma colação dos dois lados.
 */
async function colacaoDoUuidDeCondominios(knex: Knex): Promise<string> {
  const [linhas] = (await knex.raw(
    `SELECT COLLATION_NAME AS colacao FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'uuid'`,
    [CONDOMINIOS],
  )) as [Array<{ colacao: unknown }>, unknown];
  const colacao = linhas[0]?.colacao;

  if (typeof colacao !== 'string' || !/^[A-Za-z0-9_]+$/.test(colacao)) {
    throw new Error(
      `transportadoras-por-condominio: colação de condominios.uuid não encontrada (${String(colacao)}).`,
    );
  }

  return colacao;
}

async function contar(consulta: Knex.QueryBuilder): Promise<number> {
  const [linha] = await consulta.count({ total: '*' });

  return Number(linha?.total ?? 0);
}

/** Restringe às linhas ainda sem condomínio: nulas ou vazias (`''`). */
function semCondominio(consulta: Knex.QueryBuilder): Knex.QueryBuilder {
  return consulta.where((linhas) => {
    linhas.whereNull(COLUNA).orWhere(COLUNA, '');
  });
}

export async function up(knex: Knex): Promise<void> {
  const colunaExiste = await knex.schema.hasColumn(TABELA, COLUNA);
  // O que falta atribuir: tudo, se a coluna ainda não existe; senão, as
  // linhas ainda sem condomínio (retomada).
  const pendentes = await contar(
    colunaExiste ? semCondominio(knex(TABELA)) : knex(TABELA),
  );
  const condominios: string[] = await knex(CONDOMINIOS)
    .whereNull('deleted_at')
    .pluck('uuid');

  // 1. Guarda, antes de qualquer alteração.
  if (!colunaExiste || pendentes > 0) {
    if (condominios.length > 1 || (condominios.length === 0 && pendentes > 0)) {
      throw new Error(
        `transportadoras-por-condominio: há ${condominios.length} condomínios; a atribuição do catálogo exige um só.`,
      );
    }
  }

  const colacao = await colacaoDoUuidDeCondominios(knex);

  // 2. Coluna nula, logo depois do uuid.
  if (!colunaExiste) {
    await knex.schema.alterTable(TABELA, (table) => {
      table.string(COLUNA, 36).collate(colacao).nullable().after('uuid');
    });
  }

  // 3. Atribuição, inclusive das excluídas e das vazias. Com algo pendente, a
  //    guarda garantiu um só condomínio não excluído.
  if (pendentes > 0) {
    await semCondominio(knex(TABELA)).update({ [COLUNA]: condominios[0] });
  }

  // 4. NOT NULL.
  if (await colunaNula(knex)) {
    await knex.schema.alterTable(TABELA, (table) => {
      table.string(COLUNA, 36).collate(colacao).notNullable().alter();
    });
  }

  // 5. Índice composto antes de o global sair.
  if (!(await indiceExiste(knex, INDICE_COMPOSTO))) {
    await knex.schema.alterTable(TABELA, (table) => {
      table.unique([COLUNA, 'nome'], { indexName: INDICE_COMPOSTO });
    });
  }

  // 6. Sai o índice global.
  if (await indiceExiste(knex, INDICE_GLOBAL)) {
    await knex.schema.alterTable(TABELA, (table) => {
      table.dropUnique(['nome'], INDICE_GLOBAL);
    });
  }

  // 7. FK, servida pelo índice composto (começa por `uuid_condominio`).
  if (!(await fkExiste(knex))) {
    await knex.schema.alterTable(TABELA, (table) => {
      table
        .foreign(COLUNA, FK)
        .references(`${CONDOMINIOS}.uuid`)
        .onUpdate('CASCADE')
        .onDelete('RESTRICT');
    });
  }
}

/**
 * ATENÇÃO: o rollback recria o índice único global de `transportadoras.nome` e
 * descarta de qual condomínio é cada transportadora. Com o catálogo em mais de
 * um condomínio, isso perderia a informação ou falharia com nomes repetidos.
 * Nesse caso o `down` recusa rodar ANTES de qualquer alteração. Voltar só o
 * código para a 1.4.3, sem desfazer a migration, mantém leituras e edições,
 * mas a criação de transportadora falha (NOT NULL).
 */
export async function down(knex: Knex): Promise<void> {
  const colunaExiste = await knex.schema.hasColumn(TABELA, COLUNA);

  if (colunaExiste) {
    const [linha] = await knex(TABELA)
      .whereNotNull(COLUNA)
      .countDistinct({ total: COLUNA });
    const total = Number(linha?.total ?? 0);

    if (total > 1) {
      throw new Error(
        `Rollback recusado: as transportadoras estão em ${total} condomínios, e o índice único global de nome não pode voltar sem perder de qual condomínio é cada uma. Deixe o catálogo num condomínio só e rode de novo.`,
      );
    }
  }

  // A FK usa o índice composto: sai antes dele.
  if (await fkExiste(knex)) {
    await knex.schema.alterTable(TABELA, (table) => {
      table.dropForeign([COLUNA], FK);
    });
  }

  if (!(await indiceExiste(knex, INDICE_GLOBAL))) {
    await knex.schema.alterTable(TABELA, (table) => {
      table.unique(['nome'], { indexName: INDICE_GLOBAL });
    });
  }

  if (await indiceExiste(knex, INDICE_COMPOSTO)) {
    await knex.schema.alterTable(TABELA, (table) => {
      table.dropUnique([COLUNA, 'nome'], INDICE_COMPOSTO);
    });
  }

  if (colunaExiste) {
    await knex.schema.alterTable(TABELA, (table) => {
      table.dropColumn(COLUNA);
    });
  }
}
