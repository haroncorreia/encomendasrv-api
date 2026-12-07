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
  inserirUnidadeFixture,
  inserirUsuarioFixture,
  removerFixtureDoisCondominios,
  tokenDoUsuarioFixture,
} from './utils/e2e-dois-condominios';

const BASE_URL = '/unidades';

interface UnidadeCriada {
  uuid: string;
  uuid_condominio: string;
  unidade: string;
  quadra: string;
  lote: string;
  created_by: string;
  updated_by: string;
  deleted_at: string | null;
}

/**
 * Criação de unidade, uma por vez (spec `cadastro-unidades`, change
 * `admins-e-moradores-por-condominio`, card #259), com a fixture de dois
 * condomínios. O A é o do seed (quadras 01 a 11, com a `0307` e a `0101`); o B
 * nasce sem unidades numéricas e sem cadastro público. Os cenários têm o nome
 * da spec.
 */
describe('POST /unidades: criação de unidade (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let jwtService: JwtService;
  let configService: ConfigService;
  let fx: FixtureDoisCondominios;

  const http = () => request(app.getHttpServer());

  /** `POST /unidades`; registra a unidade criada para o teardown. */
  async function criar(token: string, corpo: object) {
    const res = await http()
      .post(BASE_URL)
      .set('Authorization', `Bearer ${token}`)
      .send(corpo);
    if (res.status === 201) {
      fx.unidadesCriadas.push((res.body as UnidadeCriada).uuid);
    }
    return res;
  }

  const unidadeNoBanco = (uuidCondominio: string, codigo: string) =>
    knex('unidades')
      .where({ uuid_condominio: uuidCondominio, unidade: codigo })
      .first<UnidadeCriada | undefined>();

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
    jwtService = app.get(JwtService);
    configService = app.get(ConfigService);

    fx = await criarFixtureDoisCondominios(knex, jwtService, configService);
  });

  afterAll(async () => {
    // `fx` fica indefinido se a criação falhou (ela já desfaz o que inseriu).
    if (fx) {
      await removerFixtureDoisCondominios(knex, fx);
    }
    await app.close();
    await knex.destroy();
  });

  it('Admin cria unidade no próprio condomínio: quadra 3 e lote 7 viram a 0307 do condomínio do admin, com autoria e auditoria', async () => {
    const res = await criar(fx.tokens.adminB, { quadra: '3', lote: '7' });

    expect(res.status).toBe(201);
    const criada = res.body as UnidadeCriada;
    expect(criada).toMatchObject({
      uuid_condominio: fx.condominioB.uuid,
      unidade: '0307',
      quadra: '03',
      lote: '07',
      created_by: fx.b.admin.email,
      updated_by: fx.b.admin.email,
      deleted_at: null,
    });
    expect(await unidadeNoBanco(fx.condominioB.uuid, '0307')).toMatchObject({
      uuid: criada.uuid,
      quadra: '03',
      lote: '07',
    });

    const auditoria = await knex('auditoria')
      .where({ method: 'POST', route: BASE_URL, user_mail: fx.b.admin.email })
      .whereRaw('description LIKE ?', [`%${criada.uuid}%`])
      .first<{ description: string } | undefined>('description');
    expect(auditoria?.description).toBe(
      `Unidade '0307' criada. (uuid: ${criada.uuid})`,
    );
  });

  it('a unidade criada é lida e listada pelo próprio condomínio, e não pelo outro', async () => {
    const res = await criar(fx.tokens.adminB, { quadra: 87, lote: 1 });
    expect(res.status).toBe(201);
    const criada = res.body as UnidadeCriada;

    await http()
      .get(`${BASE_URL}/${criada.uuid}`)
      .set('Authorization', `Bearer ${fx.tokens.adminB}`)
      .expect(200);
    await http()
      .get(`${BASE_URL}/${criada.uuid}`)
      .set('Authorization', `Bearer ${fx.tokens.adminA}`)
      .expect(403);

    const filtro = await http()
      .get(`${BASE_URL}/filter`)
      .query({ unidade: '8701' })
      .set('Authorization', `Bearer ${fx.tokens.adminA}`)
      .expect(200);
    expect((filtro.body as UnidadeCriada[]).map((u) => u.uuid)).not.toContain(
      criada.uuid,
    );
  });

  it('Admin tenta criar em outro condomínio: 403 e nada é criado', async () => {
    const res = await criar(fx.tokens.adminA, {
      quadra: '87',
      lote: '20',
      uuid_condominio: fx.condominioB.uuid,
    });

    expect(res.status).toBe(403);
    expect((res.body as { message: string }).message).toBe(
      'Seu perfil não possui permissão para criar unidades em outro condomínio.',
    );
    expect(await unidadeNoBanco(fx.condominioB.uuid, '8720')).toBeUndefined();
    expect(await unidadeNoBanco(fx.condominioA.uuid, '8720')).toBeUndefined();
  });

  it('admin sem condomínio: 403 e nada é criado', async () => {
    const adminSem = await inserirUsuarioFixture(knex, fx, {
      perfil: 'admin',
      condominio: null,
      aprovado: true,
      rotulo: 'adminsemunid',
    });

    const res = await criar(
      tokenDoUsuarioFixture(jwtService, configService, adminSem),
      { quadra: '87', lote: '21' },
    );

    expect(res.status).toBe(403);
    expect(
      await knex('unidades').where({ unidade: '8721' }).first(),
    ).toBeUndefined();
  });

  it('Super cria em condomínio informado: a unidade é criada no condomínio B', async () => {
    const res = await criar(fx.tokens.super, {
      quadra: '87',
      lote: '3',
      uuid_condominio: fx.condominioB.uuid,
    });

    expect(res.status).toBe(201);
    expect(res.body as UnidadeCriada).toMatchObject({
      uuid_condominio: fx.condominioB.uuid,
      unidade: '8703',
    });
  });

  it('super sem uuid_condominio, com dois condomínios: 400 e nada é criado', async () => {
    const res = await criar(fx.tokens.super, { quadra: '87', lote: '22' });

    expect(res.status).toBe(400);
    expect((res.body as { message: string }).message).toBe(
      'Informe o condomínio (uuid_condominio).',
    );
    expect(
      await knex('unidades').where({ unidade: '8722' }).first(),
    ).toBeUndefined();
  });

  it('Código repetido no mesmo condomínio: 409 (a 0307 do seed no A)', async () => {
    const antes = await knex('unidades')
      .where({ uuid_condominio: fx.condominioA.uuid, unidade: '0307' })
      .count({ total: '*' });

    const res = await criar(fx.tokens.adminA, { quadra: '03', lote: '7' });

    expect(res.status).toBe(409);
    expect((res.body as { message: string }).message).toBe(
      "A unidade '0307' já existe neste condomínio.",
    );
    expect(
      await knex('unidades')
        .where({ uuid_condominio: fx.condominioA.uuid, unidade: '0307' })
        .count({ total: '*' }),
    ).toEqual(antes);
  });

  it('código de unidade excluída no mesmo condomínio: 409 orientando a restauração', async () => {
    await inserirUnidadeFixture(knex, fx, {
      condominio: fx.condominioB,
      codigo: '8704',
      excluida: true,
    });

    const res = await criar(fx.tokens.adminB, { quadra: '87', lote: '4' });

    expect(res.status).toBe(409);
    expect((res.body as { message: string }).message).toBe(
      "A unidade '8704' já existe neste condomínio, mas está excluída. Restaure-a em vez de cadastrá-la de novo.",
    );
  });

  it('Mesmo código em outro condomínio: a 0101 do A é criada também no B', async () => {
    const res = await criar(fx.tokens.super, {
      quadra: '1',
      lote: '1',
      uuid_condominio: fx.condominioB.uuid,
    });

    expect(res.status).toBe(201);
    expect(await unidadeNoBanco(fx.condominioA.uuid, '0101')).toBeDefined();
    expect(await unidadeNoBanco(fx.condominioB.uuid, '0101')).toMatchObject({
      uuid: (res.body as UnidadeCriada).uuid,
    });
  });

  it.each([
    ['portaria', () => fx.tokens.portariaA],
    ['portaria de B', () => fx.tokens.portariaB],
    ['morador', () => fx.tokens.moradorA],
  ])(
    'Portaria não cria unidade (%s): 403 e nada é criado',
    async (_perfil, token) => {
      const res = await criar(token(), { quadra: '87', lote: '23' });

      expect(res.status).toBe(403);
      expect(
        await knex('unidades').where({ unidade: '8723' }).first(),
      ).toBeUndefined();
    },
  );

  it('sem autenticação: 401', async () => {
    await http().post(BASE_URL).send({ quadra: '87', lote: '24' }).expect(401);
  });

  it('corpo inválido: 400 com a mensagem da validação e nada é criado', async () => {
    const res = await criar(fx.tokens.adminB, { quadra: '123', lote: 'x' });

    expect(res.status).toBe(400);
    expect((res.body as { message: string[] }).message).toEqual(
      expect.arrayContaining([
        'A quadra deve ter 1 ou 2 dígitos.',
        'O lote deve ter 1 ou 2 dígitos.',
      ]),
    );
  });
});
