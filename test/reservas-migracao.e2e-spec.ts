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
  ): Promise<string> {
    const uuid = randomUUID();
    await knex('espacos').insert({
      uuid,
      uuid_condominio: uuidCondominio,
      nome,
      modo: 'livre',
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
      });
    });
  });

  it('down de cada migration, do fim para o começo, remove a tabela dela; latest as recria', async () => {
    const tabelas = Object.keys(SUFIXOS_DAS_TABELAS) as TabelaNova[];

    // As tabelas desta change criadas depois destas (reservas, na tarefa
    // 3.1) dependem delas: o `down` começa pela última migration aplicada.
    const aplicadas = (await knex('knex_migrations').pluck('name')) as string[];
    const daChange = aplicadas
      .filter((nome) =>
        /_create_(espacos|espaco_bloqueios|reservas)_table\.ts$/.test(nome),
      )
      .sort()
      .reverse();

    // O seed cria os espaços iniciais no condomínio do seed (tarefa 5.2): as
    // linhas voltam depois do `latest`, como o globalSetup as entregou.
    const linhas = {
      espacos: await knex('espacos').select('*'),
      espaco_bloqueios: await knex('espaco_bloqueios').select('*'),
      reservas: await knex('reservas').select('*'),
    };

    for (const nome of daChange) {
      await knex.migrate.down({ name: nome });
    }
    for (const tabela of tabelas) {
      expect({ tabela, existe: await existe(tabela) }).toEqual({
        tabela,
        existe: false,
      });
    }

    await knex.migrate.latest();
    for (const tabela of tabelas) {
      expect({ tabela, existe: await existe(tabela) }).toEqual({
        tabela,
        existe: true,
      });
    }

    for (const [tabela, doBanco] of Object.entries(linhas)) {
      if (doBanco.length > 0) {
        await knex(tabela).insert(doBanco);
      }
    }
  });
});
