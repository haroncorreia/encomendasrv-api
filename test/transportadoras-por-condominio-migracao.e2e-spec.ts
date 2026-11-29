import { randomUUID } from 'crypto';
import { readdirSync } from 'fs';
import { join } from 'path';
import knexFactory, { Knex } from 'knex';
import { assertBancoDeTeste } from '../src/common/database/assert-banco-de-teste.util';

const DIRETORIO_MIGRATIONS = './src/database/migrations';
const SUFIXO_MIGRACAO = '_alter_transportadoras_add_uuid_condominio.ts';

const TABELA = 'transportadoras';
const COLUNA = 'uuid_condominio';
const INDICE_GLOBAL = 'transportadoras_nome_unique';
const INDICE_COMPOSTO = 'transportadoras_uuid_condominio_nome_unique';
const FK = 'transportadoras_uuid_condominio_foreign';

/** Admin do seed: o condomínio dele é o Recanto Verde. */
const SEED_ADMIN_EMAIL = 'admin@cfrecantoverde.com.br';

interface Indice {
  unico: boolean;
  colunas: string[];
}

/** Índices de `transportadoras` na 1.4.3, como o `down` precisa deixá-los. */
const INDICES_143: Record<string, Indice> = {
  PRIMARY: { unico: true, colunas: ['uuid'] },
  [INDICE_GLOBAL]: { unico: true, colunas: ['nome'] },
};

/** Índices de `transportadoras` com a migration aplicada. */
const INDICES_COM_MIGRACAO: Record<string, Indice> = {
  PRIMARY: { unico: true, colunas: ['uuid'] },
  [INDICE_COMPOSTO]: { unico: true, colunas: ['uuid_condominio', 'nome'] },
};

/** Colunas que a 1.4.3 já gravava: a migration não pode alterá-las. */
const COLUNAS_143 = [
  'uuid',
  'nome',
  'created_at',
  'created_by',
  'updated_at',
  'updated_by',
  'deleted_at',
  'deleted_by',
] as const;

type Linha = Record<string, unknown>;

/** Arquivo da migration desta change, ou `undefined` antes de ela existir. */
function nomeDaMigracao(): string | undefined {
  return readdirSync(join(process.cwd(), DIRETORIO_MIGRATIONS)).find(
    (arquivo) => arquivo.endsWith(SUFIXO_MIGRACAO),
  );
}

function migracaoObrigatoria(): string {
  const nome = nomeDaMigracao();
  if (!nome) {
    throw new Error(`Migration *${SUFIXO_MIGRACAO} não encontrada.`);
  }
  return nome;
}

async function migracaoRegistrada(knex: Knex, nome: string): Promise<boolean> {
  return (
    (await knex('knex_migrations').where({ name: nome }).first()) !== undefined
  );
}

/** `SHOW CREATE TABLE` da tabela que a migration altera. */
async function esquema(knex: Knex): Promise<string> {
  const [linhas] = (await knex.raw('SHOW CREATE TABLE ??', [TABELA])) as [
    Array<Record<string, string>>,
    unknown,
  ];
  return linhas[0]['Create Table'];
}

/** Índices de `transportadoras`, com as colunas na ordem do índice. */
async function indices(knex: Knex): Promise<Record<string, Indice>> {
  const [linhas] = (await knex.raw('SHOW INDEX FROM ??', [TABELA])) as [
    Array<{
      Key_name: string;
      Non_unique: number;
      Seq_in_index: number;
      Column_name: string;
    }>,
    unknown,
  ];

  const resultado: Record<string, Indice> = {};
  for (const linha of [...linhas].sort(
    (x, y) => x.Seq_in_index - y.Seq_in_index,
  )) {
    resultado[linha.Key_name] ??= {
      unico: Number(linha.Non_unique) === 0,
      colunas: [],
    };
    resultado[linha.Key_name].colunas.push(linha.Column_name);
  }
  return resultado;
}

/** FK de `transportadoras.uuid_condominio`, ou `undefined` se não existir. */
async function fkDoCondominio(knex: Knex): Promise<Linha | undefined> {
  const [linhas] = (await knex.raw(
    `SELECT rc.CONSTRAINT_NAME AS nome, rc.REFERENCED_TABLE_NAME AS tabela,
            k.COLUMN_NAME AS coluna, k.REFERENCED_COLUMN_NAME AS referenciada,
            rc.UPDATE_RULE AS ao_alterar, rc.DELETE_RULE AS ao_excluir
       FROM information_schema.REFERENTIAL_CONSTRAINTS rc
       JOIN information_schema.KEY_COLUMN_USAGE k
         ON k.CONSTRAINT_SCHEMA = rc.CONSTRAINT_SCHEMA
        AND k.CONSTRAINT_NAME = rc.CONSTRAINT_NAME
        AND k.TABLE_NAME = rc.TABLE_NAME
      WHERE rc.CONSTRAINT_SCHEMA = DATABASE() AND rc.TABLE_NAME = ?`,
    [TABELA],
  )) as [Linha[], unknown];
  return linhas[0];
}

/** Tipo, nulidade e colação de uma coluna. */
async function coluna(
  knex: Knex,
  tabela: string,
  nome: string,
): Promise<Linha | undefined> {
  const [linhas] = (await knex.raw(
    `SELECT COLUMN_TYPE AS tipo, IS_NULLABLE AS nula, COLLATION_NAME AS colacao
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [tabela, nome],
  )) as [Linha[], unknown];
  return linhas[0];
}

/** Erro da promessa rejeitada, ou `null` se ela resolveu. */
async function erroDe(promessa: Promise<unknown>): Promise<string | null> {
  return promessa.then(
    () => null,
    (e: Error) => e.message,
  );
}

/**
 * Migration da change `transportadoras-por-condominio` (card #220): a coluna
 * `transportadoras.uuid_condominio`, a atribuição do catálogo ao único
 * condomínio, a troca do índice único global de `nome` pelo composto
 * `(uuid_condominio, nome)` e a FK. Roda a migration de verdade: o
 * `globalSetup` já a aplicou, então este arquivo a desfaz pelo migrator, grava
 * transportadoras como a 1.4.3 as gravava (sem a coluna) e a aplica de novo.
 * Os cenários têm o nome da spec `isolamento-multitenant-transportadoras`.
 */
describe('Migration: transportadoras por condomínio (e2e)', () => {
  /** Conexão com a configuração de migrations, como no globalSetup. */
  let knex: Knex;
  let uuidRecantoVerde: string;
  /** Esquema com a migration aplicada, como o globalSetup o deixou. */
  let esquemaComMigracao: string;
  /** Esquema da 1.4.3, depois do primeiro `down`. */
  let esquema143: string;
  /** Linhas antes da migration, só com as colunas da 1.4.3. */
  let linhasAntes: Linha[];

  const sufixo = String(Date.now()).slice(-7);
  /** Segundo condomínio, gravado direto no banco. */
  const condominioB = randomUUID();
  /** Transportadoras gravadas por este arquivo, removidas no `afterAll`. */
  const criadas: string[] = [];
  const ativa = randomUUID();
  const excluida = randomUUID();

  /** Todas as transportadoras, ordenadas, com as colunas da 1.4.3. */
  const linhas143 = (): Promise<Linha[]> =>
    knex(TABELA)
      .orderBy('uuid')
      .select(...COLUNAS_143);

  const condominiosDasLinhas = async (): Promise<Record<string, unknown>> => {
    const linhas = await knex(TABELA)
      .orderBy('uuid')
      .select<{ uuid: string; uuid_condominio: unknown }[]>('uuid', COLUNA);
    return Object.fromEntries(linhas.map((l) => [l.uuid, l.uuid_condominio]));
  };

  async function inserirTransportadora(
    uuidCondominio: string,
    nome: string,
  ): Promise<string> {
    const uuid = randomUUID();
    await knex(TABELA).insert({
      uuid,
      uuid_condominio: uuidCondominio,
      nome,
      created_by: 'e2e-migracao',
      updated_by: 'e2e-migracao',
    });
    criadas.push(uuid);
    return uuid;
  }

  /**
   * Transportadora gravada como a API 1.4.3 grava, sem `uuid_condominio` no
   * INSERT, numa sessão sem modo estrito: com a coluna já NOT NULL, o MariaDB
   * grava `''` em vez de recusar. O modo da sessão volta ao global antes de a
   * conexão voltar ao pool.
   */
  async function inserirComoA143SemModoEstrito(nome: string): Promise<string> {
    const uuid = randomUUID();
    await knex.transaction(async (trx) => {
      await trx.raw("SET SESSION sql_mode = ''");
      try {
        await trx(TABELA).insert({
          uuid,
          nome,
          created_by: 'e2e-migracao',
          updated_by: 'e2e-migracao',
        });
      } finally {
        await trx.raw('SET SESSION sql_mode = @@GLOBAL.sql_mode');
      }
    });
    criadas.push(uuid);
    return uuid;
  }

  /** Marca um condomínio como excluído (`true`) ou não excluído (`false`). */
  const marcarExcluido = (uuid: string, excluido: boolean) =>
    knex('condominios')
      .where({ uuid })
      .update({
        deleted_at: excluido ? new Date() : null,
        deleted_by: excluido ? 'e2e-migracao' : null,
      });

  /** Desfaz a migration (o `down` tem de passar) e confere o registro. */
  async function desfazer(): Promise<void> {
    const nome = migracaoObrigatoria();
    await knex.migrate.down({ name: nome });
    expect(await migracaoRegistrada(knex, nome)).toBe(false);
  }

  beforeAll(async () => {
    assertBancoDeTeste(process.env, 'e2e da migration de transportadoras');

    knex = knexFactory({
      client: 'mysql2',
      connection: {
        host: process.env.DB_HOST || 'localhost',
        port: Number(process.env.DB_PORT) || 3306,
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASSWORD || '',
        database: process.env.DB_NAME || '',
      },
      migrations: { directory: DIRETORIO_MIGRATIONS, extension: 'ts' },
    });

    const adminDoSeed = await knex('usuarios')
      .where({ email: SEED_ADMIN_EMAIL })
      .first<{ uuid_condominio: string | null } | undefined>('uuid_condominio');
    if (!adminDoSeed?.uuid_condominio) {
      throw new Error(
        `Condomínio do admin do seed (${SEED_ADMIN_EMAIL}) não encontrado.`,
      );
    }
    uuidRecantoVerde = adminDoSeed.uuid_condominio;

    esquemaComMigracao = await esquema(knex);

    // Volta ao schema da 1.4.3, como em produção antes do deploy. Antes de a
    // migration existir, não há o que desfazer.
    const nome = nomeDaMigracao();
    if (nome && (await migracaoRegistrada(knex, nome))) {
      await knex.migrate.down({ name: nome });
    }
    esquema143 = await esquema(knex);

    // Catálogo que já existia no deploy, gravado sem a coluna nova: uma ativa
    // e uma excluída, com datas fixas para conferir que não mudam.
    await knex(TABELA).insert([
      {
        uuid: ativa,
        nome: `Migracao Ativa ${sufixo}`,
        created_at: new Date('2026-01-10T10:00:00Z'),
        created_by: 'e2e-migracao',
        updated_at: new Date('2026-01-11T11:00:00Z'),
        updated_by: 'e2e-migracao',
      },
      {
        uuid: excluida,
        nome: `Migracao Excluida ${sufixo}`,
        created_at: new Date('2026-01-12T10:00:00Z'),
        created_by: 'e2e-migracao',
        updated_at: new Date('2026-02-01T12:00:00Z'),
        updated_by: 'e2e-migracao',
        deleted_at: new Date('2026-02-01T12:00:00Z'),
        deleted_by: 'e2e-migracao',
      },
    ]);
    criadas.push(ativa, excluida);
    linhasAntes = await linhas143();

    await knex('condominios').insert({
      uuid: condominioB,
      nome: 'Condomínio B (e2e migração transportadoras)',
      created_by: 'e2e-migracao',
      updated_by: 'e2e-migracao',
      // Excluído no começo: o `latest` abaixo roda com um condomínio só.
      deleted_at: new Date(),
      deleted_by: 'e2e-migracao',
    });

    await knex.migrate.latest();
  });

  afterAll(async () => {
    try {
      // Estado em que a migration termina, mesmo se algo falhou entre um
      // `down` e um `latest`: o Recanto Verde como único não excluído e sem
      // transportadora no B.
      await marcarExcluido(uuidRecantoVerde, false);
      await marcarExcluido(condominioB, true);
      if (await knex.schema.hasColumn(TABELA, COLUNA)) {
        await knex(TABELA)
          .where({ [COLUNA]: condominioB })
          .del();
        // As gravadas vazias por este arquivo, se ainda estiverem assim: sem
        // elas, a FK que faltar é criada.
        await knex(TABELA).whereIn('uuid', criadas).where(COLUNA, '').del();
      }
      await knex.migrate.latest();
    } finally {
      await knex(TABELA).whereIn('uuid', criadas).del();
      await knex('condominios').where({ uuid: condominioB }).del();
      await knex.destroy();
    }
  });

  it('Catálogo existente fica no Recanto Verde: ativas e excluídas passam ao único condomínio não excluído, com os mesmos uuid, nome e datas', async () => {
    const condominios = await condominiosDasLinhas();

    expect({
      linhas: await linhas143(),
      condominios: Object.values(condominios),
      excluidaAtribuida: condominios[excluida],
    }).toEqual({
      linhas: linhasAntes,
      condominios: linhasAntes.map(() => uuidRecantoVerde),
      excluidaAtribuida: uuidRecantoVerde,
    });
  });

  it('a coluna é NOT NULL, com o tipo e a colação de condominios.uuid, o índice composto no lugar do global e a FK RESTRICT para condominios.uuid', async () => {
    const uuidDeCondominios = await coluna(knex, 'condominios', 'uuid');

    expect({
      coluna: await coluna(knex, TABELA, COLUNA),
      indices: await indices(knex),
      fk: await fkDoCondominio(knex),
    }).toEqual({
      coluna: {
        tipo: uuidDeCondominios?.tipo,
        nula: 'NO',
        colacao: uuidDeCondominios?.colacao,
      },
      indices: INDICES_COM_MIGRACAO,
      fk: {
        nome: FK,
        tabela: 'condominios',
        coluna: COLUNA,
        referenciada: 'uuid',
        ao_alterar: 'CASCADE',
        ao_excluir: 'RESTRICT',
      },
    });
  });

  it('Dois condomínios com a mesma transportadora: a "Correios" gravada direto no banco em outro condomínio é aceita, e as duas coexistem', async () => {
    await marcarExcluido(condominioB, false);
    await inserirTransportadora(condominioB, 'Correios');

    const condominiosDaCorreios = await knex(TABELA)
      .where({ nome: 'Correios' })
      .orderBy(COLUNA)
      .pluck(COLUNA);

    expect(condominiosDaCorreios).toEqual(
      [condominioB, uuidRecantoVerde].sort(),
    );
  });

  it('Nome repetido no mesmo condomínio: o índice composto recusa a segunda "Correios" do Recanto Verde e também o nome de uma excluída', async () => {
    const recusa = (nome: string) =>
      inserirTransportadora(uuidRecantoVerde, nome).then(
        () => null,
        (e: { code?: string; sqlMessage?: string }) => ({
          codigo: e.code,
          indice: e.sqlMessage?.includes(INDICE_COMPOSTO),
        }),
      );

    expect({
      ativa: await recusa('Correios'),
      excluida: await recusa(`Migracao Excluida ${sufixo}`),
    }).toEqual({
      ativa: { codigo: 'ER_DUP_ENTRY', indice: true },
      excluida: { codigo: 'ER_DUP_ENTRY', indice: true },
    });
  });

  it('o down recusa rodar com transportadoras em dois condomínios, sem alterar nada', async () => {
    const nome = migracaoObrigatoria();
    const condominiosAntes = await condominiosDasLinhas();

    const erro = await erroDe(knex.migrate.down({ name: nome }));

    expect({
      recusou: erro?.startsWith('Rollback recusado') ?? erro,
      registrada: await migracaoRegistrada(knex, nome),
      condominios: await condominiosDasLinhas(),
    }).toEqual({
      recusou: true,
      registrada: true,
      condominios: condominiosAntes,
    });
    expect(await esquema(knex)).toEqual(esquemaComMigracao);
  });

  it('Mais de um condomínio recusa a atribuição: com dois condomínios não excluídos e transportadoras sem condomínio, o up falha antes de alterar o schema ou os dados, informando o motivo', async () => {
    const nome = migracaoObrigatoria();
    // O catálogo volta a um condomínio só, e o `down` passa; o B continua
    // não excluído.
    await knex(TABELA)
      .where({ [COLUNA]: condominioB })
      .del();
    await desfazer();
    const linhas = await linhas143();

    const erro = await erroDe(knex.migrate.latest());

    expect({
      erro,
      registrada: await migracaoRegistrada(knex, nome),
      coluna: await knex.schema.hasColumn(TABELA, COLUNA),
      linhas: await linhas143(),
    }).toEqual({
      erro: expect.stringContaining(
        'transportadoras-por-condominio: há 2 condomínios; a atribuição do catálogo exige um só.',
      ) as unknown,
      registrada: false,
      coluna: false,
      linhas,
    });
    expect(await esquema(knex)).toEqual(esquema143);

    // Com o B excluído, sobra um só, e a migration termina.
    await marcarExcluido(condominioB, true);
    await knex.migrate.latest();
    expect(await esquema(knex)).toEqual(esquemaComMigracao);
  });

  it('nenhum condomínio não excluído e transportadoras sem condomínio: o up também recusa, sem alterar nada', async () => {
    const nome = migracaoObrigatoria();
    await desfazer();
    await marcarExcluido(uuidRecantoVerde, true);

    try {
      const erro = await erroDe(knex.migrate.latest());

      expect({
        erro,
        registrada: await migracaoRegistrada(knex, nome),
        coluna: await knex.schema.hasColumn(TABELA, COLUNA),
      }).toEqual({
        erro: expect.stringContaining(
          'transportadoras-por-condominio: há 0 condomínios; a atribuição do catálogo exige um só.',
        ) as unknown,
        registrada: false,
        coluna: false,
      });
      expect(await esquema(knex)).toEqual(esquema143);
    } finally {
      await marcarExcluido(uuidRecantoVerde, false);
    }

    await knex.migrate.latest();
    expect(await esquema(knex)).toEqual(esquemaComMigracao);
  });

  it('down e up com um condomínio só: o schema volta ao da 1.4.3 e depois ao desta change, idêntico, com o catálogo no Recanto Verde', async () => {
    await desfazer();
    const depoisDoDown = {
      indices: await indices(knex),
      coluna: await knex.schema.hasColumn(TABELA, COLUNA),
      fk: await fkDoCondominio(knex),
      esquema: await esquema(knex),
    };

    await knex.migrate.latest();

    expect(depoisDoDown).toEqual({
      indices: INDICES_143,
      coluna: false,
      fk: undefined,
      esquema: esquema143,
    });
    expect(await esquema(knex)).toEqual(esquemaComMigracao);
    expect({
      linhas: await linhas143(),
      condominios: Object.values(await condominiosDasLinhas()),
    }).toEqual({
      linhas: linhasAntes,
      condominios: linhasAntes.map(() => uuidRecantoVerde),
    });
  });

  it('retomada: com a coluna já criada e ainda nula e o índice composto já existente, o latest atribui o catálogo e termina a migration', async () => {
    const nome = migracaoObrigatoria();
    await desfazer();
    // Estado de uma execução que caiu depois de criar a coluna e o índice
    // composto, antes do UPDATE: a coluna nula e os dois índices únicos.
    const { colacao } = (await coluna(knex, 'condominios', 'uuid')) as {
      colacao: string;
    };
    await knex.schema.alterTable(TABELA, (table) => {
      table.string(COLUNA, 36).collate(colacao).nullable().after('uuid');
    });
    await knex.schema.alterTable(TABELA, (table) => {
      table.unique([COLUNA, 'nome'], { indexName: INDICE_COMPOSTO });
    });

    const erro = await erroDe(knex.migrate.latest());

    expect({
      erro,
      registrada: await migracaoRegistrada(knex, nome),
      condominios: Object.values(await condominiosDasLinhas()),
    }).toEqual({
      erro: null,
      registrada: true,
      condominios: linhasAntes.map(() => uuidRecantoVerde),
    });
    expect(await esquema(knex)).toEqual(esquemaComMigracao);
  });

  it('retomada: com tudo já atribuído, a guarda não bloqueia nem com dois condomínios não excluídos, e o latest cria a FK que faltava', async () => {
    const nome = migracaoObrigatoria();
    // Estado de uma execução que caiu antes da FK e do registro, e um segundo
    // condomínio criado depois disso: não há mais nada a atribuir.
    await knex.schema.alterTable(TABELA, (table) => {
      table.dropForeign([COLUNA], FK);
    });
    await knex('knex_migrations').where({ name: nome }).del();
    await marcarExcluido(condominioB, false);

    const erro = await erroDe(knex.migrate.latest());

    expect({
      erro,
      registrada: await migracaoRegistrada(knex, nome),
      fk: (await fkDoCondominio(knex))?.nome,
    }).toEqual({ erro: null, registrada: true, fk: FK });
    expect(await esquema(knex)).toEqual(esquemaComMigracao);
  });

  describe('retomada com uuid_condominio vazio (API 1.4.3 sem modo estrito, entre o NOT NULL e a FK)', () => {
    let vazia: string;

    it('com dois condomínios não excluídos, a guarda conta a linha vazia como pendente e recusa, sem alterar nada', async () => {
      const nome = migracaoObrigatoria();
      // Estado de uma execução que caiu antes da FK, com um POST da 1.4.3 no
      // intervalo e um segundo condomínio criado depois.
      await knex.schema.alterTable(TABELA, (table) => {
        table.dropForeign([COLUNA], FK);
      });
      await knex('knex_migrations').where({ name: nome }).del();
      await marcarExcluido(condominioB, false);
      vazia = await inserirComoA143SemModoEstrito(`Migracao Vazia ${sufixo}`);
      const condominiosAntes = await condominiosDasLinhas();

      const erro = await erroDe(knex.migrate.latest());

      expect({
        premissa: condominiosAntes[vazia],
        erro,
        registrada: await migracaoRegistrada(knex, nome),
        fk: await fkDoCondominio(knex),
        condominios: await condominiosDasLinhas(),
      }).toEqual({
        premissa: '',
        erro: expect.stringContaining(
          'transportadoras-por-condominio: há 2 condomínios; a atribuição do catálogo exige um só.',
        ) as unknown,
        registrada: false,
        fk: undefined,
        condominios: condominiosAntes,
      });
    });

    it('com um condomínio só, o latest atribui a linha vazia ao Recanto Verde e cria a FK', async () => {
      const nome = migracaoObrigatoria();
      await marcarExcluido(condominioB, true);

      const erro = await erroDe(knex.migrate.latest());

      expect({
        erro,
        registrada: await migracaoRegistrada(knex, nome),
        condominioDaVazia: (await condominiosDasLinhas())[vazia],
        fk: (await fkDoCondominio(knex))?.nome,
      }).toEqual({
        erro: null,
        registrada: true,
        condominioDaVazia: uuidRecantoVerde,
        fk: FK,
      });
      expect(await esquema(knex)).toEqual(esquemaComMigracao);
    });
  });
});
