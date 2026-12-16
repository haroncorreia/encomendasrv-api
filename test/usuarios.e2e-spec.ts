import { INestApplication, ValidationPipe } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { Knex } from 'knex';
import { AppModule } from '../src/app.module';
import { KNEX_CONNECTION } from '../src/database/database.constants';
import { garantirSuperE2E, SUPER_E2E } from './utils/e2e-usuarios';

const BASE_URL = '/usuarios';
const AUTH_BASE = '/authenticate';
const SEED_UNIDADE = '0303';
// `super` real (perfil no banco): desde o #222 (card #259) o perfil efetivo
// é o do banco, e o token `super` do admin do seed valeria como `admin`.
const SUPER_EMAIL = SUPER_E2E.email;
const SEEDED_ADMIN_EMAIL = 'admin@cfrecantoverde.com.br';
const SEEDED_PORTARIA_EMAIL = 'portaria@cfrecantoverde.com.br';
const SEEDED_MORADOR_EMAIL = 'pedro@cfrecantoverde.com.br';
const SEEDED_MORADOR_2_EMAIL = 'maria@cfrecantoverde.com.br';

describe('UsuariosModule (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let jwtService: JwtService;
  let configService: ConfigService;
  let superToken: string;
  let adminToken: string;
  let portariaToken: string;
  let moradorToken: string;
  let portariaUuid: string;
  let moradorUuid: string;
  let selfDeletePortariaToken: string;
  let selfDeleteMoradorToken: string;
  let selfDeletePortariaUuid: string;
  let selfDeleteMoradorUuid: string;
  let usuarioCriadoUuid: string;
  let usuarioAdminCriadoUuid: string;
  let usuarioPortariaCriadoAdminUuid: string;
  let hardDeleteTargetUuid: string;
  let roleSuperTargetUuid: string;
  let roleAdminTargetUuid: string;
  let rolePortariaTargetUuid: string;
  let roleMoradorTargetUuid: string;
  let condominioSeedUuid: string;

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

    const [
      superUsuario,
      adminUsuario,
      portariaUsuario,
      moradorUsuario,
      morador2Usuario,
    ] = await Promise.all([
      garantirSuperE2E(knex),
      knex('usuarios')
        .where({ email: SEEDED_ADMIN_EMAIL })
        .whereNull('deleted_at')
        .first('uuid', 'nome', 'email', 'uuid_condominio'),
      knex('usuarios')
        .where({ email: SEEDED_PORTARIA_EMAIL })
        .whereNull('deleted_at')
        .first('uuid', 'nome', 'email'),
      knex('usuarios')
        .where({ email: SEEDED_MORADOR_EMAIL })
        .whereNull('deleted_at')
        .first('uuid', 'nome', 'email'),
      knex('usuarios')
        .where({ email: SEEDED_MORADOR_2_EMAIL })
        .whereNull('deleted_at')
        .first('uuid', 'nome', 'email'),
    ]);

    expect(superUsuario).toBeTruthy();
    expect(adminUsuario).toBeTruthy();
    expect(portariaUsuario).toBeTruthy();
    expect(moradorUsuario).toBeTruthy();
    expect(morador2Usuario).toBeTruthy();

    const buildToken = (
      sub: string,
      nome: string,
      email: string,
      perfil: 'super' | 'admin' | 'portaria' | 'morador',
    ): string =>
      jwtService.sign(
        { sub, nome, email, perfil },
        {
          secret: configService.get<string>('JWT_SECRET'),
          expiresIn: '15m',
        },
      );

    superToken = buildToken(
      superUsuario.uuid,
      superUsuario.nome,
      superUsuario.email,
      'super',
    );
    adminToken = buildToken(
      adminUsuario.uuid as string,
      adminUsuario.nome as string,
      adminUsuario.email as string,
      'admin',
    );
    portariaToken = buildToken(
      portariaUsuario.uuid as string,
      portariaUsuario.nome as string,
      portariaUsuario.email as string,
      'portaria',
    );
    moradorToken = buildToken(
      moradorUsuario.uuid as string,
      moradorUsuario.nome as string,
      moradorUsuario.email as string,
      'morador',
    );

    portariaUuid = portariaUsuario.uuid as string;
    moradorUuid = moradorUsuario.uuid as string;
    condominioSeedUuid = adminUsuario.uuid_condominio as string;

    const selfDeletePortariaRes = await auth(
      superToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Portaria Self Delete',
        email: 'usuarios.portaria.selfdelete@teste.com',
        celular: '11881111911',
        cpf_cnpj: '11881111911',
        senha: 'Senha@123',
        perfil: 'portaria',
        unidade: SEED_UNIDADE,
      }),
    ).expect(201);

    selfDeletePortariaUuid = selfDeletePortariaRes.body.uuid as string;
    selfDeletePortariaToken = buildToken(
      selfDeletePortariaRes.body.uuid as string,
      selfDeletePortariaRes.body.nome as string,
      selfDeletePortariaRes.body.email as string,
      'portaria',
    );

    const selfDeleteMoradorRes = await request(app.getHttpServer())
      .post(`${AUTH_BASE}/sign-up`)
      .send({
        nome: 'Morador Self Delete',
        email: 'usuarios.morador.selfdelete@teste.com',
        celular: '11881111912',
        cpf_cnpj: '11881111912',
        senha: 'Senha@123',
        unidade: SEED_UNIDADE,
      })
      .expect(201);

    selfDeleteMoradorUuid = selfDeleteMoradorRes.body.usuario.uuid as string;
    await auth(
      superToken,
      request(app.getHttpServer()).patch(
        `${BASE_URL}/${selfDeleteMoradorUuid}/aprove-user`,
      ),
    ).expect(200);
    // O sign-up não emite mais token; forja-se o token do morador criado.
    selfDeleteMoradorToken = buildToken(
      selfDeleteMoradorUuid,
      selfDeleteMoradorRes.body.usuario.nome as string,
      selfDeleteMoradorRes.body.usuario.email as string,
      'morador',
    );

    const roleSuperTargetRes = await auth(
      superToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Role Super Target',
        email: 'usuarios.role.super.target@teste.com',
        celular: '11881111901',
        cpf_cnpj: '11881111901',
        senha: 'Senha@123',
        perfil: 'super',
        unidade: SEED_UNIDADE,
      }),
    ).expect(201);

    roleSuperTargetUuid = roleSuperTargetRes.body.uuid as string;

    const roleAdminTargetRes = await auth(
      superToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Role Admin Target',
        email: 'usuarios.role.admin.target@teste.com',
        celular: '11881111902',
        cpf_cnpj: '11881111902',
        senha: 'Senha@123',
        perfil: 'admin',
        unidade: SEED_UNIDADE,
      }),
    ).expect(201);

    roleAdminTargetUuid = roleAdminTargetRes.body.uuid as string;

    const rolePortariaTargetRes = await auth(
      superToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Role Portaria Target',
        email: 'usuarios.role.portaria.target@teste.com',
        celular: '11881111903',
        cpf_cnpj: '11881111903',
        senha: 'Senha@123',
        perfil: 'portaria',
        unidade: SEED_UNIDADE,
      }),
    ).expect(201);

    rolePortariaTargetUuid = rolePortariaTargetRes.body.uuid as string;

    roleMoradorTargetUuid = morador2Usuario.uuid as string;
  });

  const usuariosRevogadosCriados: string[] = [];

  afterAll(async () => {
    if (usuariosRevogadosCriados.length > 0) {
      await knex('notificacoes')
        .whereIn('uuid_usuario', usuariosRevogadosCriados)
        .del();
      await knex('usuarios').whereIn('uuid', usuariosRevogadosCriados).del();
    }
    await app.close();
    await knex.destroy();
  });

  const auth = (token: string, req: request.Test) =>
    req.set('Authorization', `Bearer ${token}`);

  // Testes de criação de usuários com token super

  it('POST /usuarios deve retornar 201 e criar usuário super, com token super', async () => {
    const res = await auth(
      superToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Usuario Super Criado',
        email: 'usuarios.super.criado@teste.com',
        celular: '11990000012',
        cpf_cnpj: '11990000012',
        senha: 'Senha@123',
        perfil: 'super',
        unidade: SEED_UNIDADE,
      }),
    ).expect(201);

    expect(res.body.uuid).toBeDefined();
    expect(res.body.nome).toBe('Usuario Super Criado');
    expect(res.body.perfil).toBe('super');
    expect(res.body.aproved_at).toBeTruthy();
    expect(res.body.aproved_by_uuid_usuario).toBeTruthy();
    expect(res.body.senha).toBeUndefined();

    usuarioCriadoUuid = res.body.uuid as string;
  });

  it('POST /usuarios deve retornar 400 se o nome exceder 120 caracteres', async () => {
    await auth(
      superToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .send({
          nome: `${'A'.repeat(120)} Sobrenome`,
          email: 'usuarios.nome.longo@teste.com',
          celular: '11990000099',
          cpf_cnpj: '11990000099',
          senha: 'Senha@123',
          perfil: 'admin',
          unidade: SEED_UNIDADE,
        }),
    ).expect(400);
  });

  it('POST /usuarios deve retornar 201 e criar usuário admin, com token super', async () => {
    const res = await auth(
      superToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Usuario Admin Criado',
        email: 'usuarios.admin.criado@teste.com',
        celular: '11990000013',
        cpf_cnpj: '11990000013',
        senha: 'Senha@123',
        perfil: 'admin',
        unidade: SEED_UNIDADE,
      }),
    ).expect(201);

    expect(res.body.uuid).toBeDefined();
    expect(res.body.nome).toBe('Usuario Admin Criado');
    expect(res.body.perfil).toBe('admin');
    expect(res.body.senha).toBeUndefined();
  });

  it('POST /usuarios deve retornar 201 e criar usuário portaria, com token super', async () => {
    const res = await auth(
      superToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Usuario Portaria Criado',
        email: 'usuarios.portaria.criado@teste.com',
        celular: '11990000019',
        cpf_cnpj: '11990000019',
        senha: 'Senha@123',
        perfil: 'portaria',
        unidade: SEED_UNIDADE,
      }),
    ).expect(201);

    expect(res.body.uuid).toBeDefined();
    expect(res.body.nome).toBe('Usuario Portaria Criado');
    expect(res.body.perfil).toBe('portaria');
    expect(res.body.senha).toBeUndefined();
  });

  it('POST /usuarios deve retornar 400 se tentar criar usuário morador, com token super', async () => {
    await auth(
      superToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Usuario Morador Criado',
        email: 'usuarios.morador.criado@teste.com',
        celular: '11990000015',
        cpf_cnpj: '11990000015',
        senha: 'Senha@123',
        perfil: 'morador',
        unidade: SEED_UNIDADE,
      }),
    ).expect(400);
  });

  it('POST /usuarios deve retornar 201 e criar usuário admin sem informar unidade, com token super', async () => {
    const res = await auth(
      superToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Admin Sem Unidade',
        email: 'usuarios.admin.semunidade@teste.com',
        celular: '11990000091',
        cpf_cnpj: '11990000091',
        senha: 'Senha@123',
        perfil: 'admin',
      }),
    ).expect(201);

    expect(res.body.uuid).toBeDefined();
    expect(res.body.perfil).toBe('admin');
    // Sem unidade, o funcionário fica no único condomínio da base (card #167).
    expect(res.body.uuid_condominio).toBe(condominioSeedUuid);
    expect(res.body.uuid_unidade).toBeNull();
    expect(res.body.senha).toBeUndefined();
  });

  // Testes de criação de usuários com token admin

  it('POST /usuarios deve retornar 403 se tentar criar usuário super, com token admin', async () => {
    await auth(
      adminToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Usuario Super Criado',
        email: 'usuarios.super1.criado@teste.com',
        celular: '11990100015',
        cpf_cnpj: '11990100015',
        senha: 'Senha@123',
        perfil: 'super',
        unidade: SEED_UNIDADE,
      }),
    ).expect(403);
  });

  it('POST /usuarios deve retornar 201 e criar usuário admin, com token admin', async () => {
    const res = await auth(
      adminToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Usuario Admin Criado 2',
        email: 'usuarios.admin2.criado@teste.com',
        celular: '11990000016',
        cpf_cnpj: '11990000016',
        senha: 'Senha@123',
        perfil: 'admin',
        unidade: SEED_UNIDADE,
      }),
    ).expect(201);

    expect(res.body.uuid).toBeDefined();
    expect(res.body.nome).toBe('Usuario Admin Criado 2');
    expect(res.body.perfil).toBe('admin');
    expect(res.body.senha).toBeUndefined();
    usuarioAdminCriadoUuid = res.body.uuid as string;
  });

  it('POST /usuarios deve retornar 201 e criar usuário portaria, com token admin', async () => {
    const res = await auth(
      adminToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Usuario Portaria Criado',
        email: 'usuarios1.portaria.criado@teste.com',
        celular: '11990000116',
        cpf_cnpj: '11990000116',
        senha: 'Senha@123',
        perfil: 'portaria',
        unidade: SEED_UNIDADE,
      }),
    ).expect(201);

    expect(res.body.uuid).toBeDefined();
    expect(res.body.nome).toBe('Usuario Portaria Criado');
    expect(res.body.perfil).toBe('portaria');
    expect(res.body.senha).toBeUndefined();
    usuarioPortariaCriadoAdminUuid = res.body.uuid as string;
  });

  it('POST /usuarios deve retornar 400 se tentar criar usuário morador, com token admin', async () => {
    await auth(
      adminToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Usuario Morador Admin',
        email: 'usuarios.morador.admin@teste.com',
        celular: '11990000017',
        cpf_cnpj: '11990000017',
        senha: 'Senha@123',
        perfil: 'morador',
        unidade: SEED_UNIDADE,
      }),
    ).expect(400);
  });

  // Testes de criação de usuários com token portaria

  it('POST /usuarios deve retornar 403 se tentar criar usuário super, com token portaria', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Usuario Super Criado',
        email: 'usuarios.super1.criado@teste.com',
        celular: '11990100015',
        cpf_cnpj: '11990100015',
        senha: 'Senha@123',
        perfil: 'super',
      }),
    ).expect(403);
  });

  it('POST /usuarios deve retornar 403 se tentar criar usuário admin, com token portaria', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Usuario Admin Criado',
        email: 'usuarios.admin1.criado@teste.com',
        celular: '11990100015',
        cpf_cnpj: '11990100015',
        senha: 'Senha@123',
        perfil: 'admin',
      }),
    ).expect(403);
  });

  it('POST /usuarios deve retornar 403 se tentar criar usuário portaria, com token portaria', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Usuario Portaria Criado',
        email: 'usuarios.portaria1.criado@teste.com',
        celular: '11990100015',
        cpf_cnpj: '11990100015',
        senha: 'Senha@123',
        perfil: 'portaria',
      }),
    ).expect(403);
  });

  it('POST /usuarios deve retornar 403 se tentar criar usuário morador, com token portaria', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Usuario Morador Criado',
        email: 'usuarios.morador1.criado@teste.com',
        celular: '11990100015',
        cpf_cnpj: '11990100015',
        senha: 'Senha@123',
        perfil: 'morador',
      }),
    ).expect(403);
  });

  // Testes de criação de usuários com token morador

  it('POST /usuarios deve retornar 403 se tentar criar usuário super, com token morador', async () => {
    await auth(
      moradorToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Usuario Super Criado',
        email: 'usuarios.super1.criado@teste.com',
        celular: '11990100015',
        cpf_cnpj: '11990100015',
        senha: 'Senha@123',
        perfil: 'super',
      }),
    ).expect(403);
  });

  it('POST /usuarios deve retornar 403 se tentar criar usuário admin, com token morador', async () => {
    await auth(
      moradorToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Usuario Admin Criado',
        email: 'usuarios.admin1.criado@teste.com',
        celular: '11990100015',
        cpf_cnpj: '11990100015',
        senha: 'Senha@123',
        perfil: 'admin',
      }),
    ).expect(403);
  });

  it('POST /usuarios deve retornar 403 se tentar criar usuário portaria, com token morador', async () => {
    await auth(
      moradorToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Usuario Portaria Criado',
        email: 'usuarios.portaria1.criado@teste.com',
        celular: '11990100015',
        cpf_cnpj: '11990100015',
        senha: 'Senha@123',
        perfil: 'portaria',
      }),
    ).expect(403);
  });

  it('POST /usuarios deve retornar 403 se tentar criar usuário morador, com token morador', async () => {
    await auth(
      moradorToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Usuario Morador Criado',
        email: 'usuarios.morador1.criado@teste.com',
        celular: '11990100015',
        cpf_cnpj: '11990100015',
        senha: 'Senha@123',
        perfil: 'morador',
      }),
    ).expect(403);
  });

  // Rotas GET

  it('GET /usuarios deve retornar 200 e listar usuários não excluídos (sem expor supers para admin)', async () => {
    const res = await auth(
      adminToken,
      request(app.getHttpServer()).get(BASE_URL),
    ).expect(200);

    expect(Array.isArray(res.body)).toBe(true);
    // Usuários super não devem aparecer para admin
    expect(
      res.body.every((u: { perfil: string }) => u.perfil !== 'super'),
    ).toBe(true);
    expect(
      res.body.some((u: { uuid: string }) => u.uuid === usuarioCriadoUuid),
    ).toBe(false);
  });

  it('GET /usuarios deve retornar 200 e incluir usuários super apenas para perfil super', async () => {
    const res = await auth(
      superToken,
      request(app.getHttpServer()).get(BASE_URL),
    ).expect(200);

    expect(Array.isArray(res.body)).toBe(true);
    expect(
      res.body.some((u: { uuid: string }) => u.uuid === usuarioCriadoUuid),
    ).toBe(true);

    const item = res.body.find(
      (u: { uuid: string }) => u.uuid === usuarioCriadoUuid,
    );
    // Super criado por super não pertence a condomínio (card #167).
    expect(item.uuid_condominio).toBeNull();
    expect(item.condominio).toBeNull();
    expect(item.unidade).toBeDefined();
    expect(item.unidade.uuid).toBe(item.uuid_unidade);
    expect(item).toHaveProperty('aproved_at');
    expect(item).toHaveProperty('aproved_by_uuid_usuario');
    expect(item).toHaveProperty('aprovado_por');
    expect(item.senha).toBeUndefined();
  });

  it('GET /usuarios deve retornar 403 para perfil morador', async () => {
    await auth(moradorToken, request(app.getHttpServer()).get(BASE_URL)).expect(
      403,
    );
  });

  it('GET /usuarios deve retornar 403 para perfil portaria', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer()).get(BASE_URL),
    ).expect(403);
  });

  it('GET /usuarios/:id deve retornar 200 com o condomínio e unidade vinculados', async () => {
    // Alvo com condomínio e unidade: o admin criado com unidade. O super
    // criado por super não tem condomínio (card #167).
    const res = await auth(
      superToken,
      request(app.getHttpServer()).get(`${BASE_URL}/${roleAdminTargetUuid}`),
    ).expect(200);

    expect(res.body.uuid).toBe(roleAdminTargetUuid);
    expect(res.body.uuid_condominio).toBeDefined();
    expect(res.body.condominio).toBeDefined();
    expect(res.body.condominio.uuid).toBe(res.body.uuid_condominio);
    expect(typeof res.body.condominio.nome).toBe('string');
    expect(res.body.uuid_unidade).toBeDefined();
    expect(res.body.unidade).toBeDefined();
    expect(res.body.unidade.uuid).toBe(res.body.uuid_unidade);
    expect(typeof res.body.unidade.unidade).toBe('string');
    expect(res.body).toHaveProperty('aproved_at');
    expect(res.body).toHaveProperty('aproved_by_uuid_usuario');
    expect(res.body).toHaveProperty('aprovado_por');

    expect(res.body.senha).toBeUndefined();
    expect(res.body.activation_code_hash).toBeUndefined();
    expect(res.body.activation_code_exp).toBeUndefined();
    expect(res.body.reset_password_token_hash).toBeUndefined();
    expect(res.body.reset_password_exp).toBeUndefined();
    expect(res.body.refresh_token_hash).toBeUndefined();
    expect(res.body.refresh_token_exp).toBeUndefined();
  });
  it('GET /usuarios/:id deve retornar 404 ao tentar acessar usuário super com token admin', async () => {
    await auth(
      adminToken,
      request(app.getHttpServer()).get(`${BASE_URL}/${usuarioCriadoUuid}`),
    ).expect(404);
  });

  it('GET /usuarios/:id deve retornar 200 ao consultar o próprio perfil (morador)', async () => {
    const res = await auth(
      moradorToken,
      request(app.getHttpServer()).get(`${BASE_URL}/${moradorUuid}`),
    ).expect(200);

    expect(res.body.uuid).toBe(moradorUuid);
  });

  it('GET /usuarios/:id deve retornar 200 ao consultar o próprio perfil (portaria)', async () => {
    const res = await auth(
      portariaToken,
      request(app.getHttpServer()).get(`${BASE_URL}/${portariaUuid}`),
    ).expect(200);

    expect(res.body.uuid).toBe(portariaUuid);
  });

  it('GET /usuarios/:id deve retornar 403 ao consultar perfil de outro usuário (morador)', async () => {
    await auth(
      moradorToken,
      request(app.getHttpServer()).get(`${BASE_URL}/${portariaUuid}`),
    ).expect(403);
  });

  it('GET /usuarios/:id deve retornar 403 ao consultar perfil de outro usuário (portaria)', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer()).get(`${BASE_URL}/${moradorUuid}`),
    ).expect(403);
  });

  it('GET /usuarios/:id deve retornar 200 para admin consultando perfil de outro usuário (não-super)', async () => {
    const res = await auth(
      adminToken,
      request(app.getHttpServer()).get(`${BASE_URL}/${moradorUuid}`),
    ).expect(200);

    expect(res.body.uuid).toBe(moradorUuid);
  });
  it('GET /usuarios/moradores deve retornar 200 para super, admin e portaria, listando apenas moradores', async () => {
    const superRes = await auth(
      superToken,
      request(app.getHttpServer()).get(`${BASE_URL}/moradores`),
    ).expect(200);

    const adminRes = await auth(
      adminToken,
      request(app.getHttpServer()).get(`${BASE_URL}/moradores`),
    ).expect(200);

    const portariaRes = await auth(
      portariaToken,
      request(app.getHttpServer()).get(`${BASE_URL}/moradores`),
    ).expect(200);

    for (const res of [superRes, adminRes, portariaRes]) {
      expect(Array.isArray(res.body)).toBe(true);
      expect(
        res.body.every((u: { perfil: string }) => u.perfil === 'morador'),
      ).toBe(true);
      expect(
        res.body.some((u: { uuid: string }) => u.uuid === moradorUuid),
      ).toBe(true);
      expect(res.body[0]?.senha).toBeUndefined();
      expect(res.body[0]?.activation_code_hash).toBeUndefined();
      expect(res.body[0]?.reset_password_token_hash).toBeUndefined();
      expect(res.body[0]?.refresh_token_hash).toBeUndefined();
      expect(res.body[0]?.condominio).toBeDefined();
      expect(res.body[0]?.condominio.uuid).toBe(res.body[0]?.uuid_condominio);
      expect(res.body[0]?.unidade).toBeDefined();
      expect(res.body[0]?.unidade.uuid).toBe(res.body[0]?.uuid_unidade);
      expect(res.body[0]).toHaveProperty('aproved_at');
      expect(res.body[0]).toHaveProperty('aproved_by_uuid_usuario');
      expect(res.body[0]).toHaveProperty('aprovado_por');
    }
  });

  it('GET /usuarios/moradores deve retornar 403 para perfil morador', async () => {
    await auth(
      moradorToken,
      request(app.getHttpServer()).get(`${BASE_URL}/moradores`),
    ).expect(403);
  });

  it('GET /usuarios/moradores não deve incluir morador com acesso revogado para a portaria (super continua recebendo, contrato v1.2.2)', async () => {
    const novoMoradorRes = await request(app.getHttpServer())
      .post(`${AUTH_BASE}/sign-up`)
      .send({
        nome: 'Morador Revogado Teste',
        email: 'usuarios.morador.revogado@teste.com',
        celular: '11881111914',
        cpf_cnpj: '11881111914',
        senha: 'Senha@123',
        unidade: SEED_UNIDADE,
      })
      .expect(201);

    const moradorRevogadoUuid = novoMoradorRes.body.usuario.uuid as string;
    usuariosRevogadosCriados.push(moradorRevogadoUuid);

    await auth(
      superToken,
      request(app.getHttpServer()).patch(
        `${BASE_URL}/${moradorRevogadoUuid}/aprove-user`,
      ),
    ).expect(200);

    const listaAntes = await auth(
      superToken,
      request(app.getHttpServer()).get(`${BASE_URL}/moradores`),
    ).expect(200);
    expect(
      listaAntes.body.some(
        (u: { uuid: string }) => u.uuid === moradorRevogadoUuid,
      ),
    ).toBe(true);

    await auth(
      superToken,
      request(app.getHttpServer()).patch(
        `${BASE_URL}/${moradorRevogadoUuid}/revoke-user`,
      ),
    ).expect(200);

    const listaPortariaDepois = await auth(
      portariaToken,
      request(app.getHttpServer()).get(`${BASE_URL}/moradores`),
    ).expect(200);
    expect(
      listaPortariaDepois.body.some(
        (u: { uuid: string }) => u.uuid === moradorRevogadoUuid,
      ),
    ).toBe(false);

    // Admin/super seguem recebendo revogados e pendentes: a fila de liberação
    // dos apps legados filtra `!aproved_at` no cliente (card #157).
    const listaSuperDepois = await auth(
      superToken,
      request(app.getHttpServer()).get(`${BASE_URL}/moradores`),
    ).expect(200);
    expect(
      listaSuperDepois.body.some(
        (u: { uuid: string }) => u.uuid === moradorRevogadoUuid,
      ),
    ).toBe(true);
  });

  it('GET /usuarios/moradores/pendentes deve retornar 200 e listar apenas moradores com aproved_at nulo', async () => {
    const novoMoradorRes = await request(app.getHttpServer())
      .post(`${AUTH_BASE}/sign-up`)
      .send({
        nome: 'Morador Pendente Teste',
        email: 'usuarios.morador.pendente@teste.com',
        celular: '11881111915',
        cpf_cnpj: '11881111915',
        senha: 'Senha@123',
        unidade: SEED_UNIDADE,
      })
      .expect(201);

    const moradorPendenteUuid = novoMoradorRes.body.usuario.uuid as string;
    usuariosRevogadosCriados.push(moradorPendenteUuid);

    const res = await auth(
      superToken,
      request(app.getHttpServer()).get(`${BASE_URL}/moradores/pendentes`),
    ).expect(200);

    expect(Array.isArray(res.body)).toBe(true);
    expect(
      res.body.every((u: { aproved_at: string | null }) => !u.aproved_at),
    ).toBe(true);
    expect(
      res.body.some((u: { uuid: string }) => u.uuid === moradorPendenteUuid),
    ).toBe(true);
    expect(res.body.some((u: { uuid: string }) => u.uuid === moradorUuid)).toBe(
      false,
    );
    expect(res.body[0]?.senha).toBeUndefined();
  });

  it('GET /usuarios/moradores/pendentes deve retornar 403 para perfil portaria', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer()).get(`${BASE_URL}/moradores/pendentes`),
    ).expect(403);
  });

  it('GET /usuarios/moradores/pendentes deve retornar 403 para perfil morador', async () => {
    await auth(
      moradorToken,
      request(app.getHttpServer()).get(`${BASE_URL}/moradores/pendentes`),
    ).expect(403);
  });

  it('GET /usuarios/porteiros deve retornar 200 para super, admin e portaria, listando apenas porteiros', async () => {
    const superRes = await auth(
      superToken,
      request(app.getHttpServer()).get(`${BASE_URL}/porteiros`),
    ).expect(200);

    const adminRes = await auth(
      adminToken,
      request(app.getHttpServer()).get(`${BASE_URL}/porteiros`),
    ).expect(200);

    const portariaRes = await auth(
      portariaToken,
      request(app.getHttpServer()).get(`${BASE_URL}/porteiros`),
    ).expect(200);

    for (const res of [superRes, adminRes, portariaRes]) {
      expect(Array.isArray(res.body)).toBe(true);
      expect(
        res.body.every((u: { perfil: string }) => u.perfil === 'portaria'),
      ).toBe(true);
      expect(
        res.body.some((u: { uuid: string }) => u.uuid === portariaUuid),
      ).toBe(true);
      expect(res.body[0]?.senha).toBeUndefined();
      expect(res.body[0]?.activation_code_hash).toBeUndefined();
      expect(res.body[0]?.reset_password_token_hash).toBeUndefined();
      expect(res.body[0]?.refresh_token_hash).toBeUndefined();
    }
  });

  it('GET /usuarios/porteiros deve retornar 403 para perfil morador', async () => {
    await auth(
      moradorToken,
      request(app.getHttpServer()).get(`${BASE_URL}/porteiros`),
    ).expect(403);
  });

  it('GET /usuarios/porteiros não deve incluir porteiro com acesso revogado', async () => {
    const novoPorteiroRes = await auth(
      superToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Porteiro Revogado Teste',
        email: 'usuarios.porteiro.revogado@teste.com',
        celular: '11881111913',
        cpf_cnpj: '11881111913',
        senha: 'Senha@123',
        perfil: 'portaria',
        unidade: SEED_UNIDADE,
      }),
    ).expect(201);

    const porteiroRevogadoUuid = novoPorteiroRes.body.uuid as string;
    usuariosRevogadosCriados.push(porteiroRevogadoUuid);

    const listaAntes = await auth(
      superToken,
      request(app.getHttpServer()).get(`${BASE_URL}/porteiros`),
    ).expect(200);
    expect(
      listaAntes.body.some(
        (u: { uuid: string }) => u.uuid === porteiroRevogadoUuid,
      ),
    ).toBe(true);

    await auth(
      superToken,
      request(app.getHttpServer()).patch(
        `${BASE_URL}/${porteiroRevogadoUuid}/revoke-user`,
      ),
    ).expect(200);

    const listaDepois = await auth(
      superToken,
      request(app.getHttpServer()).get(`${BASE_URL}/porteiros`),
    ).expect(200);
    expect(
      listaDepois.body.some(
        (u: { uuid: string }) => u.uuid === porteiroRevogadoUuid,
      ),
    ).toBe(false);
  });

  // Rotas PATCH

  it('PATCH /usuarios/:id deve retornar 200 e modificar o próprio usuário', async () => {
    const signInRes = await request(app.getHttpServer())
      .post(`${AUTH_BASE}/sign-in`)
      .send({ usuario: 'usuarios.super.criado@teste.com', senha: 'Senha@123' })
      .expect(200);

    const proprioToken = signInRes.body.access_token as string;

    const res = await auth(
      proprioToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${usuarioCriadoUuid}`)
        .send({
          nome: 'Usuario Editado',
          cpf_cnpj: '90909090909',
          rg: 'RG9090909090909',
        }),
    ).expect(200);

    expect(res.body.uuid).toBe(usuarioCriadoUuid);
    expect(res.body.nome).toBe('Usuario Editado');
    expect(res.body.cpf_cnpj).toBe('90909090909');
    expect(res.body.rg).toBe('RG9090909090909');
    // O próprio usuário é um super criado por super: sem condomínio (card #167).
    expect(res.body.uuid_condominio).toBeNull();
    expect(res.body.condominio).toBeNull();
    expect(res.body.uuid_unidade).toBeDefined();
    expect(res.body.unidade).toBeDefined();
    expect(res.body.unidade.uuid).toBe(res.body.uuid_unidade);
    expect(typeof res.body.unidade.unidade).toBe('string');

    expect(res.body.senha).toBeUndefined();
    expect(res.body.activation_code_hash).toBeUndefined();
    expect(res.body.activation_code_exp).toBeUndefined();
    expect(res.body.reset_password_token_hash).toBeUndefined();
    expect(res.body.reset_password_exp).toBeUndefined();
    expect(res.body.refresh_token_hash).toBeUndefined();
    expect(res.body.refresh_token_exp).toBeUndefined();
  });

  it('PATCH /usuarios/:id deve devolver o condomínio e a unidade vinculados ao próprio usuário', async () => {
    // Alvo com condomínio e unidade (admin criado com unidade): cobre o join
    // de `condominio` que o update() monta e o app lê no perfil.
    const signInRes = await request(app.getHttpServer())
      .post(`${AUTH_BASE}/sign-in`)
      .send({
        usuario: 'usuarios.role.admin.target@teste.com',
        senha: 'Senha@123',
      })
      .expect(200);

    const res = await auth(
      signInRes.body.access_token as string,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${roleAdminTargetUuid}`)
        .send({ nome: 'Role Admin Target Editado' }),
    ).expect(200);

    expect(res.body.uuid).toBe(roleAdminTargetUuid);
    expect(res.body.nome).toBe('Role Admin Target Editado');
    expect(res.body.uuid_condominio).toBe(condominioSeedUuid);
    expect(res.body.condominio).toEqual(
      expect.objectContaining({
        uuid: condominioSeedUuid,
        nome: expect.any(String),
      }),
    );
    expect(res.body.unidade).toEqual(
      expect.objectContaining({
        uuid: res.body.uuid_unidade,
        unidade: expect.any(String),
      }),
    );
  });

  const signInUsuarioCriado = async (): Promise<string> => {
    const res = await request(app.getHttpServer())
      .post(`${AUTH_BASE}/sign-in`)
      .send({ usuario: 'usuarios.super.criado@teste.com', senha: 'Senha@123' })
      .expect(200);
    return res.body.access_token as string;
  };

  it('PATCH /usuarios/:id deve retornar 400 se o nome for vazio', async () => {
    const proprioToken = await signInUsuarioCriado();
    await auth(
      proprioToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${usuarioCriadoUuid}`)
        .send({ nome: '   ' }),
    ).expect(400);
  });

  it('PATCH /usuarios/:id deve retornar 400 se o nome tiver uma única palavra', async () => {
    const proprioToken = await signInUsuarioCriado();
    await auth(
      proprioToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${usuarioCriadoUuid}`)
        .send({ nome: 'Madonna' }),
    ).expect(400);
  });

  it('PATCH /usuarios/:id deve retornar 400 se o nome exceder 120 caracteres', async () => {
    const proprioToken = await signInUsuarioCriado();
    const nomeLongo = `${'A'.repeat(120)} Sobrenome`;
    await auth(
      proprioToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${usuarioCriadoUuid}`)
        .send({ nome: nomeLongo }),
    ).expect(400);
  });

  it('PATCH /usuarios/:id deve retornar 200 com nome válido (nome e sobrenome, <= 120)', async () => {
    const proprioToken = await signInUsuarioCriado();
    const res = await auth(
      proprioToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${usuarioCriadoUuid}`)
        .send({ nome: 'Nome Sobrenome' }),
    ).expect(200);

    expect(res.body.nome).toBe('Nome Sobrenome');
  });

  it('POST /usuarios/update-password deve atualizar a senha do usuário autenticado', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer()).post(`${BASE_URL}/update-password`).send({
        senha_atual: 'Senha@123',
        nova_senha: 'SenhaNova@123',
      }),
    )
      .expect(200)
      .expect({ message: 'Senha atualizada com sucesso.' });

    await request(app.getHttpServer())
      .post(`${AUTH_BASE}/sign-in`)
      .send({ usuario: SEEDED_PORTARIA_EMAIL, senha: 'Senha@123' })
      .expect(401);

    await request(app.getHttpServer())
      .post(`${AUTH_BASE}/sign-in`)
      .send({ usuario: SEEDED_PORTARIA_EMAIL, senha: 'SenhaNova@123' })
      .expect(200);
  });

  it('PATCH /usuarios/:id deve retornar 403 se tentar alterar outro usuário', async () => {
    await auth(
      adminToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${usuarioCriadoUuid}`)
        .send({ nome: 'Nao Deve Editar' }),
    ).expect(403);
  });

  it('PATCH /usuarios/:id não deve permitir alterar perfil de usuário', async () => {
    const signInRes = await request(app.getHttpServer())
      .post(`${AUTH_BASE}/sign-in`)
      .send({ usuario: 'usuarios.super.criado@teste.com', senha: 'Senha@123' })
      .expect(200);

    const proprioToken = signInRes.body.access_token as string;

    await auth(
      proprioToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${usuarioCriadoUuid}`)
        .send({ perfil: 'admin' }),
    ).expect(400);
  });

  it('PATCH /usuarios/:id/update-role deve retornar 403 se super tentar alterar outro super', async () => {
    await auth(
      superToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${roleSuperTargetUuid}/update-role`)
        .send({ perfil: 'admin' }),
    ).expect(403);
  });

  it('PATCH /usuarios/:id/update-role deve permitir super alterar admin para qualquer perfil', async () => {
    const res = await auth(
      superToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${roleAdminTargetUuid}/update-role`)
        .send({ perfil: 'super' }),
    ).expect(200);

    expect(res.body.uuid).toBe(roleAdminTargetUuid);
    expect(res.body.perfil).toBe('super');
  });

  it('PATCH /usuarios/:id/update-role deve retornar 403 se admin tentar alterar usuário super', async () => {
    await auth(
      adminToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${roleSuperTargetUuid}/update-role`)
        .send({ perfil: 'morador' }),
    ).expect(403);
  });

  it('PATCH /usuarios/:id/update-role deve retornar 403 se admin tentar alterar usuário admin', async () => {
    await auth(
      adminToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${usuarioAdminCriadoUuid}/update-role`)
        .send({ perfil: 'morador' }),
    ).expect(403);
  });

  it('PATCH /usuarios/:id/update-role deve retornar 403 se admin tentar definir perfil super', async () => {
    await auth(
      adminToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${rolePortariaTargetUuid}/update-role`)
        .send({ perfil: 'super' }),
    ).expect(403);
  });

  it('PATCH /usuarios/:id/update-role deve permitir admin alterar usuário portaria para admin', async () => {
    const res = await auth(
      adminToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${rolePortariaTargetUuid}/update-role`)
        .send({ perfil: 'admin' }),
    ).expect(200);

    expect(res.body.uuid).toBe(rolePortariaTargetUuid);
    expect(res.body.perfil).toBe('admin');
  });

  it('PATCH /usuarios/:id/update-role deve permitir admin alterar usuário morador para portaria', async () => {
    const res = await auth(
      adminToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${roleMoradorTargetUuid}/update-role`)
        .send({ perfil: 'portaria' }),
    ).expect(200);

    expect(res.body.uuid).toBe(roleMoradorTargetUuid);
    expect(res.body.perfil).toBe('portaria');

    await knex('usuarios')
      .where({ uuid: roleMoradorTargetUuid })
      .update({ perfil: 'morador' });
  });

  it('PATCH /usuarios/:id/update-role deve retornar 403 para portaria', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${roleMoradorTargetUuid}/update-role`)
        .send({ perfil: 'admin' }),
    ).expect(403);
  });

  it('PATCH /usuarios/:id/update-role deve retornar 403 para morador', async () => {
    await auth(
      moradorToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${roleMoradorTargetUuid}/update-role`)
        .send({ perfil: 'admin' }),
    ).expect(403);
  });

  // Rotas DELETE

  it('DELETE /usuarios/:id deve retornar 403 se super tentar excluir outro super', async () => {
    await auth(
      superToken,
      request(app.getHttpServer()).delete(`${BASE_URL}/${usuarioCriadoUuid}`),
    ).expect(403);
  });

  it('DELETE /usuarios/:id deve retornar 403 se admin tentar excluir usuário super', async () => {
    await auth(
      adminToken,
      request(app.getHttpServer()).delete(`${BASE_URL}/${usuarioCriadoUuid}`),
    ).expect(403);
  });

  it('DELETE /usuarios/:id deve retornar 403 se admin tentar excluir outro admin', async () => {
    await auth(
      adminToken,
      request(app.getHttpServer()).delete(
        `${BASE_URL}/${usuarioAdminCriadoUuid}`,
      ),
    ).expect(403);
  });

  it('DELETE /usuarios/:id deve retornar 403 se portaria tentar excluir outro usuário', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer()).delete(`${BASE_URL}/${usuarioCriadoUuid}`),
    ).expect(403);
  });

  it('DELETE /usuarios/:id deve retornar 403 se morador tentar excluir outro usuário', async () => {
    await auth(
      moradorToken,
      request(app.getHttpServer()).delete(`${BASE_URL}/${usuarioCriadoUuid}`),
    ).expect(403);
  });

  it('DELETE /usuarios/:id deve fazer soft delete por admin em usuário portaria e aparecer em /removed', async () => {
    await auth(
      adminToken,
      request(app.getHttpServer()).delete(
        `${BASE_URL}/${usuarioPortariaCriadoAdminUuid}`,
      ),
    ).expect(204);

    await auth(
      adminToken,
      request(app.getHttpServer()).get(
        `${BASE_URL}/${usuarioPortariaCriadoAdminUuid}`,
      ),
    ).expect(404);

    const removedRes = await auth(
      adminToken,
      request(app.getHttpServer()).get(`${BASE_URL}/removed`),
    ).expect(200);

    expect(
      removedRes.body.some(
        (u: { uuid: string }) => u.uuid === usuarioPortariaCriadoAdminUuid,
      ),
    ).toBe(true);
  });

  it('DELETE /usuarios/:id deve permitir que portaria exclua apenas ele próprio', async () => {
    await auth(
      selfDeletePortariaToken,
      request(app.getHttpServer()).delete(
        `${BASE_URL}/${selfDeletePortariaUuid}`,
      ),
    ).expect(204);
  });

  it('DELETE /usuarios/:id deve permitir que morador exclua apenas ele próprio', async () => {
    await auth(
      selfDeleteMoradorToken,
      request(app.getHttpServer()).delete(
        `${BASE_URL}/${selfDeleteMoradorUuid}`,
      ),
    ).expect(204);
  });

  it('DELETE /usuarios/:id/hard deve retornar 403 para perfil admin', async () => {
    await auth(
      superToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        nome: 'Hard Delete Alvo',
        email: 'usuarios.hard.alvo@teste.com',
        celular: '11990000999',
        cpf_cnpj: '11990000999',
        senha: 'Senha@123',
        perfil: 'portaria',
        unidade: SEED_UNIDADE,
      }),
    ).expect(201);

    const alvo = await knex('usuarios')
      .where({ email: 'usuarios.hard.alvo@teste.com' })
      .first('uuid');

    hardDeleteTargetUuid = alvo.uuid as string;

    await auth(
      adminToken,
      request(app.getHttpServer()).delete(
        `${BASE_URL}/${hardDeleteTargetUuid}/hard`,
      ),
    ).expect(403);
  });

  it('DELETE /usuarios/:id/hard deve retornar 403 para perfil portaria', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer()).delete(
        `${BASE_URL}/${hardDeleteTargetUuid}/hard`,
      ),
    ).expect(403);
  });

  it('DELETE /usuarios/:id/hard deve retornar 403 para perfil morador', async () => {
    await auth(
      moradorToken,
      request(app.getHttpServer()).delete(
        `${BASE_URL}/${hardDeleteTargetUuid}/hard`,
      ),
    ).expect(403);
  });

  it('DELETE /usuarios/:id/hard deve permitir hard delete apenas para super e auditar o evento', async () => {
    await auth(
      superToken,
      request(app.getHttpServer()).delete(
        `${BASE_URL}/${hardDeleteTargetUuid}/hard`,
      ),
    ).expect(204);

    const usuario = await knex('usuarios')
      .where({ uuid: hardDeleteTargetUuid })
      .first('uuid');

    expect(usuario).toBeUndefined();

    const auditoria = await knex('auditoria')
      .where({ method: 'DELETE' })
      .andWhere({ route: `${BASE_URL}/${hardDeleteTargetUuid}/hard` })
      .andWhere({ user_mail: SUPER_EMAIL })
      .orderBy('created_at', 'desc')
      .first();

    expect(auditoria).toBeDefined();
    expect(auditoria.description).toContain('hard delete');
    expect(auditoria.description).toContain(hardDeleteTargetUuid);
  });

  describe('PATCH /usuarios/:id/unidade (card #120)', () => {
    let unidadeNovaCodigo: string;
    let unidadeNovaUuid: string;
    let moradorAlvoUuid: string;
    let portariaAlvoUuid: string;
    let adminAlvoUuid: string;
    let superAlvoUuid: string;
    /** Condomínio do seed, onde nascem os alvos e a unidade nova. */
    let uuidCondominio: string;

    const condominioNoBanco = async (uuid: string) =>
      (
        await knex('usuarios')
          .where({ uuid })
          .first<{ uuid_condominio: string | null }>('uuid_condominio')
      ).uuid_condominio;

    beforeAll(async () => {
      const runId = Date.now();
      // O condomínio do seed é o do admin do seed: desde o #159 o código da
      // unidade pode se repetir em outro condomínio.
      const adminDoSeed = await knex('usuarios')
        .where({ email: SEEDED_ADMIN_EMAIL })
        .first('uuid_condominio');
      uuidCondominio = adminDoSeed.uuid_condominio as string;

      unidadeNovaUuid = randomUUID();
      unidadeNovaCodigo = `9${String(runId).slice(-3)}`;
      await knex('unidades').insert({
        uuid: unidadeNovaUuid,
        uuid_condominio: uuidCondominio,
        unidade: unidadeNovaCodigo,
        quadra: '02',
        lote: '02',
        created_by: 'test',
        updated_by: 'test',
      });

      const moradorRes = await request(app.getHttpServer())
        .post(`${AUTH_BASE}/sign-up`)
        .send({
          nome: 'Unidade Morador Alvo',
          email: `unidade.morador.${runId}@teste.com`,
          celular: `41${String(runId).slice(-9)}`,
          cpf_cnpj: `51${String(runId).slice(-9)}`,
          senha: 'Senha@123',
          unidade: SEED_UNIDADE,
        })
        .expect(201);
      moradorAlvoUuid = moradorRes.body.usuario.uuid as string;
      await auth(
        superToken,
        request(app.getHttpServer()).patch(
          `${BASE_URL}/${moradorAlvoUuid}/aprove-user`,
        ),
      ).expect(200);

      const portariaRes = await auth(
        superToken,
        request(app.getHttpServer())
          .post(BASE_URL)
          .send({
            nome: 'Unidade Portaria Alvo',
            email: `unidade.portaria.${runId}@teste.com`,
            celular: `42${String(runId).slice(-9)}`,
            cpf_cnpj: `52${String(runId).slice(-9)}`,
            senha: 'Senha@123',
            perfil: 'portaria',
            unidade: SEED_UNIDADE,
          }),
      ).expect(201);
      portariaAlvoUuid = portariaRes.body.uuid as string;

      const adminRes = await auth(
        superToken,
        request(app.getHttpServer())
          .post(BASE_URL)
          .send({
            nome: 'Unidade Admin Alvo',
            email: `unidade.admin.${runId}@teste.com`,
            celular: `43${String(runId).slice(-9)}`,
            cpf_cnpj: `53${String(runId).slice(-9)}`,
            senha: 'Senha@123',
            perfil: 'admin',
            unidade: SEED_UNIDADE,
          }),
      ).expect(201);
      adminAlvoUuid = adminRes.body.uuid as string;

      const superRes = await auth(
        superToken,
        request(app.getHttpServer())
          .post(BASE_URL)
          .send({
            nome: 'Unidade Super Alvo',
            email: `unidade.super.${runId}@teste.com`,
            celular: `44${String(runId).slice(-9)}`,
            cpf_cnpj: `54${String(runId).slice(-9)}`,
            senha: 'Senha@123',
            perfil: 'super',
            unidade: SEED_UNIDADE,
          }),
      ).expect(201);
      superAlvoUuid = superRes.body.uuid as string;
    });

    it('Super corrige a unidade de um morador: 200, a unidade nova, e o morador continua no mesmo condomínio', async () => {
      const condominioAntes = await condominioNoBanco(moradorAlvoUuid);

      const res = await auth(
        superToken,
        request(app.getHttpServer())
          .patch(`${BASE_URL}/${moradorAlvoUuid}/unidade`)
          .send({ unidade: unidadeNovaCodigo }),
      ).expect(200);

      expect(res.body.uuid).toBe(moradorAlvoUuid);
      expect(res.body.uuid_unidade).toBe(unidadeNovaUuid);
      expect(res.body.unidade.unidade).toBe(unidadeNovaCodigo);

      const row = await knex('usuarios')
        .where({ uuid: moradorAlvoUuid })
        .first('uuid_unidade', 'uuid_condominio');
      expect(row.uuid_unidade).toBe(unidadeNovaUuid);
      expect({
        antes: condominioAntes,
        depois: row.uuid_condominio as string | null,
      }).toEqual({ antes: uuidCondominio, depois: uuidCondominio });
    });

    it('Admin corrige a unidade de uma portaria: 200, a unidade nova, e a portaria continua no mesmo condomínio', async () => {
      const condominioAntes = await condominioNoBanco(portariaAlvoUuid);

      const res = await auth(
        adminToken,
        request(app.getHttpServer())
          .patch(`${BASE_URL}/${portariaAlvoUuid}/unidade`)
          .send({ unidade: unidadeNovaCodigo }),
      ).expect(200);

      expect(res.body.uuid_unidade).toBe(unidadeNovaUuid);
      expect({
        antes: condominioAntes,
        resposta: res.body.uuid_condominio as string | null,
        depois: await condominioNoBanco(portariaAlvoUuid),
      }).toEqual({
        antes: uuidCondominio,
        resposta: uuidCondominio,
        depois: uuidCondominio,
      });
    });

    it('retorna 400 para unidade inexistente e não altera o usuário', async () => {
      const antes = await knex('usuarios')
        .where({ uuid: moradorAlvoUuid })
        .first('uuid_unidade');

      await auth(
        superToken,
        request(app.getHttpServer())
          .patch(`${BASE_URL}/${moradorAlvoUuid}/unidade`)
          .send({ unidade: 'ZZZZ' }),
      ).expect(400);

      const depois = await knex('usuarios')
        .where({ uuid: moradorAlvoUuid })
        .first('uuid_unidade');
      expect(depois.uuid_unidade).toBe(antes.uuid_unidade);
    });

    it('retorna 403 quando o alvo é super, mesmo para outro super', async () => {
      await auth(
        superToken,
        request(app.getHttpServer())
          .patch(`${BASE_URL}/${superAlvoUuid}/unidade`)
          .send({ unidade: unidadeNovaCodigo }),
      ).expect(403);
    });

    it('retorna 403 quando admin tenta corrigir a unidade de outro admin', async () => {
      await auth(
        adminToken,
        request(app.getHttpServer())
          .patch(`${BASE_URL}/${adminAlvoUuid}/unidade`)
          .send({ unidade: unidadeNovaCodigo }),
      ).expect(403);
    });

    it('retorna 403 para portaria', async () => {
      await auth(
        portariaToken,
        request(app.getHttpServer())
          .patch(`${BASE_URL}/${moradorAlvoUuid}/unidade`)
          .send({ unidade: unidadeNovaCodigo }),
      ).expect(403);
    });

    it('retorna 403 para morador', async () => {
      await auth(
        moradorToken,
        request(app.getHttpServer())
          .patch(`${BASE_URL}/${moradorAlvoUuid}/unidade`)
          .send({ unidade: unidadeNovaCodigo }),
      ).expect(403);
    });
  });

  /**
   * Card #282: o admin e a portaria do condomínio usam, por decisão do
   * cliente, o mesmo CNPJ e o mesmo celular, e a tela de perfil (como os apps
   * de loja instalados) sempre reenvia o formulário completo. A unicidade só
   * pode ser conferida no campo que muda. O cenário é montado aqui, sem
   * depender do seed: duas contas com os mesmos dados e uma terceira, com
   * dados próprios, para o conflito real.
   */
  describe('PATCH /usuarios/:id com celular e CPF/CNPJ compartilhados (card #282)', () => {
    const contasCriadas: string[] = [];
    let adminA: { uuid: string; email: string };
    let portariaB: { uuid: string; email: string };
    let terceira: { celular: string; cpf_cnpj: string; rg: string };
    let compartilhado: { celular: string; cpf_cnpj: string; rg: string };

    const entrar = async (email: string): Promise<string> =>
      (
        await request(app.getHttpServer())
          .post(`${AUTH_BASE}/sign-in`)
          .send({ usuario: email, senha: 'Senha@123' })
          .expect(200)
      ).body.access_token as string;

    /** O que a `AtualizarPerfilPage` manda: todos os campos do perfil. */
    const payloadDaTela = async (uuid: string) => {
      const linha = await knex('usuarios')
        .where({ uuid })
        .first('nome', 'email', 'celular', 'cpf_cnpj', 'rg');
      return {
        nome: linha.nome as string,
        cpf_cnpj: linha.cpf_cnpj as string,
        rg: linha.rg as string,
        email: linha.email as string,
        celular: linha.celular as string,
      };
    };

    beforeAll(async () => {
      const sufixo = String(Date.now()).slice(-9);
      const criar = async (
        rotulo: string,
        perfil: 'admin' | 'portaria',
        digito: string,
      ) => {
        const email = `perfil282.${rotulo}.${sufixo}@teste.com`;
        const res = await auth(
          superToken,
          request(app.getHttpServer())
            .post(BASE_URL)
            .send({
              nome: `Perfil Compartilhado ${rotulo}`,
              email,
              celular: `6${digito}${sufixo}`,
              cpf_cnpj: `7${digito}${sufixo}`,
              senha: 'Senha@123',
              perfil,
              unidade: SEED_UNIDADE,
            }),
        ).expect(201);
        contasCriadas.push(res.body.uuid as string);
        return { uuid: res.body.uuid as string, email };
      };

      adminA = await criar('admin', 'admin', '1');
      portariaB = await criar('portaria', 'portaria', '2');
      const c = await criar('terceira', 'portaria', '3');

      compartilhado = {
        celular: `681${sufixo}`.slice(0, 11),
        cpf_cnpj: `238${sufixo}`.slice(0, 11),
        rg: `RG282${sufixo}`.slice(0, 15),
      };
      terceira = {
        celular: `63${sufixo}`,
        cpf_cnpj: `73${sufixo}`,
        rg: `RG283${sufixo}`.slice(0, 15),
      };
      // Como o seed faz: insert/update direto, sem a checagem da criação.
      await knex('usuarios')
        .whereIn('uuid', [adminA.uuid, portariaB.uuid])
        .update(compartilhado);
      await knex('usuarios')
        .where({ uuid: c.uuid })
        .update({ rg: terceira.rg });
    });

    afterAll(async () => {
      await knex('notificacoes').whereIn('uuid_usuario', contasCriadas).del();
      await knex('usuarios').whereIn('uuid', contasCriadas).del();
    });

    it('a conta A salva o payload completo da tela mudando só o nome (200)', async () => {
      const token = await entrar(adminA.email);
      const corpo = {
        ...(await payloadDaTela(adminA.uuid)),
        nome: 'Perfil Compartilhado Admin Editado',
      };

      const res = await auth(
        token,
        request(app.getHttpServer())
          .patch(`${BASE_URL}/${adminA.uuid}`)
          .send(corpo),
      ).expect(200);

      expect(res.body.nome).toBe('Perfil Compartilhado Admin Editado');
      expect(res.body.celular).toBe(compartilhado.celular);
      expect(res.body.cpf_cnpj).toBe(compartilhado.cpf_cnpj);
    });

    it('a conta B salva o payload da tela sem mudar nada (200)', async () => {
      const token = await entrar(portariaB.email);

      await auth(
        token,
        request(app.getHttpServer())
          .patch(`${BASE_URL}/${portariaB.uuid}`)
          .send(await payloadDaTela(portariaB.uuid)),
      ).expect(200);
    });

    it('reenviar o próprio celular, CPF/CNPJ, RG ou e-mail isoladamente dá 200', async () => {
      const token = await entrar(adminA.email);
      for (const corpo of [
        { celular: compartilhado.celular },
        { cpf_cnpj: compartilhado.cpf_cnpj },
        { rg: compartilhado.rg },
        { email: adminA.email },
      ]) {
        await auth(
          token,
          request(app.getHttpServer())
            .patch(`${BASE_URL}/${adminA.uuid}`)
            .send(corpo),
        ).expect(200);
      }
    });

    it.each([
      ['celular', 'Este celular já está em uso por outro usuário.'],
      ['cpf_cnpj', 'Este CPF/CNPJ já está em uso por outro usuário.'],
      ['rg', 'Este RG já está em uso por outro usuário.'],
    ] as const)(
      'trocar o %s para o de uma terceira conta continua dando 409, sem gravar',
      async (campo, mensagem) => {
        const token = await entrar(adminA.email);

        const res = await auth(
          token,
          request(app.getHttpServer())
            .patch(`${BASE_URL}/${adminA.uuid}`)
            .send({ [campo]: terceira[campo] }),
        ).expect(409);

        expect(res.body.message).toBe(mensagem);
        const linha = await knex('usuarios')
          .where({ uuid: adminA.uuid })
          .first(campo);
        expect(linha[campo]).toBe(compartilhado[campo]);
      },
    );

    it('trocar o e-mail para o de outra conta continua dando 409', async () => {
      const token = await entrar(adminA.email);

      const res = await auth(
        token,
        request(app.getHttpServer())
          .patch(`${BASE_URL}/${adminA.uuid}`)
          .send({ email: portariaB.email }),
      ).expect(409);

      expect(res.body.message).toBe(
        'Este e-mail já está em uso por outro usuário.',
      );
    });

    it('o morador do seed (dados próprios) segue salvando o payload da tela (regressão)', async () => {
      await auth(
        moradorToken,
        request(app.getHttpServer())
          .patch(`${BASE_URL}/${moradorUuid}`)
          .send(await payloadDaTela(moradorUuid)),
      ).expect(200);
    });
  });
});
