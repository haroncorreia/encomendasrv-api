import { randomUUID } from 'crypto';
import { readdirSync } from 'fs';
import { join } from 'path';
import knexFactory, { Knex } from 'knex';
import { assertBancoDeTeste } from '../src/common/database/assert-banco-de-teste.util';

const DIRETORIO_MIGRATIONS = './src/database/migrations';
const SUFIXO_MIGRACAO = '_alter_usuarios_add_senha_provisoria.ts';
const TABELA = 'usuarios';

/** Admin do seed: o condomínio dele é o Recanto Verde. */
const SEED_ADMIN_EMAIL = 'admin@cfrecantoverde.com.br';

/** `created_by` dos usuários do seed (`02_seed_usuarios_*`). */
const CRIADO_PELO_SEED = 'seed';

interface ColunaNoBanco {
  nome: string;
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
 * Colunas da senha provisória em `usuarios` (change
 * `admins-e-moradores-por-condominio`, card #259, tarefa 1.1): aditivas, com o
 * padrão que mantém todo usuário existente como está, e com `down` que as
 * remove.
 */
describe('Usuarios: migration das colunas de senha provisória (e2e)', () => {
  let knex: Knex;
  const usuariosCriados: string[] = [];

  async function colunasNovas(): Promise<Record<string, ColunaNoBanco>> {
    const [linhas] = (await knex.raw(
      `SELECT COLUMN_NAME AS nome, COLUMN_TYPE AS tipo, IS_NULLABLE AS nula,
              COLUMN_DEFAULT AS padrao
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?
          AND COLUMN_NAME IN ('deve_trocar_senha', 'senha_provisoria_expira_em')`,
      [TABELA],
    )) as [ColunaNoBanco[], unknown];

    return Object.fromEntries(linhas.map((linha) => [linha.nome, linha]));
  }

  beforeAll(() => {
    assertBancoDeTeste(process.env, 'e2e da migration de senha provisória');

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
      if (usuariosCriados.length > 0) {
        await knex(TABELA).whereIn('uuid', usuariosCriados).del();
      }
      await knex.destroy();
    }
  });

  it('existe a migration desta change', () => {
    expect(nomeDaMigracao()).toBeDefined();
  });

  it('cria deve_trocar_senha (boolean NOT NULL, padrão false) e senha_provisoria_expira_em (DATETIME nulo)', async () => {
    const colunas = await colunasNovas();

    expect(colunas.deve_trocar_senha).toMatchObject({
      tipo: 'tinyint(1)',
      nula: 'NO',
      padrao: '0',
    });
    expect(colunas.senha_provisoria_expira_em).toMatchObject({
      tipo: 'datetime',
      nula: 'YES',
    });
    expect([null, 'NULL']).toContain(colunas.senha_provisoria_expira_em.padrao);
  });

  it('os usuários que já existiam (os do seed) continuam sem senha provisória', async () => {
    // Só os do seed: as outras suítes criam moradores com a provisória, e a
    // ordem delas não pode mudar o resultado desta.
    const doSeed = await knex(TABELA)
      .where({ created_by: CRIADO_PELO_SEED })
      .pluck('email');
    const comProvisoria = await knex(TABELA)
      .where({ created_by: CRIADO_PELO_SEED })
      .andWhere((qb) => {
        qb.where('deve_trocar_senha', true).orWhereNotNull(
          'senha_provisoria_expira_em',
        );
      })
      .pluck('email');

    expect(doSeed).toContain(SEED_ADMIN_EMAIL);
    expect(comProvisoria).toEqual([]);
  });

  it('o INSERT da API 1.4.7, sem as colunas novas, recebe o padrão', async () => {
    const admin = await knex(TABELA)
      .where({ email: SEED_ADMIN_EMAIL })
      .first<{ uuid_condominio: string }>('uuid_condominio');
    const uuid = randomUUID();
    const sufixo = String(Date.now()).slice(-8);

    await knex(TABELA).insert({
      uuid,
      uuid_condominio: admin.uuid_condominio,
      nome: 'Portaria Da Versao Anterior',
      cpf_cnpj: `555${sufixo}`,
      email: `migracao.provisoria.${sufixo}@teste.com`,
      celular: `555${sufixo}`,
      senha: 'hash-qualquer',
      perfil: 'portaria',
      created_by: 'e2e-migracao',
      updated_by: 'e2e-migracao',
    });
    usuariosCriados.push(uuid);

    const linha = await knex(TABELA).where({ uuid }).first<{
      deve_trocar_senha: number;
      senha_provisoria_expira_em: Date | null;
    }>('deve_trocar_senha', 'senha_provisoria_expira_em');

    expect(linha).toEqual({
      deve_trocar_senha: 0,
      senha_provisoria_expira_em: null,
    });
  });

  it('o down remove as duas colunas e o latest as recria', async () => {
    const nome = migracaoObrigatoria();

    await knex.migrate.down({ name: nome });
    expect(await colunasNovas()).toEqual({});

    await knex.migrate.latest();
    expect(Object.keys(await colunasNovas()).sort()).toEqual([
      'deve_trocar_senha',
      'senha_provisoria_expira_em',
    ]);
  });
});
