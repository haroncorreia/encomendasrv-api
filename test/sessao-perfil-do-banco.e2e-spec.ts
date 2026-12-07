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
  inserirUsuarioFixture,
  removerFixtureDoisCondominios,
  tokenDoUsuarioFixture,
  UsuarioFixture,
} from './utils/e2e-dois-condominios';

/**
 * Perfil efetivo é o perfil atual do banco (spec `validacao-sessao-jwt`, change
 * `admins-e-moradores-por-condominio`, card #259, que fecha o #222): uma troca
 * de perfil vale na requisição seguinte, sem esperar o token expirar.
 */
describe('Sessão: perfil efetivo é o do banco (#222, e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let jwtService: JwtService;
  let configService: ConfigService;
  let fx: FixtureDoisCondominios;
  let superReal: UsuarioFixture;

  const http = () => request(app.getHttpServer());
  const token = (usuario: UsuarioFixture) =>
    tokenDoUsuarioFixture(jwtService, configService, usuario);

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
    superReal = await inserirUsuarioFixture(knex, fx, {
      perfil: 'super',
      condominio: null,
      aprovado: true,
      rotulo: 'super222',
    });
  });

  afterAll(async () => {
    // `fx` fica indefinido se a criação falhou (ela já desfaz o que inseriu).
    if (fx) {
      await removerFixtureDoisCondominios(knex, fx);
    }
    await app.close();
    await knex.destroy();
  });

  it('Admin rebaixado perde o acesso na hora: a requisição seguinte a uma rota só de admin recebe 403', async () => {
    const admin = await inserirUsuarioFixture(knex, fx, {
      perfil: 'admin',
      condominio: fx.condominioB,
      aprovado: true,
      rotulo: 'rebaixado222',
    });
    const sessaoDoAdmin = token(admin);

    await http()
      .get('/usuarios')
      .set('Authorization', `Bearer ${sessaoDoAdmin}`)
      .expect(200);

    await http()
      .patch(`/usuarios/${admin.uuid}/update-role`)
      .set('Authorization', `Bearer ${token(superReal)}`)
      .send({ perfil: 'portaria' })
      .expect(200);

    const res = await http()
      .get('/usuarios')
      .set('Authorization', `Bearer ${sessaoDoAdmin}`)
      .expect(403);

    expect((res.body as { message: string }).message).toBe(
      'Recurso não permitido para o seu perfil de usuário.',
    );
  });

  it('portaria promovida a admin ganha o acesso de admin na mesma sessão', async () => {
    const portaria = await inserirUsuarioFixture(knex, fx, {
      perfil: 'portaria',
      condominio: fx.condominioB,
      aprovado: true,
      rotulo: 'promovida222',
    });
    const sessaoDaPortaria = token(portaria);

    await http()
      .get('/usuarios')
      .set('Authorization', `Bearer ${sessaoDaPortaria}`)
      .expect(403);

    await knex('usuarios')
      .where({ uuid: portaria.uuid })
      .update({ perfil: 'admin' });

    await http()
      .get('/usuarios')
      .set('Authorization', `Bearer ${sessaoDaPortaria}`)
      .expect(200);
  });

  it('token forjado com perfil super para quem é admin no banco não ganha o escopo global', async () => {
    const admin = await inserirUsuarioFixture(knex, fx, {
      perfil: 'admin',
      condominio: fx.condominioA,
      aprovado: true,
      rotulo: 'tokensuper222',
    });
    const tokenSuperDeAdmin = tokenDoUsuarioFixture(jwtService, configService, {
      ...admin,
      perfil: 'super',
    });

    const res = await http()
      .get('/usuarios')
      .set('Authorization', `Bearer ${tokenSuperDeAdmin}`)
      .expect(200);
    const condominios = new Set(
      (res.body as Array<{ uuid_condominio: string | null }>).map(
        (u) => u.uuid_condominio,
      ),
    );

    expect([...condominios]).toEqual([fx.condominioA.uuid]);
  });

  it('GET /authenticate/validate-token devolve o perfil do banco', async () => {
    const admin = await inserirUsuarioFixture(knex, fx, {
      perfil: 'admin',
      condominio: fx.condominioB,
      aprovado: true,
      rotulo: 'validate222',
    });
    const sessao = token(admin);

    await knex('usuarios')
      .where({ uuid: admin.uuid })
      .update({ perfil: 'morador' });

    const res = await http()
      .get('/authenticate/validate-token')
      .set('Authorization', `Bearer ${sessao}`)
      .expect(200);

    expect((res.body as { usuario: { perfil: string } }).usuario.perfil).toBe(
      'morador',
    );
  });
});
