import { randomUUID } from 'crypto';
import { readdirSync } from 'fs';
import { join } from 'path';
import knexFactory, { Knex } from 'knex';
import { assertBancoDeTeste } from '../src/common/database/assert-banco-de-teste.util';

const DIRETORIO_MIGRATIONS = './src/database/migrations';
const SUFIXO_MIGRACAO = '_alter_condominios_add_fuso_horario.ts';
const TABELA = 'condominios';
const FUSO_PADRAO = 'America/Rio_Branco';

interface ColunaNoBanco {
  tipo: string;
  nula: string;
  padrao: string | null;
}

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

/**
 * Fuso horário do condomínio (change `reservas-de-espacos`, tarefa 1.2, spec
 * `gestao-condominios`): coluna aditiva `fuso_horario`, VARCHAR(64) NOT NULL
 * com padrão `America/Rio_Branco`, para os condomínios que já existem e para
 * o INSERT da API 1.4.8, que não a envia. O `down` a remove.
 */
describe('Condomínios: migration do fuso horário (e2e)', () => {
  let knex: Knex;
  const condominiosCriados: string[] = [];

  async function coluna(): Promise<ColunaNoBanco | undefined> {
    const [linhas] = (await knex.raw(
      `SELECT COLUMN_TYPE AS tipo, IS_NULLABLE AS nula, COLUMN_DEFAULT AS padrao
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?
          AND COLUMN_NAME = 'fuso_horario'`,
      [TABELA],
    )) as [ColunaNoBanco[], unknown];

    return linhas[0];
  }

  /** Condomínio gravado como a API 1.4.8 grava: sem `fuso_horario`. */
  async function inserirComoApiAnterior(rotulo: string): Promise<string> {
    const uuid = randomUUID();
    await knex(TABELA).insert({
      uuid,
      nome: `Fuso e2e ${rotulo}`,
      created_by: 'e2e-migracao',
      updated_by: 'e2e-migracao',
    });
    condominiosCriados.push(uuid);
    return uuid;
  }

  beforeAll(() => {
    assertBancoDeTeste(process.env, 'e2e da migration de fuso horário');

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
  });

  afterAll(async () => {
    try {
      // Garante o schema atual para os próximos arquivos, mesmo se algo falhou
      // entre o `down` e o `latest`.
      await knex.migrate.latest();
    } finally {
      if (condominiosCriados.length > 0) {
        await knex(TABELA).whereIn('uuid', condominiosCriados).del();
      }
      await knex.destroy();
    }
  });

  it('existe a migration desta change', () => {
    expect(nomeDaMigracao()).toBeDefined();
  });

  it('cria fuso_horario VARCHAR(64) NOT NULL com padrão America/Rio_Branco', async () => {
    expect(await coluna()).toEqual({
      tipo: 'varchar(64)',
      nula: 'NO',
      // O MariaDB devolve o padrão de texto entre aspas.
      padrao: `'${FUSO_PADRAO}'`,
    });
  });

  it('o condomínio do seed (já existente) fica com America/Rio_Branco', async () => {
    const fusos = await knex(TABELA)
      .where({ created_by: 'seed' })
      .pluck('fuso_horario');

    expect(fusos.length).toBeGreaterThan(0);
    expect(new Set(fusos)).toEqual(new Set([FUSO_PADRAO]));
  });

  it('o INSERT da API 1.4.8, sem a coluna, recebe o padrão', async () => {
    const uuid = await inserirComoApiAnterior('api148');

    expect(await knex(TABELA).where({ uuid }).first('fuso_horario')).toEqual({
      fuso_horario: FUSO_PADRAO,
    });
  });

  it('o down remove a coluna; um condomínio gravado sem ela recebe o padrão quando o latest a recria', async () => {
    const nome = migracaoObrigatoria();

    await knex.migrate.down({ name: nome });
    expect(await coluna()).toBeUndefined();

    const preExistente = await inserirComoApiAnterior('preexistente');

    await knex.migrate.latest();
    expect(await coluna()).toBeDefined();
    expect(
      await knex(TABELA).where({ uuid: preExistente }).first('fuso_horario'),
    ).toEqual({ fuso_horario: FUSO_PADRAO });
  });
});
