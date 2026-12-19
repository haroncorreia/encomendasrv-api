import { randomUUID } from 'crypto';
import { readdirSync } from 'fs';
import { join } from 'path';
import knexFactory, { Knex } from 'knex';
import { assertBancoDeTeste } from '../src/common/database/assert-banco-de-teste.util';

const DIRETORIO_MIGRATIONS = './src/database/migrations';

/** Migrations desta change que criam tabelas, na ordem em que rodam. */
const SUFIXOS_DAS_TABELAS = {
  espacos: '_create_espacos_table.ts',
  espaco_bloqueios: '_create_espaco_bloqueios_table.ts',
  reservas: '_create_reservas_table.ts',
} as const;

type TabelaNova = keyof typeof SUFIXOS_DAS_TABELAS;

/**
 * Migration da change `reserva-pela-administracao` (card #281, design D2):
 * `reservas.registrada_por`, quem registrou a reserva feita pela
 * administração em nome do morador.
 */
const SUFIXO_REGISTRADA_POR = '_alter_reservas_add_registrada_por.ts';
const FK_REGISTRADA_POR = 'reservas_registrada_por_foreign';

/**
 * Migration da change `exibir-quem-reservou-por-espaco` (card #280, design
 * D1): `espacos.exibir_quem_reservou`, a opção do espaço de mostrar quem
 * reservou cada bloco.
 */
const SUFIXO_EXIBIR_QUEM_RESERVOU =
  '_alter_espacos_add_exibir_quem_reservou.ts';

/** Como o `information_schema` descreve `exibir_quem_reservou`. */
const COLUNA_EXIBIR_QUEM_RESERVOU = {
  tipo: 'tinyint(1)',
  nula: 'NO',
  padrao: '0',
};

/**
 * Migration da change `bloqueios-recorrentes-por-horario` (card #279, design
 * D1): `espaco_bloqueios.dias_semana`, `hora_inicio` e `hora_fim`, o bloqueio
 * semanal e o por faixa de horário.
 */
const SUFIXO_RECORRENCIA_SEMANAL =
  '_alter_espaco_bloqueios_add_recorrencia_semanal.ts';

/** Como o `information_schema` descreve as colunas da recorrência semanal. */
const COLUNAS_RECORRENCIA_SEMANAL = {
  dias_semana: { tipo: 'tinyint(3) unsigned', nula: 'YES', padrao: 'NULL' },
  hora_inicio: { tipo: 'time', nula: 'YES', padrao: 'NULL' },
  hora_fim: { tipo: 'time', nula: 'YES', padrao: 'NULL' },
};

/**
 * Migration da change `termos-de-uso-por-espaco` (card #307, design D3):
 * `espacos.termos_uso`, os termos de uso do espaço, em HTML limpo.
 */
const SUFIXO_TERMOS_USO = '_alter_espacos_add_termos_uso.ts';

/** Como o `information_schema` descreve `termos_uso`. */
const COLUNA_TERMOS_USO = { tipo: 'mediumtext', nula: 'YES', padrao: 'NULL' };

/**
 * Migration da change `ciencia-da-taxa-na-reserva` (card #308, design D1 e
 * D3): `espaco_historico_informacoes`, o histórico só de inserção da taxa, do
 * prazo e dos termos de cada espaço, com o registro inicial dos espaços que
 * já existem.
 */
const SUFIXO_HISTORICO_ESPACO = '_create_espaco_historico_informacoes.ts';
const TABELA_HISTORICO = 'espaco_historico_informacoes';
const AUTORIA_REGISTRO_INICIAL = 'sistema (registro inicial)';

/** Como o `information_schema` descreve as colunas do histórico. */
const COLUNAS_HISTORICO = {
  id: { tipo: 'bigint(20) unsigned', nula: 'NO', padrao: null },
  uuid: { tipo: 'varchar(36)', nula: 'NO', padrao: null },
  uuid_condominio: { tipo: 'varchar(36)', nula: 'NO', padrao: null },
  uuid_espaco: { tipo: 'varchar(36)', nula: 'NO', padrao: null },
  taxa_valor: { tipo: 'decimal(10,2)', nula: 'YES', padrao: 'NULL' },
  prazo_cancelamento_sem_taxa_dias: {
    tipo: 'smallint(5) unsigned',
    nula: 'YES',
    padrao: 'NULL',
  },
  termos_uso: COLUNA_TERMOS_USO,
  created_at: { tipo: 'timestamp', nula: 'NO', padrao: 'current_timestamp()' },
  created_by: { tipo: 'varchar(255)', nula: 'NO', padrao: null },
};

/**
 * Migration da change `ciencia-da-taxa-na-reserva` (card #308, design D4):
 * `reservas.ciencia_em` e `reservas.uuid_historico_espaco`, o instante da
 * ciência da taxa e o registro do histórico do espaço que estava valendo.
 */
const SUFIXO_CIENCIA_TAXA = '_alter_reservas_add_ciencia_taxa.ts';
const FK_UUID_HISTORICO_ESPACO = 'reservas_uuid_historico_espaco_foreign';

/** Como o `information_schema` descreve as colunas da ciência. */
const COLUNAS_CIENCIA = {
  ciencia_em: { tipo: 'timestamp', nula: 'YES', padrao: 'NULL' },
  uuid_historico_espaco: { tipo: 'varchar(36)', nula: 'YES', padrao: 'NULL' },
};

interface ColunaNoBanco {
  coluna: string;
  tipo: string;
  nula: string;
  padrao: string | null;
}

function migracaoDa(tabela: TabelaNova): string | undefined {
  return readdirSync(join(process.cwd(), DIRETORIO_MIGRATIONS)).find(
    (arquivo) => arquivo.endsWith(SUFIXOS_DAS_TABELAS[tabela]),
  );
}

function migracaoObrigatoria(sufixo: string): string {
  const nome = readdirSync(join(process.cwd(), DIRETORIO_MIGRATIONS)).find(
    (arquivo) => arquivo.endsWith(sufixo),
  );
  if (!nome) {
    throw new Error(`Migration *${sufixo} não encontrada.`);
  }
  return nome;
}

const migracaoDoRegistradaPor = () =>
  migracaoObrigatoria(SUFIXO_REGISTRADA_POR);

const migracaoDoExibirQuemReservou = () =>
  migracaoObrigatoria(SUFIXO_EXIBIR_QUEM_RESERVOU);

const migracaoDaRecorrenciaSemanal = () =>
  migracaoObrigatoria(SUFIXO_RECORRENCIA_SEMANAL);

const migracaoDosTermosDeUso = () => migracaoObrigatoria(SUFIXO_TERMOS_USO);

const migracaoDoHistorico = () => migracaoObrigatoria(SUFIXO_HISTORICO_ESPACO);

const migracaoDaCiencia = () => migracaoObrigatoria(SUFIXO_CIENCIA_TAXA);

/**
 * Tabelas novas de espaços, bloqueios (tarefa 2.1) e reservas (tarefa 3.1)
 * da change `reservas-de-espacos` (design D3): colunas, chaves estrangeiras,
 * índices e o `down` de cada migration. Só aditivas: nenhuma tabela existente
 * muda.
 */
describe('Reservas: migrations de espaços, bloqueios e reservas (e2e)', () => {
  let knex: Knex;
  let condominioSeed: string;
  const condominiosCriados: string[] = [];

  async function colunas(tabela: string): Promise<Record<string, object>> {
    const [linhas] = (await knex.raw(
      `SELECT COLUMN_NAME AS coluna, COLUMN_TYPE AS tipo, IS_NULLABLE AS nula,
              COLUMN_DEFAULT AS padrao
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?
        ORDER BY ORDINAL_POSITION`,
      [tabela],
    )) as [ColunaNoBanco[], unknown];

    return Object.fromEntries(
      linhas.map(({ coluna, tipo, nula, padrao }) => [
        coluna,
        { tipo, nula, padrao },
      ]),
    );
  }

  /** Índices da tabela: nome → { único, colunas na ordem }. */
  async function indices(
    tabela: string,
  ): Promise<Record<string, { unico: boolean; colunas: string[] }>> {
    const [linhas] = (await knex.raw(
      `SELECT INDEX_NAME AS nome, NON_UNIQUE AS naoUnico, COLUMN_NAME AS coluna
         FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?
        ORDER BY INDEX_NAME, SEQ_IN_INDEX`,
      [tabela],
    )) as [Array<{ nome: string; naoUnico: number; coluna: string }>, unknown];

    const resultado: Record<string, { unico: boolean; colunas: string[] }> = {};
    for (const { nome, naoUnico, coluna } of linhas) {
      resultado[nome] ??= { unico: Number(naoUnico) === 0, colunas: [] };
      resultado[nome].colunas.push(coluna);
    }
    return resultado;
  }

  /** Chaves estrangeiras: coluna → `tabela.coluna` referenciada. */
  async function chavesEstrangeiras(
    tabela: string,
  ): Promise<Record<string, string>> {
    const [linhas] = (await knex.raw(
      `SELECT COLUMN_NAME AS coluna,
              CONCAT(REFERENCED_TABLE_NAME, '.', REFERENCED_COLUMN_NAME) AS alvo
         FROM information_schema.KEY_COLUMN_USAGE
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?
          AND REFERENCED_TABLE_NAME IS NOT NULL`,
      [tabela],
    )) as [Array<{ coluna: string; alvo: string }>, unknown];

    return Object.fromEntries(linhas.map(({ coluna, alvo }) => [coluna, alvo]));
  }

  async function existe(tabela: string): Promise<boolean> {
    return knex.schema.hasTable(tabela);
  }

  /** A migration consta como aplicada em `knex_migrations`? */
  const registrada = async (nome: string) =>
    (await knex('knex_migrations').where({ name: nome }).first('id')) !==
    undefined;

  async function inserirCondominio(rotulo: string): Promise<string> {
    const uuid = randomUUID();
    await knex('condominios').insert({
      uuid,
      nome: `Reservas migração ${rotulo}`,
      created_by: 'e2e-migracao',
      updated_by: 'e2e-migracao',
    });
    condominiosCriados.push(uuid);
    return uuid;
  }

  async function inserirEspaco(
    uuidCondominio: string,
    nome: string,
    extra: Record<string, unknown> = {},
  ): Promise<string> {
    const uuid = randomUUID();
    await knex('espacos').insert({
      uuid,
      uuid_condominio: uuidCondominio,
      nome,
      modo: 'livre',
      ...extra,
      created_by: 'e2e-migracao',
      updated_by: 'e2e-migracao',
    });
    return uuid;
  }

  beforeAll(async () => {
    assertBancoDeTeste(process.env, 'e2e das migrations de reservas');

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

    const seed = await knex('condominios')
      .orderBy('created_at', 'asc')
      .first<{ uuid: string }>('uuid');
    condominioSeed = seed.uuid;
  });

  afterAll(async () => {
    if (knex) {
      // Deixa o banco como o globalSetup o entregou.
      await knex.migrate.latest();
      if (await existe('reservas')) {
        await knex('reservas')
          .whereIn('uuid_condominio', condominiosCriados)
          .del();
      }
      // Change `ciencia-da-taxa-na-reserva`: as FKs do histórico para
      // espaços e condomínios são RESTRICT, e o registro inicial da migration
      // alcança os espaços inseridos aqui.
      if (await existe(TABELA_HISTORICO)) {
        await knex(TABELA_HISTORICO)
          .whereIn('uuid_condominio', condominiosCriados)
          .orWhereIn(
            'uuid_espaco',
            knex('espacos')
              .where({ created_by: 'e2e-migracao' })
              .select('uuid'),
          )
          .del();
      }
      if (await existe('espacos')) {
        await knex('espaco_bloqueios')
          .whereIn('uuid_condominio', condominiosCriados)
          .del();
        await knex('espacos')
          .whereIn('uuid_condominio', condominiosCriados)
          .del();
        await knex('espacos').where({ created_by: 'e2e-migracao' }).del();
      }
      await knex('condominios').whereIn('uuid', condominiosCriados).del();
      await knex.destroy();
    }
  });

  it.each(Object.keys(SUFIXOS_DAS_TABELAS) as TabelaNova[])(
    'existe a migration de %s',
    (tabela) => {
      expect(migracaoDa(tabela)).toBeDefined();
    },
  );

  describe('espacos', () => {
    it('colunas, tipos, nulos e padrões do design D3', async () => {
      expect(await colunas('espacos')).toEqual({
        uuid: { tipo: 'varchar(36)', nula: 'NO', padrao: null },
        uuid_condominio: { tipo: 'varchar(36)', nula: 'NO', padrao: null },
        nome: { tipo: 'varchar(100)', nula: 'NO', padrao: null },
        modo: {
          tipo: "enum('livre','horario','dia_inteiro')",
          nula: 'NO',
          padrao: null,
        },
        ativo: { tipo: 'tinyint(1)', nula: 'NO', padrao: '1' },
        hora_abertura: { tipo: 'time', nula: 'YES', padrao: 'NULL' },
        hora_fechamento: { tipo: 'time', nula: 'YES', padrao: 'NULL' },
        duracao_bloco_minutos: {
          tipo: 'smallint(5) unsigned',
          nula: 'YES',
          padrao: 'NULL',
        },
        antecedencia_min_dias: {
          tipo: 'smallint(5) unsigned',
          nula: 'YES',
          padrao: 'NULL',
        },
        antecedencia_max_dias: {
          tipo: 'smallint(5) unsigned',
          nula: 'YES',
          padrao: 'NULL',
        },
        limite_tipo: {
          tipo: "enum('horas_por_dia','reservas_ativas')",
          nula: 'YES',
          padrao: 'NULL',
        },
        limite_valor: {
          tipo: 'smallint(5) unsigned',
          nula: 'YES',
          padrao: 'NULL',
        },
        quem_pode_reservar: {
          tipo: "enum('proprietario','proprietario_e_locatario')",
          nula: 'YES',
          padrao: 'NULL',
        },
        requer_aprovacao: { tipo: 'tinyint(1)', nula: 'NO', padrao: '0' },
        // Change `exibir-quem-reservou-por-espaco` (card #280, design D1).
        exibir_quem_reservou: COLUNA_EXIBIR_QUEM_RESERVOU,
        capacidade_pessoas: {
          tipo: 'int(10) unsigned',
          nula: 'YES',
          padrao: 'NULL',
        },
        taxa_valor: { tipo: 'decimal(10,2)', nula: 'YES', padrao: 'NULL' },
        prazo_cancelamento_sem_taxa_dias: {
          tipo: 'smallint(5) unsigned',
          nula: 'YES',
          padrao: 'NULL',
        },
        observacoes: { tipo: 'varchar(500)', nula: 'YES', padrao: 'NULL' },
        // Change `termos-de-uso-por-espaco` (card #307, design D3).
        termos_uso: COLUNA_TERMOS_USO,
        created_at: {
          tipo: 'timestamp',
          nula: 'NO',
          padrao: 'current_timestamp()',
        },
        created_by: { tipo: 'varchar(255)', nula: 'NO', padrao: null },
        updated_at: {
          tipo: 'timestamp',
          nula: 'NO',
          padrao: 'current_timestamp()',
        },
        updated_by: { tipo: 'varchar(255)', nula: 'NO', padrao: null },
      });
    });

    it('chave primária uuid, UNIQUE(uuid_condominio, nome) e FK para condominios', async () => {
      const lista = await indices('espacos');
      expect(lista.PRIMARY).toEqual({ unico: true, colunas: ['uuid'] });
      expect(Object.values(lista)).toContainEqual({
        unico: true,
        colunas: ['uuid_condominio', 'nome'],
      });
      expect(await chavesEstrangeiras('espacos')).toEqual({
        uuid_condominio: 'condominios.uuid',
      });
    });

    it('nome repetido no mesmo condomínio é recusado pelo banco; em outro condomínio, aceito', async () => {
      const outro = await inserirCondominio('nome');
      await inserirEspaco(condominioSeed, 'Espaço migração e2e');

      await expect(
        inserirEspaco(condominioSeed, 'Espaço migração e2e'),
      ).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
      await expect(
        inserirEspaco(outro, 'Espaço migração e2e'),
      ).resolves.toBeDefined();
    });
  });

  describe('espaco_bloqueios', () => {
    it('colunas, tipos, nulos e padrões do design D3', async () => {
      expect(await colunas('espaco_bloqueios')).toEqual({
        uuid: { tipo: 'varchar(36)', nula: 'NO', padrao: null },
        uuid_condominio: { tipo: 'varchar(36)', nula: 'NO', padrao: null },
        uuid_espaco: { tipo: 'varchar(36)', nula: 'YES', padrao: 'NULL' },
        data_inicio: { tipo: 'date', nula: 'NO', padrao: null },
        data_fim: { tipo: 'date', nula: 'NO', padrao: null },
        recorrente_anual: { tipo: 'tinyint(1)', nula: 'NO', padrao: '0' },
        // Change `bloqueios-recorrentes-por-horario` (card #279, design D1).
        ...COLUNAS_RECORRENCIA_SEMANAL,
        motivo: { tipo: 'varchar(255)', nula: 'NO', padrao: null },
        created_at: {
          tipo: 'timestamp',
          nula: 'NO',
          padrao: 'current_timestamp()',
        },
        created_by: { tipo: 'varchar(255)', nula: 'NO', padrao: null },
        updated_at: {
          tipo: 'timestamp',
          nula: 'NO',
          padrao: 'current_timestamp()',
        },
        updated_by: { tipo: 'varchar(255)', nula: 'NO', padrao: null },
      });
    });

    it('índice (uuid_condominio, data_inicio) e FKs para condominios e espacos', async () => {
      expect(Object.values(await indices('espaco_bloqueios'))).toContainEqual({
        unico: false,
        colunas: ['uuid_condominio', 'data_inicio'],
      });
      expect(await chavesEstrangeiras('espaco_bloqueios')).toEqual({
        uuid_condominio: 'condominios.uuid',
        uuid_espaco: 'espacos.uuid',
      });
    });
  });

  describe('reservas', () => {
    it('colunas, tipos, nulos e padrões do design D3', async () => {
      expect(await colunas('reservas')).toEqual({
        uuid: { tipo: 'varchar(36)', nula: 'NO', padrao: null },
        uuid_condominio: { tipo: 'varchar(36)', nula: 'NO', padrao: null },
        uuid_espaco: { tipo: 'varchar(36)', nula: 'NO', padrao: null },
        uuid_unidade: { tipo: 'varchar(36)', nula: 'NO', padrao: null },
        uuid_usuario: { tipo: 'varchar(36)', nula: 'NO', padrao: null },
        data: { tipo: 'date', nula: 'NO', padrao: null },
        hora_inicio: { tipo: 'time', nula: 'YES', padrao: 'NULL' },
        hora_fim: { tipo: 'time', nula: 'YES', padrao: 'NULL' },
        status: {
          tipo: "enum('pendente','confirmada','cancelada','recusada')",
          nula: 'NO',
          padrao: null,
        },
        motivo: { tipo: 'varchar(255)', nula: 'YES', padrao: 'NULL' },
        cancelada_por: { tipo: 'varchar(36)', nula: 'YES', padrao: 'NULL' },
        cancelada_em: { tipo: 'timestamp', nula: 'YES', padrao: 'NULL' },
        decidida_por: { tipo: 'varchar(36)', nula: 'YES', padrao: 'NULL' },
        decidida_em: { tipo: 'timestamp', nula: 'YES', padrao: 'NULL' },
        // Change `reserva-pela-administracao` (card #281, design D2).
        registrada_por: { tipo: 'varchar(36)', nula: 'YES', padrao: 'NULL' },
        // Change `ciencia-da-taxa-na-reserva` (card #308, design D4).
        ...COLUNAS_CIENCIA,
        created_at: {
          tipo: 'timestamp',
          nula: 'NO',
          padrao: 'current_timestamp()',
        },
        created_by: { tipo: 'varchar(255)', nula: 'NO', padrao: null },
        updated_at: {
          tipo: 'timestamp',
          nula: 'NO',
          padrao: 'current_timestamp()',
        },
        updated_by: { tipo: 'varchar(255)', nula: 'NO', padrao: null },
      });
    });

    it('índices (uuid_espaco, data, status) e (uuid_unidade, uuid_espaco, status), e as FKs', async () => {
      const lista = Object.values(await indices('reservas'));
      expect(lista).toContainEqual({
        unico: false,
        colunas: ['uuid_espaco', 'data', 'status'],
      });
      expect(lista).toContainEqual({
        unico: false,
        colunas: ['uuid_unidade', 'uuid_espaco', 'status'],
      });
      expect(await chavesEstrangeiras('reservas')).toEqual({
        uuid_condominio: 'condominios.uuid',
        uuid_espaco: 'espacos.uuid',
        uuid_unidade: 'unidades.uuid',
        uuid_usuario: 'usuarios.uuid',
        cancelada_por: 'usuarios.uuid',
        decidida_por: 'usuarios.uuid',
        registrada_por: 'usuarios.uuid',
        uuid_historico_espaco: `${TABELA_HISTORICO}.uuid`,
      });
    });
  });

  it('down de cada migration, do fim para o começo, remove a tabela dela; latest as recria', async () => {
    const tabelas = Object.keys(SUFIXOS_DAS_TABELAS) as TabelaNova[];

    // As tabelas desta change criadas depois destas (reservas, na tarefa
    // 3.1) dependem delas: o `down` começa pela última migration aplicada. As
    // colunas `registrada_por` (change `reserva-pela-administracao`), de
    // `reservas`, `exibir_quem_reservou` (change
    // `exibir-quem-reservou-por-espaco`) e `termos_uso` (change
    // `termos-de-uso-por-espaco`), de `espacos`, e as da recorrência semanal
    // (change `bloqueios-recorrentes-por-horario`), de `espaco_bloqueios`,
    // saem primeiro e voltam com o `latest`: se ficassem registradas, o
    // `latest` recriaria a tabela sem elas. O histórico das informações do
    // espaço (change `ciencia-da-taxa-na-reserva`) tem FK para `espacos` e
    // sai antes dela, depois das colunas da ciência em `reservas`, que têm FK
    // para ele.
    const aplicadas = (await knex('knex_migrations').pluck('name')) as string[];
    const daChange = aplicadas
      .filter((nome) =>
        /_(create_(espacos|espaco_bloqueios|reservas)_table|alter_reservas_add_(registrada_por|ciencia_taxa)|alter_espacos_add_(exibir_quem_reservou|termos_uso)|alter_espaco_bloqueios_add_recorrencia_semanal|create_espaco_historico_informacoes)\.ts$/.test(
          nome,
        ),
      )
      .sort()
      .reverse();

    // O seed cria os espaços iniciais no condomínio do seed (tarefa 5.2),
    // com o histórico deles: as linhas voltam depois do `latest`, como o
    // globalSetup as entregou, na ordem das FKs.
    const linhas = {
      espacos: await knex('espacos').select('*'),
      [TABELA_HISTORICO]: await knex(TABELA_HISTORICO).select('*'),
      espaco_bloqueios: await knex('espaco_bloqueios').select('*'),
      reservas: await knex('reservas').select('*'),
    };

    for (const nome of daChange) {
      await knex.migrate.down({ name: nome });
    }
    for (const tabela of [...tabelas, TABELA_HISTORICO]) {
      expect({ tabela, existe: await existe(tabela) }).toEqual({
        tabela,
        existe: false,
      });
    }

    await knex.migrate.latest();
    for (const tabela of [...tabelas, TABELA_HISTORICO]) {
      expect({ tabela, existe: await existe(tabela) }).toEqual({
        tabela,
        existe: true,
      });
    }
    // O registro inicial rodou com `espacos` vazia: o histórico volta só com
    // as linhas guardadas acima.
    expect(await knex(TABELA_HISTORICO).count({ total: '*' })).toEqual([
      { total: 0 },
    ]);

    for (const [tabela, doBanco] of Object.entries(linhas)) {
      if (doBanco.length > 0) {
        await knex(tabela).insert(doBanco);
      }
    }
  });

  /**
   * `reservas.registrada_por` (change `reserva-pela-administracao`, card
   * #281, tarefa 1.1, design D2): quem registrou a reserva feita pela
   * administração. Aditiva: nula nas reservas que já existem e nas do
   * próprio morador; idempotente, como as migrations da F1.
   */
  describe('registrada_por (reserva pela administração)', () => {
    /** Regras da FK de `registrada_por`, ou `undefined` sem ela. */
    async function fkDoRegistradaPor(): Promise<
      { alvo: string; atualizar: string; excluir: string } | undefined
    > {
      const [linhas] = (await knex.raw(
        `SELECT CONCAT(k.REFERENCED_TABLE_NAME, '.', k.REFERENCED_COLUMN_NAME) AS alvo,
                r.UPDATE_RULE AS atualizar, r.DELETE_RULE AS excluir
           FROM information_schema.REFERENTIAL_CONSTRAINTS r
           JOIN information_schema.KEY_COLUMN_USAGE k
             ON k.CONSTRAINT_SCHEMA = r.CONSTRAINT_SCHEMA
            AND k.CONSTRAINT_NAME = r.CONSTRAINT_NAME
            AND k.TABLE_NAME = r.TABLE_NAME
          WHERE r.CONSTRAINT_SCHEMA = DATABASE() AND r.TABLE_NAME = ?
            AND r.CONSTRAINT_NAME = ?`,
        ['reservas', FK_REGISTRADA_POR],
      )) as [
        Array<{ alvo: string; atualizar: string; excluir: string }>,
        unknown,
      ];

      return linhas[0];
    }

    it('existe a migration', () => {
      expect(migracaoDoRegistradaPor()).toBeDefined();
    });

    it('VARCHAR(36) nula, sem padrão, com FK para usuarios.uuid (ON UPDATE CASCADE, ON DELETE RESTRICT)', async () => {
      expect((await colunas('reservas')).registrada_por).toEqual({
        tipo: 'varchar(36)',
        nula: 'YES',
        padrao: 'NULL',
      });
      expect(await fkDoRegistradaPor()).toEqual({
        alvo: 'usuarios.uuid',
        atualizar: 'CASCADE',
        excluir: 'RESTRICT',
      });
    });

    it('a reserva que já existia antes da migration fica com registrada_por nulo; o down remove a FK e a coluna, e o latest as recria', async () => {
      const nome = migracaoDoRegistradaPor();
      const condominio = await inserirCondominio('registrada_por');
      const espaco = await inserirEspaco(condominio, 'Espaço registrada_por');
      const unidade = await knex('unidades')
        .where({ uuid_condominio: condominioSeed })
        .first<{ uuid: string }>('uuid');
      const usuario = await knex('usuarios')
        .where({ uuid_condominio: condominioSeed })
        .first<{ uuid: string }>('uuid');

      await knex.migrate.down({ name: nome });
      expect(await colunas('reservas')).not.toHaveProperty('registrada_por');
      expect(await fkDoRegistradaPor()).toBeUndefined();

      // Reserva gravada pela API 1.5.0, que não conhece a coluna.
      const uuid = randomUUID();
      await knex('reservas').insert({
        uuid,
        uuid_condominio: condominio,
        uuid_espaco: espaco,
        uuid_unidade: unidade.uuid,
        uuid_usuario: usuario.uuid,
        data: '2031-03-11',
        hora_inicio: '08:00',
        hora_fim: '09:00',
        status: 'confirmada',
        created_by: 'e2e-migracao',
        updated_by: 'e2e-migracao',
      });

      await knex.migrate.latest();

      expect(
        await knex('reservas').where({ uuid }).first('registrada_por'),
      ).toEqual({ registrada_por: null });
      expect(await fkDoRegistradaPor()).toMatchObject({
        alvo: 'usuarios.uuid',
      });
      expect(await registrada(nome)).toBe(true);
    });

    it('retomada: com a coluna já criada e sem a FK, o latest cria só a FK', async () => {
      const nome = migracaoDoRegistradaPor();
      // Estado de uma execução que caiu entre a coluna e a FK.
      await knex.schema.alterTable('reservas', (table) => {
        table.dropForeign(['registrada_por'], FK_REGISTRADA_POR);
      });
      await knex('knex_migrations').where({ name: nome }).del();

      await knex.migrate.latest();

      expect(await fkDoRegistradaPor()).toEqual({
        alvo: 'usuarios.uuid',
        atualizar: 'CASCADE',
        excluir: 'RESTRICT',
      });
      expect(await registrada(nome)).toBe(true);
    });

    it('rollback interrompido: sem a FK, o down remove a coluna sem falhar', async () => {
      const nome = migracaoDoRegistradaPor();
      await knex.schema.alterTable('reservas', (table) => {
        table.dropForeign(['registrada_por'], FK_REGISTRADA_POR);
      });

      await knex.migrate.down({ name: nome });
      expect(await colunas('reservas')).not.toHaveProperty('registrada_por');

      await knex.migrate.latest();
      expect((await colunas('reservas')).registrada_por).toBeDefined();
      expect(await fkDoRegistradaPor()).toBeDefined();
    });
  });

  /**
   * `espacos.exibir_quem_reservou` (change `exibir-quem-reservou-por-espaco`,
   * card #280, tarefa 1.1, design D1): a opção do espaço de mostrar quem
   * reservou cada bloco. Aditiva: os espaços que já existem e o INSERT da API
   * 1.5.0, que não envia a coluna, ficam com a opção desligada; idempotente,
   * como as migrations da F1.
   */
  describe('exibir_quem_reservou (mostrar quem reservou)', () => {
    const opcaoDo = (uuid: string) =>
      knex('espacos').where({ uuid }).first('exibir_quem_reservou');

    it('existe a migration', () => {
      expect(migracaoDoExibirQuemReservou()).toBeDefined();
    });

    it('BOOLEAN (TINYINT(1)) NOT NULL com padrão false', async () => {
      expect((await colunas('espacos')).exibir_quem_reservou).toEqual(
        COLUNA_EXIBIR_QUEM_RESERVOU,
      );
    });

    it('o espaço gravado antes da migration e o INSERT da API 1.5.0 ficam com false; o down remove a coluna, e o latest a recria', async () => {
      const nome = migracaoDoExibirQuemReservou();
      const condominio = await inserirCondominio('exibir_quem_reservou');

      await knex.migrate.down({ name: nome });
      expect(await colunas('espacos')).not.toHaveProperty(
        'exibir_quem_reservou',
      );
      expect(await registrada(nome)).toBe(false);

      // Espaço gravado pela API 1.5.0, que não conhece a coluna.
      const antes = await inserirEspaco(condominio, 'Espaço antes da opção');

      await knex.migrate.latest();

      expect(await registrada(nome)).toBe(true);
      expect(await opcaoDo(antes)).toEqual({ exibir_quem_reservou: 0 });

      // A 1.5.0 continua no ar durante o deploy: o INSERT dela, sem a
      // coluna, recebe o padrão.
      const depois = await inserirEspaco(condominio, 'Espaço depois da opção');
      expect(await opcaoDo(depois)).toEqual({ exibir_quem_reservou: 0 });
    });

    it('retomada: com a coluna já criada e a migration sem registro, o latest só a registra', async () => {
      const nome = migracaoDoExibirQuemReservou();
      // Estado de uma execução que caiu entre o DDL e o registro.
      await knex('knex_migrations').where({ name: nome }).del();

      await knex.migrate.latest();

      expect(await registrada(nome)).toBe(true);
      expect((await colunas('espacos')).exibir_quem_reservou).toEqual(
        COLUNA_EXIBIR_QUEM_RESERVOU,
      );
    });

    it('rollback interrompido: sem a coluna, o down não falha', async () => {
      const nome = migracaoDoExibirQuemReservou();
      await knex.schema.alterTable('espacos', (table) => {
        table.dropColumn('exibir_quem_reservou');
      });

      await knex.migrate.down({ name: nome });
      expect(await registrada(nome)).toBe(false);

      await knex.migrate.latest();
      expect((await colunas('espacos')).exibir_quem_reservou).toEqual(
        COLUNA_EXIBIR_QUEM_RESERVOU,
      );
    });
  });

  /**
   * `espaco_bloqueios.dias_semana`, `hora_inicio` e `hora_fim` (change
   * `bloqueios-recorrentes-por-horario`, card #279, tarefa 1.1, design D1): o
   * bloqueio semanal (máscara de bits dos dias, 0 = domingo) e o por faixa de
   * horário. Aditiva: os bloqueios que já existem e o INSERT da API 1.5.0,
   * que não envia as colunas, ficam com elas nulas (todos os dias da
   * vigência, o dia inteiro, como hoje); idempotente, como as migrations da
   * F1.
   */
  describe('dias_semana, hora_inicio e hora_fim (bloqueio semanal e por faixa)', () => {
    const NOMES_DAS_COLUNAS = Object.keys(COLUNAS_RECORRENCIA_SEMANAL);

    /** As colunas da recorrência semanal que existem hoje na tabela. */
    const colunasDaRecorrencia = async () => {
      const todas = await colunas('espaco_bloqueios');
      return Object.fromEntries(
        Object.entries(todas).filter(([coluna]) =>
          NOMES_DAS_COLUNAS.includes(coluna),
        ),
      );
    };

    const recorrenciaDo = (uuid: string) =>
      knex('espaco_bloqueios')
        .where({ uuid })
        .first('dias_semana', 'hora_inicio', 'hora_fim');

    /** Bloqueio gravado como a API 1.5.0 grava, sem as colunas novas. */
    async function inserirBloqueioDa150(
      uuidCondominio: string,
      motivo: string,
    ): Promise<string> {
      const uuid = randomUUID();
      await knex('espaco_bloqueios').insert({
        uuid,
        uuid_condominio: uuidCondominio,
        uuid_espaco: null,
        data_inicio: '2031-02-21',
        data_fim: '2031-02-26',
        recorrente_anual: false,
        motivo,
        created_by: 'e2e-migracao',
        updated_by: 'e2e-migracao',
      });
      return uuid;
    }

    it('existe a migration', () => {
      expect(migracaoDaRecorrenciaSemanal()).toBeDefined();
    });

    it('TINYINT UNSIGNED e TIME, nulas e sem padrão, logo depois de recorrente_anual', async () => {
      expect(await colunasDaRecorrencia()).toEqual(COLUNAS_RECORRENCIA_SEMANAL);

      const ordem = Object.keys(await colunas('espaco_bloqueios'));
      const depoisDoAnual = ordem.indexOf('recorrente_anual');
      expect(ordem.slice(depoisDoAnual, depoisDoAnual + 5)).toEqual([
        'recorrente_anual',
        'dias_semana',
        'hora_inicio',
        'hora_fim',
        'motivo',
      ]);
    });

    it('o bloqueio gravado antes da migration e o INSERT da API 1.5.0 ficam com as colunas nulas; o down remove as colunas, e o latest as recria', async () => {
      const nome = migracaoDaRecorrenciaSemanal();
      const condominio = await inserirCondominio('recorrencia_semanal');

      await knex.migrate.down({ name: nome });
      expect(await colunasDaRecorrencia()).toEqual({});
      expect(await registrada(nome)).toBe(false);

      // Bloqueio gravado pela API 1.5.0, que não conhece as colunas.
      const antes = await inserirBloqueioDa150(condominio, 'Antes da semanal');

      await knex.migrate.latest();

      expect(await registrada(nome)).toBe(true);
      expect(await colunasDaRecorrencia()).toEqual(COLUNAS_RECORRENCIA_SEMANAL);
      const nulas = { dias_semana: null, hora_inicio: null, hora_fim: null };
      expect(await recorrenciaDo(antes)).toEqual(nulas);

      // A 1.5.0 continua no ar durante o deploy: o INSERT dela, sem as
      // colunas, grava nulo nelas.
      const depois = await inserirBloqueioDa150(
        condominio,
        'Depois da semanal',
      );
      expect(await recorrenciaDo(depois)).toEqual(nulas);
    });

    it('retomada: com só a primeira coluna criada e a migration sem registro, o latest cria as que faltam e a registra', async () => {
      const nome = migracaoDaRecorrenciaSemanal();
      // Estado de uma execução que caiu depois de criar `dias_semana`.
      await knex.schema.alterTable('espaco_bloqueios', (table) => {
        table.dropColumn('hora_fim');
        table.dropColumn('hora_inicio');
      });
      await knex('knex_migrations').where({ name: nome }).del();

      await knex.migrate.latest();

      expect(await registrada(nome)).toBe(true);
      expect(await colunasDaRecorrencia()).toEqual(COLUNAS_RECORRENCIA_SEMANAL);
    });

    it('rollback interrompido: sem parte das colunas, o down remove o resto sem falhar', async () => {
      const nome = migracaoDaRecorrenciaSemanal();
      await knex.schema.alterTable('espaco_bloqueios', (table) => {
        table.dropColumn('hora_fim');
      });

      await knex.migrate.down({ name: nome });
      expect(await registrada(nome)).toBe(false);
      expect(await colunasDaRecorrencia()).toEqual({});

      await knex.migrate.latest();
      expect(await colunasDaRecorrencia()).toEqual(COLUNAS_RECORRENCIA_SEMANAL);
    });
  });

  /**
   * `espacos.termos_uso` (change `termos-de-uso-por-espaco`, card #307,
   * tarefa 1.3, design D3): os termos de uso do espaço, em HTML limpo.
   * MEDIUMTEXT, porque o HTML limpo pode passar dos 65.535 bytes de um TEXT.
   * Aditiva: os espaços que já existem e o INSERT da API 1.5.0, que não envia
   * a coluna, ficam sem termos (nulo); idempotente, como as migrations da F1.
   */
  describe('termos_uso (termos de uso do espaço)', () => {
    const termosDo = (uuid: string) =>
      knex('espacos').where({ uuid }).first('termos_uso');

    it('existe a migration', () => {
      expect(migracaoDosTermosDeUso()).toBeDefined();
    });

    it('MEDIUMTEXT nula, sem padrão, logo depois de observacoes', async () => {
      expect((await colunas('espacos')).termos_uso).toEqual(COLUNA_TERMOS_USO);

      const ordem = Object.keys(await colunas('espacos'));
      expect(ordem[ordem.indexOf('observacoes') + 1]).toBe('termos_uso');
    });

    it('guarda inteiro um HTML com mais de 65.535 bytes, que não caberia num TEXT', async () => {
      const condominio = await inserirCondominio('termos_uso_tamanho');
      const uuid = await inserirEspaco(condominio, 'Espaço termos longos');
      // 30.000 "€" de 3 bytes: 90.007 bytes em utf8mb4.
      const termos = `<p>${'€'.repeat(30000)}</p>`;

      await knex('espacos').where({ uuid }).update({ termos_uso: termos });

      expect(await termosDo(uuid)).toEqual({ termos_uso: termos });
    });

    it('o espaço gravado antes da migration e o INSERT da API 1.5.0 ficam sem termos; o down remove a coluna, e o latest a recria', async () => {
      const nome = migracaoDosTermosDeUso();
      const condominio = await inserirCondominio('termos_uso');

      await knex.migrate.down({ name: nome });
      expect(await colunas('espacos')).not.toHaveProperty('termos_uso');
      expect(await registrada(nome)).toBe(false);

      // Espaço gravado pela API 1.5.0, que não conhece a coluna.
      const antes = await inserirEspaco(condominio, 'Espaço antes dos termos');

      await knex.migrate.latest();

      expect(await registrada(nome)).toBe(true);
      expect(await termosDo(antes)).toEqual({ termos_uso: null });

      // A 1.5.0 continua no ar durante o deploy: o INSERT dela, sem a
      // coluna, grava nulo.
      const depois = await inserirEspaco(
        condominio,
        'Espaço depois dos termos',
      );
      expect(await termosDo(depois)).toEqual({ termos_uso: null });
    });

    it('retomada: com a coluna já criada e a migration sem registro, o latest só a registra', async () => {
      const nome = migracaoDosTermosDeUso();
      // Estado de uma execução que caiu entre o DDL e o registro.
      await knex('knex_migrations').where({ name: nome }).del();

      await knex.migrate.latest();

      expect(await registrada(nome)).toBe(true);
      expect((await colunas('espacos')).termos_uso).toEqual(COLUNA_TERMOS_USO);
    });

    it('rollback interrompido: sem a coluna, o down não falha', async () => {
      const nome = migracaoDosTermosDeUso();
      await knex.schema.alterTable('espacos', (table) => {
        table.dropColumn('termos_uso');
      });

      await knex.migrate.down({ name: nome });
      expect(await registrada(nome)).toBe(false);

      await knex.migrate.latest();
      expect((await colunas('espacos')).termos_uso).toEqual(COLUNA_TERMOS_USO);
    });
  });

  /**
   * `espaco_historico_informacoes` (change `ciencia-da-taxa-na-reserva`, card
   * #308, tarefa 1.3, design D1 e D3, spec `espacos-reservaveis`, "Histórico
   * das informações do espaço" e "Quando o histórico do espaço é gravado"):
   * tabela só de inserção, com o `id` sequencial (a ordem dos registros, já
   * que o `created_at` não tem frações), o `uuid` único (a referência que a
   * reserva guarda) e o registro inicial de cada espaço que já existe.
   * Aditiva e idempotente, como as migrations da F1.
   */
  describe('espaco_historico_informacoes (histórico das informações do espaço)', () => {
    /** 30.000 "€" de 3 bytes: mais de 65.535 bytes, e mais de 2.048 caracteres. */
    const TERMOS_LONGOS = `<p>${'€'.repeat(30000)}</p>`;

    const CAMPOS_DO_REGISTRO = [
      'uuid',
      'uuid_condominio',
      'uuid_espaco',
      'taxa_valor',
      'prazo_cancelamento_sem_taxa_dias',
      'termos_uso',
      'created_by',
    ];

    const registrosDe = (uuidEspaco: string) =>
      knex(TABELA_HISTORICO)
        .where({ uuid_espaco: uuidEspaco })
        .orderBy('id', 'asc')
        .select(CAMPOS_DO_REGISTRO);

    /** Quantos registros cada espaço do banco tem: uuid → total. */
    async function registrosPorEspaco(): Promise<Record<string, number>> {
      const linhas = await knex('espacos as e')
        .leftJoin(`${TABELA_HISTORICO} as h`, 'h.uuid_espaco', 'e.uuid')
        .groupBy('e.uuid')
        .select('e.uuid', knex.raw('COUNT(h.id) AS total'));

      return Object.fromEntries(
        linhas.map(({ uuid, total }) => [uuid, Number(total)]),
      );
    }

    /** Cada espaço com ao menos um registro, sem mudar quem já tinha. */
    const comUmAoMenos = (antes: Record<string, number>) =>
      Object.fromEntries(
        Object.entries(antes).map(([uuid, total]) => [
          uuid,
          Math.max(total, 1),
        ]),
      );

    /** Regras das FKs da tabela: coluna → alvo, ON UPDATE e ON DELETE. */
    async function regrasDasFks(
      tabela: string,
    ): Promise<
      Record<string, { alvo: string; atualizar: string; excluir: string }>
    > {
      const [linhas] = (await knex.raw(
        `SELECT k.COLUMN_NAME AS coluna,
                CONCAT(k.REFERENCED_TABLE_NAME, '.', k.REFERENCED_COLUMN_NAME) AS alvo,
                r.UPDATE_RULE AS atualizar, r.DELETE_RULE AS excluir
           FROM information_schema.REFERENTIAL_CONSTRAINTS r
           JOIN information_schema.KEY_COLUMN_USAGE k
             ON k.CONSTRAINT_SCHEMA = r.CONSTRAINT_SCHEMA
            AND k.CONSTRAINT_NAME = r.CONSTRAINT_NAME
            AND k.TABLE_NAME = r.TABLE_NAME
          WHERE r.CONSTRAINT_SCHEMA = DATABASE() AND r.TABLE_NAME = ?`,
        [tabela],
      )) as [
        Array<{
          coluna: string;
          alvo: string;
          atualizar: string;
          excluir: string;
        }>,
        unknown,
      ];

      return Object.fromEntries(
        linhas.map(({ coluna, ...regras }) => [coluna, regras]),
      );
    }

    /** O histórico e as referências das reservas a ele, para restaurar. */
    async function guardarHistorico() {
      return {
        registros: (await knex(TABELA_HISTORICO).select('*')) as object[],
        ciencias: await knex('reservas')
          .whereNotNull('uuid_historico_espaco')
          .select('uuid', 'ciencia_em', 'uuid_historico_espaco'),
      };
    }

    /**
     * Devolve o histórico ao que estava antes do teste (o do seed e o dos
     * outros arquivos), sem os registros iniciais gravados aqui, e as
     * reservas às referências que tinham.
     */
    async function restaurarHistorico(
      guardado: Awaited<ReturnType<typeof guardarHistorico>>,
    ): Promise<void> {
      await knex('reservas')
        .whereNotNull('uuid_historico_espaco')
        .update({ ciencia_em: null, uuid_historico_espaco: null });
      await knex(TABELA_HISTORICO).del();
      if (guardado.registros.length > 0) {
        await knex(TABELA_HISTORICO).insert(guardado.registros);
      }
      for (const { uuid, ...ciencia } of guardado.ciencias) {
        await knex('reservas').where({ uuid }).update(ciencia);
      }
    }

    it('existe a migration', () => {
      expect(migracaoDoHistorico()).toBeDefined();
    });

    it('colunas, tipos, nulos e padrões do design D1, com o id em auto incremento', async () => {
      expect(await colunas(TABELA_HISTORICO)).toEqual(COLUNAS_HISTORICO);

      const [extra] = (await knex.raw(
        `SELECT EXTRA AS extra FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'id'`,
        [TABELA_HISTORICO],
      )) as [Array<{ extra: string }>, unknown];
      expect(extra[0].extra).toBe('auto_increment');
    });

    it('chave primária id, uuid único, índice (uuid_espaco, id) e FKs RESTRICT para condominios e espacos', async () => {
      const lista = await indices(TABELA_HISTORICO);
      expect(lista.PRIMARY).toEqual({ unico: true, colunas: ['id'] });
      expect(Object.values(lista)).toContainEqual({
        unico: true,
        colunas: ['uuid'],
      });
      expect(Object.values(lista)).toContainEqual({
        unico: false,
        colunas: ['uuid_espaco', 'id'],
      });

      const restrita = { atualizar: 'RESTRICT', excluir: 'RESTRICT' };
      expect(await regrasDasFks(TABELA_HISTORICO)).toEqual({
        uuid_condominio: { alvo: 'condominios.uuid', ...restrita },
        uuid_espaco: { alvo: 'espacos.uuid', ...restrita },
      });
    });

    it('Espaço que já existia: num banco com espaços gravados pela API 1.5.0, cada espaço ganha um registro inicial com a taxa, o prazo e os termos (inteiros) daquele momento; o down remove a tabela', async () => {
      const nome = migracaoDoHistorico();
      const condominio = await inserirCondominio('historico');
      const guardado = await guardarHistorico();

      // As colunas da ciência têm FK para o histórico: saem antes, como no
      // `migrate:rollback` do lote do deploy.
      await knex.migrate.down({ name: migracaoDaCiencia() });
      await knex.migrate.down({ name: nome });
      expect(await existe(TABELA_HISTORICO)).toBe(false);
      expect(await registrada(nome)).toBe(false);

      // Espaços gravados pela API 1.5.0, que não conhece o histórico.
      const salao = await inserirEspaco(
        condominio,
        'Salão antes do histórico',
        {
          taxa_valor: 273,
          prazo_cancelamento_sem_taxa_dias: 21,
          termos_uso: TERMOS_LONGOS,
        },
      );
      const quadra = await inserirEspaco(
        condominio,
        'Quadra antes do histórico',
      );

      try {
        await knex.migrate.latest();

        expect(await registrada(nome)).toBe(true);
        expect(await registrosDe(salao)).toEqual([
          {
            uuid: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
            uuid_condominio: condominio,
            uuid_espaco: salao,
            taxa_valor: '273.00',
            prazo_cancelamento_sem_taxa_dias: 21,
            termos_uso: TERMOS_LONGOS,
            created_by: AUTORIA_REGISTRO_INICIAL,
          },
        ]);
        expect(await registrosDe(quadra)).toEqual([
          {
            uuid: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
            uuid_condominio: condominio,
            uuid_espaco: quadra,
            taxa_valor: null,
            prazo_cancelamento_sem_taxa_dias: null,
            termos_uso: null,
            created_by: AUTORIA_REGISTRO_INICIAL,
          },
        ]);

        // Todos os espaços do banco (os do seed inclusive): um registro cada.
        const porEspaco = await registrosPorEspaco();
        expect(Object.values(porEspaco).length).toBeGreaterThan(2);
        expect(porEspaco).toEqual(
          Object.fromEntries(Object.keys(porEspaco).map((uuid) => [uuid, 1])),
        );
      } finally {
        await restaurarHistorico(guardado);
      }
    });

    it('rodar de novo não duplica: com a tabela já criada, parte dos registros iniciais gravada e a migration sem registro, o latest grava só os que faltam', async () => {
      const nome = migracaoDoHistorico();
      const condominio = await inserirCondominio('historico_retomada');
      const guardado = await guardarHistorico();

      const comRegistro = await inserirEspaco(condominio, 'Salão da retomada', {
        taxa_valor: 150,
      });
      const semRegistro = await inserirEspaco(condominio, 'Quadra da retomada');
      // Estado de uma execução que caiu no meio do registro inicial.
      const uuidJaGravado = randomUUID();
      await knex(TABELA_HISTORICO).insert({
        uuid: uuidJaGravado,
        uuid_condominio: condominio,
        uuid_espaco: comRegistro,
        taxa_valor: 150,
        created_by: AUTORIA_REGISTRO_INICIAL,
      });
      await knex('knex_migrations').where({ name: nome }).del();
      const antes = await registrosPorEspaco();

      try {
        await knex.migrate.latest();

        expect(await registrada(nome)).toBe(true);
        expect(await registrosPorEspaco()).toEqual(comUmAoMenos(antes));
        expect(await registrosDe(comRegistro)).toMatchObject([
          { uuid: uuidJaGravado, taxa_valor: '150.00' },
        ]);
        expect(await registrosDe(semRegistro)).toMatchObject([
          { taxa_valor: null, created_by: AUTORIA_REGISTRO_INICIAL },
        ]);

        // E de novo, com tudo gravado: nada muda.
        const depois = await registrosPorEspaco();
        await knex('knex_migrations').where({ name: nome }).del();
        await knex.migrate.latest();
        expect(await registrosPorEspaco()).toEqual(depois);
      } finally {
        await restaurarHistorico(guardado);
      }
    });
  });

  /**
   * `reservas.ciencia_em` e `reservas.uuid_historico_espaco` (change
   * `ciencia-da-taxa-na-reserva`, card #308, tarefa 2.3, design D4): o
   * instante da ciência da taxa e o registro do histórico do espaço que
   * estava valendo, com FK RESTRICT para `espaco_historico_informacoes.uuid`.
   * Aditivas: nulas nas reservas que já existem e nas gravadas pela API
   * 1.5.0; idempotentes, como as migrations da F1.
   */
  describe('ciencia_em e uuid_historico_espaco (ciência da taxa)', () => {
    const NOMES_DAS_COLUNAS = Object.keys(COLUNAS_CIENCIA);

    /** As colunas da ciência que existem hoje em `reservas`. */
    const colunasDaCiencia = async () => {
      const todas = await colunas('reservas');
      return Object.fromEntries(
        Object.entries(todas).filter(([coluna]) =>
          NOMES_DAS_COLUNAS.includes(coluna),
        ),
      );
    };

    /** Regras da FK de `uuid_historico_espaco`, ou `undefined` sem ela. */
    async function fkDaCiencia(): Promise<
      { alvo: string; atualizar: string; excluir: string } | undefined
    > {
      const [linhas] = (await knex.raw(
        `SELECT CONCAT(k.REFERENCED_TABLE_NAME, '.', k.REFERENCED_COLUMN_NAME) AS alvo,
                r.UPDATE_RULE AS atualizar, r.DELETE_RULE AS excluir
           FROM information_schema.REFERENTIAL_CONSTRAINTS r
           JOIN information_schema.KEY_COLUMN_USAGE k
             ON k.CONSTRAINT_SCHEMA = r.CONSTRAINT_SCHEMA
            AND k.CONSTRAINT_NAME = r.CONSTRAINT_NAME
            AND k.TABLE_NAME = r.TABLE_NAME
          WHERE r.CONSTRAINT_SCHEMA = DATABASE() AND r.TABLE_NAME = ?
            AND r.CONSTRAINT_NAME = ?`,
        ['reservas', FK_UUID_HISTORICO_ESPACO],
      )) as [
        Array<{ alvo: string; atualizar: string; excluir: string }>,
        unknown,
      ];

      return linhas[0];
    }

    const FK_ESPERADA = {
      alvo: `${TABELA_HISTORICO}.uuid`,
      atualizar: 'RESTRICT',
      excluir: 'RESTRICT',
    };

    const cienciaDa = (uuid: string) =>
      knex('reservas')
        .where({ uuid })
        .first('ciencia_em', 'uuid_historico_espaco');

    /** Reserva gravada como a API 1.5.0 grava, sem as colunas da ciência. */
    async function inserirReservaDa150(
      rotulo: string,
      extra: Record<string, unknown> = {},
    ): Promise<string> {
      const condominio = await inserirCondominio(rotulo);
      const espaco = await inserirEspaco(condominio, `Espaço ${rotulo}`);
      const unidade = await knex('unidades')
        .where({ uuid_condominio: condominioSeed })
        .first<{ uuid: string }>('uuid');
      const usuario = await knex('usuarios')
        .where({ uuid_condominio: condominioSeed })
        .first<{ uuid: string }>('uuid');

      const uuid = randomUUID();
      await knex('reservas').insert({
        uuid,
        uuid_condominio: condominio,
        uuid_espaco: espaco,
        uuid_unidade: unidade.uuid,
        uuid_usuario: usuario.uuid,
        data: '2031-03-11',
        hora_inicio: '08:00',
        hora_fim: '09:00',
        status: 'confirmada',
        ...extra,
        created_by: 'e2e-migracao',
        updated_by: 'e2e-migracao',
      });
      return uuid;
    }

    it('existe a migration', () => {
      expect(migracaoDaCiencia()).toBeDefined();
    });

    it('TIMESTAMP e VARCHAR(36), nulas e sem padrão, logo depois de registrada_por, com FK RESTRICT para espaco_historico_informacoes.uuid', async () => {
      expect(await colunasDaCiencia()).toEqual(COLUNAS_CIENCIA);

      const ordem = Object.keys(await colunas('reservas'));
      const depoisDeQuemRegistrou = ordem.indexOf('registrada_por');
      expect(
        ordem.slice(depoisDeQuemRegistrou, depoisDeQuemRegistrou + 3),
      ).toEqual(['registrada_por', 'ciencia_em', 'uuid_historico_espaco']);
      expect(await fkDaCiencia()).toEqual(FK_ESPERADA);
    });

    it('a FK recusa um registro de histórico que não existe', async () => {
      await expect(
        inserirReservaDa150('ciencia_fk', {
          ciencia_em: new Date(),
          uuid_historico_espaco: randomUUID(),
        }),
      ).rejects.toMatchObject({ code: 'ER_NO_REFERENCED_ROW_2' });
    });

    it('a reserva que já existia e o INSERT da API 1.5.0 ficam com a ciência nula; o down remove a FK e as colunas, e o latest as recria', async () => {
      const nome = migracaoDaCiencia();

      await knex.migrate.down({ name: nome });
      expect(await colunasDaCiencia()).toEqual({});
      expect(await fkDaCiencia()).toBeUndefined();
      expect(await registrada(nome)).toBe(false);

      // Reserva gravada pela API 1.5.0, que não conhece as colunas.
      const antes = await inserirReservaDa150('ciencia_antes');

      await knex.migrate.latest();

      expect(await registrada(nome)).toBe(true);
      expect(await colunasDaCiencia()).toEqual(COLUNAS_CIENCIA);
      expect(await fkDaCiencia()).toEqual(FK_ESPERADA);
      const nula = { ciencia_em: null, uuid_historico_espaco: null };
      expect(await cienciaDa(antes)).toEqual(nula);

      // A 1.5.0 continua no ar durante o deploy: o INSERT dela, sem as
      // colunas, grava nulo nelas.
      const depois = await inserirReservaDa150('ciencia_depois');
      expect(await cienciaDa(depois)).toEqual(nula);
    });

    it('retomada: com as colunas já criadas e sem a FK, o latest cria só a FK', async () => {
      const nome = migracaoDaCiencia();
      // Estado de uma execução que caiu entre as colunas e a FK.
      await knex.schema.alterTable('reservas', (table) => {
        table.dropForeign(['uuid_historico_espaco'], FK_UUID_HISTORICO_ESPACO);
      });
      await knex('knex_migrations').where({ name: nome }).del();

      await knex.migrate.latest();

      expect(await fkDaCiencia()).toEqual(FK_ESPERADA);
      expect(await colunasDaCiencia()).toEqual(COLUNAS_CIENCIA);
      expect(await registrada(nome)).toBe(true);
    });

    it('retomada: com só ciencia_em criada, o latest cria a outra coluna e a FK', async () => {
      const nome = migracaoDaCiencia();
      await knex.schema.alterTable('reservas', (table) => {
        table.dropForeign(['uuid_historico_espaco'], FK_UUID_HISTORICO_ESPACO);
      });
      await knex.schema.alterTable('reservas', (table) => {
        table.dropColumn('uuid_historico_espaco');
      });
      await knex('knex_migrations').where({ name: nome }).del();

      await knex.migrate.latest();

      expect(await colunasDaCiencia()).toEqual(COLUNAS_CIENCIA);
      expect(await fkDaCiencia()).toEqual(FK_ESPERADA);
      expect(await registrada(nome)).toBe(true);
    });

    it('rollback interrompido: sem a FK, o down remove as colunas sem falhar', async () => {
      const nome = migracaoDaCiencia();
      await knex.schema.alterTable('reservas', (table) => {
        table.dropForeign(['uuid_historico_espaco'], FK_UUID_HISTORICO_ESPACO);
      });

      await knex.migrate.down({ name: nome });
      expect(await colunasDaCiencia()).toEqual({});
      expect(await registrada(nome)).toBe(false);

      await knex.migrate.latest();
      expect(await colunasDaCiencia()).toEqual(COLUNAS_CIENCIA);
      expect(await fkDaCiencia()).toEqual(FK_ESPERADA);
    });
  });
});
