import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { Knex } from 'knex';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { KNEX_CONNECTION } from '../src/database/database.constants';
import {
  criarFixtureDoisCondominios,
  FixtureDoisCondominios,
  removerFixtureDoisCondominios,
} from './utils/e2e-dois-condominios';

interface UsuarioListado {
  uuid: string;
  perfil: string;
  uuid_condominio: string | null;
}

/**
 * Filtro `uuid_condominio` de `GET /usuarios`, só para o `super` (spec
 * `administradores-por-condominio`, change `admins-e-moradores-por-condominio`,
 * card #259, decisão 8 do design): a aba "Administradores" da Plataforma. Para
 * os demais perfis o escopo continua o próprio condomínio e o filtro é
 * ignorado; sem o filtro, a resposta é a de antes.
 */
describe('GET /usuarios?uuid_condominio= (card #259, e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let fx: FixtureDoisCondominios;

  const listar = async (token: string, query: Record<string, string> = {}) => {
    const res = await request(app.getHttpServer())
      .get('/usuarios')
      .query(query)
      .set('Authorization', `Bearer ${token}`);
    return res;
  };

  const uuids = (lista: UsuarioListado[]) => lista.map((u) => u.uuid).sort();

  /** Usuários não excluídos do condomínio, como o banco os tem. */
  const doBanco = (uuidCondominio: string) =>
    knex('usuarios')
      .where({ uuid_condominio: uuidCondominio })
      .whereNull('deleted_at')
      .pluck('uuid')
      .then((lista: string[]) => lista.sort());

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();

    knex = app.get<Knex>(KNEX_CONNECTION);
    fx = await criarFixtureDoisCondominios(
      knex,
      app.get(JwtService),
      app.get(ConfigService),
    );
  });

  afterAll(async () => {
    // `fx` fica indefinido se a criação falhou (ela já desfaz o que inseriu).
    if (fx) {
      await removerFixtureDoisCondominios(knex, fx);
    }
    await app.close();
    await knex.destroy();
  });

  it('Super filtra por condomínio: recebe só os usuários do condomínio B, todos eles', async () => {
    const res = await listar(fx.tokens.super, {
      uuid_condominio: fx.condominioB.uuid,
    });

    expect(res.status).toBe(200);
    const lista = res.body as UsuarioListado[];
    expect(lista.every((u) => u.uuid_condominio === fx.condominioB.uuid)).toBe(
      true,
    );
    expect(uuids(lista)).toEqual(await doBanco(fx.condominioB.uuid));
    // A aba "Administradores" filtra o perfil no cliente.
    expect(
      lista.filter((u) => u.perfil === 'admin').map((u) => u.uuid),
    ).toEqual([fx.b.admin.uuid]);
  });

  it('super filtra pelo condomínio A: só os do A', async () => {
    const res = await listar(fx.tokens.super, {
      uuid_condominio: fx.condominioA.uuid,
    });

    expect(res.status).toBe(200);
    expect(uuids(res.body as UsuarioListado[])).toEqual(
      await doBanco(fx.condominioA.uuid),
    );
  });

  it('super com condomínio sem usuários: lista vazia', async () => {
    const res = await listar(fx.tokens.super, {
      uuid_condominio: '00000000-0000-4000-8000-000000000259',
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('sem o filtro, a resposta do super é a de antes: os dois condomínios e os usuários sem condomínio', async () => {
    const res = await listar(fx.tokens.super);

    expect(res.status).toBe(200);
    const condominios = new Set(
      (res.body as UsuarioListado[]).map((u) => u.uuid_condominio),
    );
    expect(condominios.has(fx.condominioA.uuid)).toBe(true);
    expect(condominios.has(fx.condominioB.uuid)).toBe(true);
    expect(condominios.has(null)).toBe(true);
  });

  it.each([
    [
      'A, com o filtro do B',
      () => fx.tokens.adminA,
      () => fx.condominioB.uuid,
      () => fx.condominioA.uuid,
    ],
    [
      'B, com o filtro do A',
      () => fx.tokens.adminB,
      () => fx.condominioA.uuid,
      () => fx.condominioB.uuid,
    ],
  ])(
    'Admin tenta filtrar outro condomínio (%s): recebe só os do próprio, igual à resposta sem o filtro',
    async (_rotulo, token, filtro, proprio) => {
      const comFiltro = await listar(token(), { uuid_condominio: filtro() });
      const semFiltro = await listar(token());

      expect(comFiltro.status).toBe(200);
      const lista = comFiltro.body as UsuarioListado[];
      expect(lista.length).toBeGreaterThan(0);
      expect(lista.every((u) => u.uuid_condominio === proprio())).toBe(true);
      expect(uuids(lista)).toEqual(uuids(semFiltro.body as UsuarioListado[]));
    },
  );

  it('uuid_condominio inválido: 400 com a mensagem dos outros UUIDs', async () => {
    const res = await listar(fx.tokens.super, { uuid_condominio: 'xyz' });

    expect(res.status).toBe(400);
    expect((res.body as { message: string }).message).toBe(
      'Informe um UUID válido.',
    );
  });

  it('outros parâmetros continuam ignorados, como antes (sem 400 para clientes antigos)', async () => {
    const res = await listar(fx.tokens.adminB, { _: '1733500000000' });

    expect(res.status).toBe(200);
  });
});
