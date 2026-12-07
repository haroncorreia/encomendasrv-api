import { INestApplication, ValidationPipe } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { Knex } from 'knex';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { KNEX_CONNECTION } from '../src/database/database.constants';
import { garantirSuperE2E } from './utils/e2e-usuarios';

const BASE_URL = '/encomendas';

const SEEDED_ADMIN_EMAIL = 'admin@cfrecantoverde.com.br';
const SEEDED_PORTARIA_EMAIL = 'portaria@cfrecantoverde.com.br';
const SEEDED_MORADOR_EMAIL = 'pedro@cfrecantoverde.com.br';
const SEEDED_MORADOR_2_EMAIL = 'maria@cfrecantoverde.com.br';

let UUID_ADMIN: string;
let UUID_PORTARIA: string;
let UUID_MORADOR: string;
let UUID_MORADOR_OUTRO: string;
let UUID_MORADOR_MESMA_UNIDADE: string;
let UUID_CONDOMINIO: string;

let UUID_SEED_PREVISTA_MORADOR: string;
let UUID_SEED_RECEBIDA_ADMIN: string;
let UUID_SEED_RETIRADA_MORADOR: string;
let UUID_SEED_CANCELADA_SHP321: string;

describe('EncomendasModule (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let jwtService: JwtService;
  let configService: ConfigService;
  let superToken: string;
  let adminToken: string;
  let portariaToken: string;
  let moradorToken: string;
  let encomendaMoradorUuid: string;
  let encomendaPortariaUuid: string;
  let encomendaAdminUuid: string;
  let encomendaSoftDeleteUuid: string;
  let encomendaHardDeleteUuid: string;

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
      moradorOutroUsuario,
    ] = await Promise.all([
      // `super` real (perfil no banco): desde o #222 (card #259) o perfil
      // efetivo é o do banco, e o admin do seed com token `super` vale como admin.
      garantirSuperE2E(knex),
      knex('usuarios')
        .where({ email: SEEDED_ADMIN_EMAIL })
        .whereNull('deleted_at')
        .first('uuid', 'nome', 'email', 'perfil'),
      knex('usuarios')
        .where({ email: SEEDED_PORTARIA_EMAIL })
        .whereNull('deleted_at')
        .first('uuid', 'nome', 'email', 'perfil'),
      knex('usuarios')
        .where({ email: SEEDED_MORADOR_EMAIL })
        .whereNull('deleted_at')
        .first(
          'uuid',
          'nome',
          'email',
          'perfil',
          'uuid_condominio',
          'uuid_unidade',
        ),
      knex('usuarios')
        .where({ email: SEEDED_MORADOR_2_EMAIL })
        .whereNull('deleted_at')
        .first('uuid', 'nome', 'email', 'perfil'),
    ]);

    expect(superUsuario).toBeTruthy();
    expect(adminUsuario).toBeTruthy();
    expect(portariaUsuario).toBeTruthy();
    expect(moradorUsuario).toBeTruthy();
    expect(moradorOutroUsuario).toBeTruthy();

    UUID_ADMIN = adminUsuario.uuid as string;
    UUID_PORTARIA = portariaUsuario.uuid as string;
    UUID_MORADOR = moradorUsuario.uuid as string;
    UUID_MORADOR_OUTRO = moradorOutroUsuario.uuid as string;
    UUID_CONDOMINIO = moradorUsuario.uuid_condominio as string;

    const moradorMesmaUnidade = await knex('usuarios')
      .where({ perfil: 'morador', uuid_unidade: moradorUsuario.uuid_unidade })
      .whereNot('uuid', UUID_MORADOR)
      .whereNull('deleted_at')
      .first('uuid');

    if (moradorMesmaUnidade) {
      UUID_MORADOR_MESMA_UNIDADE = moradorMesmaUnidade.uuid as string;
    } else {
      UUID_MORADOR_MESMA_UNIDADE = randomUUID();

      await knex('usuarios').insert({
        uuid: UUID_MORADOR_MESMA_UNIDADE,
        uuid_condominio: UUID_CONDOMINIO,
        uuid_unidade: moradorUsuario.uuid_unidade,
        nome: 'Morador Mesma Unidade (Teste)',
        cpf_cnpj: String(Date.now()).slice(-11),
        rg: null,
        email: `morador-unidade-${Date.now()}@teste.local`,
        celular: null,
        senha: 'hash_teste',
        perfil: 'morador',
        aproved_at: new Date(),
        aproved_by_uuid_usuario: null,
        activation_code_hash: null,
        activation_code_exp: null,
        activated_at: null,
        reset_password_token_hash: null,
        reset_password_exp: null,
        refresh_token_hash: null,
        refresh_token_exp: null,
        created_by: 'test',
        updated_by: 'test',
        deleted_at: null,
        deleted_by: null,
      });
    }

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
      UUID_ADMIN,
      adminUsuario.nome as string,
      adminUsuario.email as string,
      'admin',
    );
    portariaToken = buildToken(
      UUID_PORTARIA,
      portariaUsuario.nome as string,
      portariaUsuario.email as string,
      'portaria',
    );
    moradorToken = buildToken(
      UUID_MORADOR,
      moradorUsuario.nome as string,
      moradorUsuario.email as string,
      'morador',
    );

    // Fixtures: seeds 05/06/07 no longer insert encomenda records
    const prevResp = await auth(
      moradorToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        palavra_chave: 'FixturePrevista',
        descricao: 'Encomenda fixture prevista',
        codigo_rastreamento: 'FIXT001BR',
      }),
    ).expect(201);
    UUID_SEED_PREVISTA_MORADOR = prevResp.body.uuid as string;

    const recResp = await auth(
      adminToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        uuid_usuario: UUID_MORADOR_OUTRO,
        palavra_chave: 'FixtureRecebida',
        codigo_rastreamento: 'FIXT002BR',
        recebido_por_uuid_usuario: UUID_PORTARIA,
      }),
    ).expect(201);
    UUID_SEED_RECEBIDA_ADMIN = recResp.body.uuid as string;

    const retResp = await auth(
      portariaToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        uuid_usuario: UUID_MORADOR,
        recebido_por_uuid_usuario: UUID_PORTARIA,
        palavra_chave: 'FixtureRetirada',
        codigo_rastreamento: 'ML123123123',
      }),
    ).expect(201);
    await auth(
      portariaToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${retResp.body.uuid as string}/update-status`)
        .send({
          status: 'retirada',
          entregue_para_uuid_usuario: UUID_MORADOR,
        }),
    ).expect(200);
    UUID_SEED_RETIRADA_MORADOR = retResp.body.uuid as string;

    const shpResp = await auth(
      adminToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        uuid_usuario: UUID_MORADOR,
        palavra_chave: 'FixtureCancelada',
        codigo_rastreamento: 'SHP321',
        recebido_por_uuid_usuario: UUID_PORTARIA,
      }),
    ).expect(201);
    await auth(
      adminToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${shpResp.body.uuid as string}/update-status`)
        .send({
          status: 'cancelada',
          justificativa: 'Pacote avariado na triagem inicial.',
        }),
    ).expect(200);
    UUID_SEED_CANCELADA_SHP321 = shpResp.body.uuid as string;
  });

  const usuariosRevogadosCriados: string[] = [];

  afterAll(async () => {
    if (usuariosRevogadosCriados.length > 0) {
      await knex('usuarios').whereIn('uuid', usuariosRevogadosCriados).del();
    }
    await app.close();
    await knex.destroy();
  });

  const auth = (token: string, req: request.Test) =>
    req.set('Authorization', `Bearer ${token}`);

  async function criarUsuarioComAcessoRevogado(
    perfil: 'portaria' | 'morador',
    uuidUnidade: string | null = null,
  ): Promise<string> {
    const uuid = randomUUID();
    usuariosRevogadosCriados.push(uuid);
    await knex('usuarios').insert({
      uuid,
      uuid_condominio: UUID_CONDOMINIO,
      uuid_unidade: uuidUnidade,
      nome: `Usuario Acesso Revogado Teste ${uuid}`,
      cpf_cnpj: String(Date.now()).slice(-11),
      rg: null,
      email: `revogado-${uuid}@teste.local`,
      celular: null,
      senha: 'hash_teste',
      perfil,
      aproved_at: null,
      aproved_by_uuid_usuario: null,
      activation_code_hash: null,
      activation_code_exp: null,
      activated_at: null,
      reset_password_token_hash: null,
      reset_password_exp: null,
      refresh_token_hash: null,
      refresh_token_exp: null,
      created_by: 'test',
      updated_by: 'test',
      deleted_at: null,
      deleted_by: null,
    });
    return uuid;
  }

  it('GET /encomendas deve retornar 401 sem autenticação', async () => {
    await request(app.getHttpServer()).get(BASE_URL).expect(401);
  });

  it('GET /encomendas deve retornar todos os registros para super, admin e portaria', async () => {
    const [superRes, adminRes, portariaRes] = await Promise.all([
      auth(superToken, request(app.getHttpServer()).get(BASE_URL)).expect(200),
      auth(adminToken, request(app.getHttpServer()).get(BASE_URL)).expect(200),
      auth(portariaToken, request(app.getHttpServer()).get(BASE_URL)).expect(
        200,
      ),
    ]);

    for (const res of [superRes, adminRes, portariaRes]) {
      expect(Array.isArray(res.body)).toBe(true);
      const itemComRelacionamentos = res.body.find(
        (item: { uuid: string }) => item.uuid === UUID_SEED_PREVISTA_MORADOR,
      );
      const itemRecebido = res.body.find(
        (item: { uuid: string }) => item.uuid === UUID_SEED_RECEBIDA_ADMIN,
      );
      const itemRetirado = res.body.find(
        (item: { uuid: string }) => item.uuid === UUID_SEED_RETIRADA_MORADOR,
      );

      expect(itemComRelacionamentos).toBeDefined();
      expect(itemComRelacionamentos.condominio).toBeDefined();
      expect(itemComRelacionamentos.usuario).toBeDefined();
      expect(itemComRelacionamentos.transportadora).toBeDefined();
      expect(itemComRelacionamentos.usuario.senha).toBeUndefined();
      expect(itemRecebido.recebido_por_usuario).toBeDefined();
      expect(itemRecebido.recebido_por_usuario.uuid).toBe(UUID_PORTARIA);
      expect(itemRetirado.entregue_por_usuario).toBeDefined();
      expect(itemRetirado.entregue_por_usuario.uuid).toBe(UUID_PORTARIA);
      expect(itemRetirado).toHaveProperty('entregue_para_uuid_usuario');
      expect(
        res.body.some(
          (item: { uuid: string }) => item.uuid === UUID_SEED_PREVISTA_MORADOR,
        ),
      ).toBe(true);
      expect(
        res.body.some(
          (item: { uuid: string }) => item.uuid === UUID_SEED_RECEBIDA_ADMIN,
        ),
      ).toBe(true);
    }
  });

  it('GET /encomendas deve usar limite padrão de 50 registros', async () => {
    for (let i = 1; i <= 55; i++) {
      await auth(
        adminToken,
        request(app.getHttpServer())
          .post(BASE_URL)
          .send({
            uuid_usuario: UUID_MORADOR,
            palavra_chave: 'PAGINACAO_LISTA',
            descricao: `Registro lista ${i}`,
            codigo_rastreamento: `PGL${String(i).padStart(6, '0')}`,
            recebido_por_uuid_usuario: UUID_PORTARIA,
          }),
      ).expect(201);
    }

    const res = await auth(
      adminToken,
      request(app.getHttpServer()).get(BASE_URL),
    ).expect(200);

    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body).toHaveLength(50);
  });

  it('GET /encomendas deve paginar com page e limit quando informados', async () => {
    const page1 = await auth(
      adminToken,
      request(app.getHttpServer()).get(BASE_URL).query({ page: 1, limit: 10 }),
    ).expect(200);

    const page2 = await auth(
      adminToken,
      request(app.getHttpServer()).get(BASE_URL).query({ page: 2, limit: 10 }),
    ).expect(200);

    expect(page1.body.data).toHaveLength(10);
    expect(page2.body.data).toHaveLength(10);
    expect(page1.body.data[0].uuid).not.toBe(page2.body.data[0].uuid);
  });

  it('GET /encomendas deve restringir o morador às próprias encomendas', async () => {
    const res = await auth(
      moradorToken,
      request(app.getHttpServer()).get(BASE_URL),
    ).expect(200);

    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(0);
    expect(
      res.body.every(
        (item: { uuid_usuario: string }) => item.uuid_usuario === UUID_MORADOR,
      ),
    ).toBe(true);
    expect(
      res.body.some(
        (item: { uuid: string }) => item.uuid === UUID_SEED_RECEBIDA_ADMIN,
      ),
    ).toBe(false);

    for (let i = 1; i < res.body.length; i++) {
      const current = new Date(res.body[i - 1].created_at).getTime();
      const next = new Date(res.body[i].created_at).getTime();
      expect(current).toBeGreaterThanOrEqual(next);
    }
  });

  it('GET /encomendas/filter deve aplicar filtros para perfis com visão total', async () => {
    const res = await auth(
      adminToken,
      request(app.getHttpServer())
        .get(`${BASE_URL}/filter`)
        .query({ status: 'cancelada', codigo_rastreamento: 'SHP321' }),
    ).expect(200);

    expect(res.body).toHaveLength(1);
    expect(res.body[0].uuid).toBe(UUID_SEED_CANCELADA_SHP321);
    expect(res.body[0].status).toBe('cancelada');
  });

  it('GET /encomendas/previstas deve permitir apenas portaria e retornar apenas status prevista', async () => {
    await request(app.getHttpServer()).get(`${BASE_URL}/previstas`).expect(401);

    await auth(
      superToken,
      request(app.getHttpServer()).get(`${BASE_URL}/previstas`),
    ).expect(403);
    await auth(
      adminToken,
      request(app.getHttpServer()).get(`${BASE_URL}/previstas`),
    ).expect(403);
    await auth(
      moradorToken,
      request(app.getHttpServer()).get(`${BASE_URL}/previstas`),
    ).expect(403);

    const res = await auth(
      portariaToken,
      request(app.getHttpServer()).get(`${BASE_URL}/previstas`),
    ).expect(200);

    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(0);
    expect(
      res.body.every((item: { status: string }) => item.status === 'prevista'),
    ).toBe(true);
    expect(
      res.body.some(
        (item: { uuid: string }) => item.uuid === UUID_SEED_PREVISTA_MORADOR,
      ),
    ).toBe(true);
    expect(
      res.body.some(
        (item: { uuid: string }) => item.uuid === UUID_SEED_RECEBIDA_ADMIN,
      ),
    ).toBe(false);
  });

  it('GET /encomendas/filter deve usar limite padrão de 50 registros', async () => {
    for (let i = 1; i <= 55; i++) {
      await auth(
        adminToken,
        request(app.getHttpServer())
          .post(BASE_URL)
          .send({
            uuid_usuario: UUID_MORADOR,
            palavra_chave: 'PAGINACAO_DEFAULT',
            descricao: `Registro pagina default ${i}`,
            codigo_rastreamento: `PGD${String(i).padStart(6, '0')}`,
            recebido_por_uuid_usuario: UUID_PORTARIA,
          }),
      ).expect(201);
    }

    const res = await auth(
      adminToken,
      request(app.getHttpServer())
        .get(`${BASE_URL}/filter`)
        .query({ palavra_chave: 'PAGINACAO_DEFAULT' }),
    ).expect(200);

    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body).toHaveLength(50);
  });

  it('GET /encomendas/filter deve paginar com page e limit quando informados', async () => {
    const page1 = await auth(
      adminToken,
      request(app.getHttpServer())
        .get(`${BASE_URL}/filter`)
        .query({ palavra_chave: 'PAGINACAO_DEFAULT', page: 1, limit: 10 }),
    ).expect(200);

    const page2 = await auth(
      adminToken,
      request(app.getHttpServer())
        .get(`${BASE_URL}/filter`)
        .query({ palavra_chave: 'PAGINACAO_DEFAULT', page: 2, limit: 10 }),
    ).expect(200);

    expect(page1.body.data).toHaveLength(10);
    expect(page2.body.data).toHaveLength(10);
    expect(page1.body.data[0].uuid).not.toBe(page2.body.data[0].uuid);
  });

  it('GET /encomendas/filter deve manter o escopo do morador mesmo com filtros', async () => {
    const res = await auth(
      moradorToken,
      request(app.getHttpServer())
        .get(`${BASE_URL}/filter`)
        .query({ uuid_usuario: UUID_ADMIN }),
    ).expect(200);

    expect(res.body).toHaveLength(0);
  });

  it('GET /encomendas/:id deve permitir acesso ao próprio registro e bloquear registro de terceiros para morador', async () => {
    const ownRes = await auth(
      moradorToken,
      request(app.getHttpServer()).get(
        `${BASE_URL}/${UUID_SEED_PREVISTA_MORADOR}`,
      ),
    ).expect(200);

    expect(ownRes.body.uuid).toBe(UUID_SEED_PREVISTA_MORADOR);
    expect(ownRes.body.condominio).toBeDefined();
    expect(ownRes.body.condominio.uuid).toBe(ownRes.body.uuid_condominio);
    expect(ownRes.body.usuario).toBeDefined();
    expect(ownRes.body.usuario.uuid).toBe(ownRes.body.uuid_usuario);
    expect(ownRes.body.usuario.senha).toBeUndefined();
    expect(ownRes.body.recebido_por_usuario).toBeNull();
    expect(ownRes.body.entregue_por_usuario).toBeNull();
    expect(ownRes.body).toHaveProperty('entregue_para_uuid_usuario');
    if (ownRes.body.uuid_transportadora) {
      expect(ownRes.body.transportadora).toBeDefined();
      expect(ownRes.body.transportadora.uuid).toBe(
        ownRes.body.uuid_transportadora,
      );
    }

    await auth(
      moradorToken,
      request(app.getHttpServer()).get(
        `${BASE_URL}/${UUID_SEED_RECEBIDA_ADMIN}`,
      ),
    ).expect(403);
  });

  it('POST /encomendas deve criar encomenda para morador com status prevista e dados derivados do usuário autenticado', async () => {
    const res = await auth(
      moradorToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        palavra_chave: 'Notebook',
        descricao: 'Entrega aguardada pelo morador',
        codigo_rastreamento: 'NB123456789BR',
      }),
    ).expect(201);

    expect(res.body.uuid).toBeDefined();
    expect(res.body.uuid_usuario).toBe(UUID_MORADOR);
    expect(res.body.uuid_condominio).toBe(UUID_CONDOMINIO);
    expect(res.body.status).toBe('prevista');
    expect(res.body.recebido_em).toBeNull();
    expect(res.body.recebido_por_uuid_usuario).toBeNull();

    encomendaMoradorUuid = res.body.uuid as string;
  });

  it('POST /encomendas deve exigir palavra_chave quando morador criar previsão de encomenda', async () => {
    await auth(
      moradorToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        descricao: 'Entrega sem palavra-chave',
        codigo_rastreamento: 'SEMCHAVE123',
      }),
    ).expect(400);
  });

  it('POST /encomendas deve criar encomenda por portaria, atualizar para aguardando retirada e registrar evento/notificação', async () => {
    const res = await auth(
      portariaToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        uuid_usuario: UUID_MORADOR,
        recebido_por_uuid_usuario: UUID_PORTARIA,
        palavra_chave: 'Documento',
        descricao: 'Recebido pela portaria',
        codigo_rastreamento: 'DOC123456789',
      }),
    ).expect(201);

    expect(res.body.uuid_usuario).toBe(UUID_MORADOR);
    expect(res.body.status).toBe('aguardando retirada');
    expect(res.body.recebido_por_uuid_usuario).toBe(UUID_PORTARIA);
    expect(res.body.recebido_em).toBeTruthy();

    const [eventoRecebida, eventoAguardando] = await Promise.all([
      knex('encomendas_eventos')
        .where({ uuid_encomenda: res.body.uuid })
        .where('evento', 'like', '%status recebida%')
        .whereNull('deleted_at')
        .first('uuid', 'created_at'),
      knex('encomendas_eventos')
        .where({ uuid_encomenda: res.body.uuid })
        .where('evento', 'like', '%status aguardando retirada%')
        .whereNull('deleted_at')
        .first('uuid', 'created_at'),
    ]);

    expect(eventoRecebida).toBeTruthy();
    expect(eventoAguardando).toBeTruthy();

    const [notifRecebida, notifAguardando] = await Promise.all([
      knex('notificacoes')
        .where({
          uuid_encomenda: res.body.uuid,
          uuid_usuario: UUID_MORADOR,
          tipo: 'ENCOMENDA_RECEBIDA',
        })
        .whereNull('deleted_at')
        .first('uuid', 'created_at'),
      knex('notificacoes')
        .where({
          uuid_encomenda: res.body.uuid,
          uuid_usuario: UUID_MORADOR,
          tipo: 'ENCOMENDA_LEMBRETE',
        })
        .whereNull('deleted_at')
        .first('uuid', 'created_at'),
    ]);

    expect(notifRecebida).toBeTruthy();
    expect(notifAguardando).toBeTruthy();
    expect(
      new Date(eventoAguardando.created_at).getTime() -
        new Date(eventoRecebida.created_at).getTime(),
    ).toBe(60_000);
    expect(
      new Date(notifAguardando.created_at).getTime() -
        new Date(notifRecebida.created_at).getTime(),
    ).toBe(60_000);

    encomendaPortariaUuid = res.body.uuid as string;
  });

  it('POST /encomendas deve aceitar imagem principal e imagem de dano opcionais', async () => {
    const base64Png1x1 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5J0yQAAAAASUVORK5CYII=';

    const res = await auth(
      portariaToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .send({
          uuid_usuario: UUID_MORADOR,
          recebido_por_uuid_usuario: UUID_PORTARIA,
          palavra_chave: 'ComImagemDano',
          codigo_rastreamento: 'IMGDANO001',
          imagem_base64: `data:image/png;base64,${base64Png1x1}`,
          imagem: {
            nome: 'foto-recebimento.png',
            tipo: 'image/png',
            tamanho: 68,
            altura: 1,
            largura: 1,
          },
          imagem_dano_base64: `data:image/png;base64,${base64Png1x1}`,
          imagem_dano: {
            nome: 'foto-dano.png',
            tipo: 'image/png',
            tamanho: 68,
            altura: 1,
            largura: 1,
          },
        }),
    ).expect(201);

    const imagens = await knex('imagens')
      .where({
        uuid_referencia: res.body.uuid,
        tabela_referencia: 'encomendas',
      })
      .whereNull('deleted_at')
      .select('nome_original');

    expect(imagens).toHaveLength(2);
    const nomes = imagens.map((imagem) => imagem.nome_original);
    expect(nomes).toContain('foto-recebimento.png');
    expect(nomes).toContain('foto-dano.png');
  });

  it('POST /encomendas deve ignorar imagem_dano quando o payload vier parcial', async () => {
    const base64Png1x1 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5J0yQAAAAASUVORK5CYII=';

    const [resSomenteBase64, resSomenteMetadados] = await Promise.all([
      auth(
        portariaToken,
        request(app.getHttpServer())
          .post(BASE_URL)
          .send({
            uuid_usuario: UUID_MORADOR,
            recebido_por_uuid_usuario: UUID_PORTARIA,
            palavra_chave: 'DanoParcialBase64',
            codigo_rastreamento: 'IMGDANO002',
            imagem_dano_base64: `data:image/png;base64,${base64Png1x1}`,
          }),
      ).expect(201),
      auth(
        portariaToken,
        request(app.getHttpServer())
          .post(BASE_URL)
          .send({
            uuid_usuario: UUID_MORADOR,
            recebido_por_uuid_usuario: UUID_PORTARIA,
            palavra_chave: 'DanoParcialMeta',
            codigo_rastreamento: 'IMGDANO003',
            imagem_dano: {
              nome: 'foto-dano-sem-base64.png',
              tipo: 'image/png',
              tamanho: 68,
              altura: 1,
              largura: 1,
            },
          }),
      ).expect(201),
    ]);

    const [imagensSomenteBase64, imagensSomenteMetadados] = await Promise.all([
      knex('imagens')
        .where({
          uuid_referencia: resSomenteBase64.body.uuid,
          tabela_referencia: 'encomendas',
        })
        .whereNull('deleted_at')
        .select('uuid'),
      knex('imagens')
        .where({
          uuid_referencia: resSomenteMetadados.body.uuid,
          tabela_referencia: 'encomendas',
        })
        .whereNull('deleted_at')
        .select('uuid'),
    ]);

    expect(imagensSomenteBase64).toHaveLength(0);
    expect(imagensSomenteMetadados).toHaveLength(0);
  });

  it('POST /encomendas deve ignorar imagem principal quando vier somente metadados', async () => {
    const sufixo = `${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-6);

    const resSomenteMetadados = await auth(
      portariaToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .send({
          uuid_usuario: UUID_MORADOR,
          recebido_por_uuid_usuario: UUID_PORTARIA,
          palavra_chave: 'PrincipalParcialMeta',
          codigo_rastreamento: `IMGPRM${sufixo}`,
          imagem: {
            nome: 'foto-principal-sem-base64.png',
            tipo: 'image/png',
            tamanho: 68,
            altura: 1,
            largura: 1,
          },
        }),
    ).expect(201);

    const imagensSomenteMetadados = await knex('imagens')
      .where({
        uuid_referencia: resSomenteMetadados.body.uuid,
        tabela_referencia: 'encomendas',
      })
      .whereNull('deleted_at')
      .select('uuid');

    expect(imagensSomenteMetadados).toHaveLength(0);
  });

  it('POST /encomendas deve exigir uuid_usuario de morador para criação por portaria', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        recebido_por_uuid_usuario: UUID_PORTARIA,
        palavra_chave: 'SemUsuario',
      }),
    ).expect(400);

    await auth(
      portariaToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        uuid_usuario: UUID_ADMIN,
        recebido_por_uuid_usuario: UUID_PORTARIA,
        palavra_chave: 'UsuarioInvalido',
      }),
    ).expect(400);
  });

  it('POST /encomendas deve exigir recebido_por_uuid_usuario para criação por portaria', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        uuid_usuario: UUID_MORADOR,
        palavra_chave: 'SemRecebedorPortaria',
      }),
    ).expect(400);
  });

  it('POST /encomendas deve exigir recebido_por_uuid_usuario válido para admin', async () => {
    await auth(
      adminToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        palavra_chave: 'SemRecebedor',
      }),
    ).expect(400);

    const res = await auth(
      adminToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        uuid_usuario: UUID_MORADOR,
        palavra_chave: 'Admin',
        descricao: 'Criada por admin',
        codigo_rastreamento: 'ADM123456789',
        recebido_por_uuid_usuario: UUID_PORTARIA,
      }),
    ).expect(201);

    expect(res.body.uuid_usuario).toBe(UUID_MORADOR);
    expect(res.body.status).toBe('aguardando retirada');
    expect(res.body.recebido_por_uuid_usuario).toBe(UUID_PORTARIA);

    encomendaAdminUuid = res.body.uuid as string;
  });

  it('POST /encomendas deve validar uuid_transportadora e perfil do recebedor', async () => {
    await auth(
      adminToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        uuid_transportadora: '99999999-9999-4999-8999-999999999999',
        recebido_por_uuid_usuario: UUID_PORTARIA,
      }),
    ).expect(400);

    await auth(
      adminToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        recebido_por_uuid_usuario: UUID_ADMIN,
      }),
    ).expect(400);
  });

  it('PATCH /encomendas/:id deve permitir alterar apenas campos permitidos', async () => {
    const res = await auth(
      moradorToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${encomendaMoradorUuid}`)
        .send({
          uuid_transportadora: null,
          palavra_chave: 'Notebook Atualizado',
          descricao: 'Descricao atualizada',
          codigo_rastreamento: 'NOVO123',
        }),
    ).expect(200);

    expect(res.body.uuid).toBe(encomendaMoradorUuid);
    expect(res.body.uuid_transportadora).toBeNull();
    expect(res.body.palavra_chave).toBe('Notebook Atualizado');
    expect(res.body.status).toBe('prevista');
  });

  it('PATCH /encomendas/:id deve rejeitar alteração de campos não permitidos', async () => {
    await auth(
      moradorToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${encomendaMoradorUuid}`)
        .send({ status: 'cancelada' }),
    ).expect(400);
  });

  it('PATCH /encomendas/:id deve impedir que morador altere encomenda de terceiros', async () => {
    await auth(
      moradorToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${UUID_SEED_RECEBIDA_ADMIN}`)
        .send({ palavra_chave: 'Nao pode' }),
    ).expect(403);
  });

  it('PATCH /encomendas/:id/update-status deve bloquear morador e validar status permitido', async () => {
    await auth(
      moradorToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${encomendaAdminUuid}/update-status`)
        .send({
          status: 'retirada',
          entregue_para_uuid_usuario: UUID_MORADOR,
        }),
    ).expect(403);

    await auth(
      portariaToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${encomendaAdminUuid}/update-status`)
        .send({ status: 'prevista' }),
    ).expect(400);
  });

  it('PATCH /encomendas/:id/baixa-administrativa deve permitir apenas admin', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${encomendaPortariaUuid}/baixa-administrativa`)
        .send({
          status: 'cancelada',
          justificativa: 'Tentativa sem permissão.',
        }),
    ).expect(403);
  });

  it('PATCH /encomendas/:id/baixa-administrativa deve exigir justificativa obrigatória', async () => {
    const res = await auth(
      adminToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${encomendaPortariaUuid}/baixa-administrativa`)
        .send({
          status: 'cancelada',
          justificativa: '   ',
        }),
    ).expect(400);

    expect(res.body.message).toBe(
      'O campo justificativa é obrigatório para baixa administrativa de encomenda.',
    );
  });

  it('PATCH /encomendas/:id/update-status deve aceitar recebido_por_uuid_usuario informado por portaria', async () => {
    const res = await auth(
      portariaToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${UUID_SEED_PREVISTA_MORADOR}/update-status`)
        .send({
          status: 'recebida',
          recebido_por_uuid_usuario: UUID_PORTARIA,
        }),
    ).expect(200);

    expect(res.body.status).toBe('aguardando retirada');
    expect(res.body.recebido_por_uuid_usuario).toBe(UUID_PORTARIA);
  });

  it('PATCH /encomendas/:id/update-status deve atualizar para recebida apenas quando estiver prevista e em seguida para aguardando retirada', async () => {
    const res = await auth(
      portariaToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${encomendaMoradorUuid}/update-status`)
        .send({ status: 'recebida' }),
    ).expect(200);

    expect(res.body.status).toBe('aguardando retirada');
    expect(res.body.recebido_por_uuid_usuario).toBe(UUID_PORTARIA);
    expect(res.body.recebido_em).toBeTruthy();

    const [eventoRecebida, eventoAguardando] = await Promise.all([
      knex('encomendas_eventos')
        .where({ uuid_encomenda: encomendaMoradorUuid })
        .where('evento', 'like', '%status recebida%')
        .whereNull('deleted_at')
        .first('uuid', 'created_at'),
      knex('encomendas_eventos')
        .where({ uuid_encomenda: encomendaMoradorUuid })
        .where('evento', 'like', '%status aguardando retirada%')
        .whereNull('deleted_at')
        .first('uuid', 'created_at'),
    ]);

    expect(eventoRecebida).toBeTruthy();
    expect(eventoAguardando).toBeTruthy();
    expect(
      new Date(eventoAguardando.created_at).getTime() -
        new Date(eventoRecebida.created_at).getTime(),
    ).toBe(60_000);
  });

  it('PATCH /encomendas/:id/update-status deve rejeitar recebida quando status atual não for prevista', async () => {
    await auth(
      adminToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${encomendaAdminUuid}/update-status`)
        .send({
          status: 'recebida',
          justificativa: 'Correção operacional após conferência.',
        }),
    ).expect(400);
  });

  it('PATCH /encomendas/:id/update-status deve marcar retirada com data e usuário autenticado', async () => {
    const res = await auth(
      portariaToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${encomendaAdminUuid}/update-status`)
        .send({
          status: 'retirada',
          entregue_para_uuid_usuario: UUID_MORADOR,
        }),
    ).expect(200);

    expect(res.body.status).toBe('retirada');
    expect(res.body.entregue_em).toBeTruthy();
    expect(res.body.entregue_por_uuid_usuario).toBe(UUID_PORTARIA);
    expect(res.body.entregue_para_uuid_usuario).toBe(UUID_MORADOR);
  });

  it('PATCH /encomendas/:id/update-status deve exigir entregue_para_uuid_usuario para retirada', async () => {
    const created = await auth(
      adminToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .send({
          uuid_usuario: UUID_MORADOR,
          recebido_por_uuid_usuario: UUID_PORTARIA,
          palavra_chave: 'RetiradaSemRetirante',
          codigo_rastreamento: `RSR-${Date.now()}`,
          restricao_retirada: 'unidade',
        }),
    ).expect(201);

    const res = await auth(
      portariaToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${created.body.uuid as string}/update-status`)
        .send({ status: 'retirada' }),
    ).expect(400);

    expect(res.body.message).toBe(
      'O campo entregue_para_uuid_usuario é obrigatório para retirada da encomenda.',
    );
  });

  it('PATCH /encomendas/:id/update-status deve registrar entregue_para_uuid_usuario quando retirada for por outro morador da mesma unidade', async () => {
    const created = await auth(
      adminToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .send({
          uuid_usuario: UUID_MORADOR,
          recebido_por_uuid_usuario: UUID_PORTARIA,
          palavra_chave: 'RetiradaMesmaUnidade',
          codigo_rastreamento: `RMU-${Date.now()}`,
          restricao_retirada: 'unidade',
        }),
    ).expect(201);

    const retirada = await auth(
      portariaToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${created.body.uuid as string}/update-status`)
        .send({
          status: 'retirada',
          entregue_para_uuid_usuario: UUID_MORADOR_MESMA_UNIDADE,
        }),
    ).expect(200);

    expect(retirada.body.status).toBe('retirada');
    expect(retirada.body.entregue_para_uuid_usuario).toBe(
      UUID_MORADOR_MESMA_UNIDADE,
    );
  });

  it('PATCH /encomendas/:id/update-status deve rejeitar entregue_para_uuid_usuario de unidade diferente', async () => {
    const created = await auth(
      adminToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .send({
          uuid_usuario: UUID_MORADOR,
          recebido_por_uuid_usuario: UUID_PORTARIA,
          palavra_chave: 'RetiradaUnidInv',
          codigo_rastreamento: `RUI-${Date.now()}`,
          restricao_retirada: 'unidade',
        }),
    ).expect(201);

    const res = await auth(
      portariaToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${created.body.uuid as string}/update-status`)
        .send({
          status: 'retirada',
          entregue_para_uuid_usuario: UUID_MORADOR_OUTRO,
        }),
    ).expect(400);

    expect(res.body.message).toBe(
      'O campo entregue_para_uuid_usuario deve referenciar um usuário da mesma unidade do titular da encomenda.',
    );
  });

  it('PATCH /encomendas/:id/baixa-administrativa deve rejeitar baixa quando origem não for prevista, recebida ou aguardando retirada', async () => {
    const res = await auth(
      adminToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${UUID_SEED_RETIRADA_MORADOR}/baixa-administrativa`)
        .send({
          status: 'cancelada',
          justificativa: 'Tentativa de baixa fora do fluxo permitido.',
        }),
    ).expect(400);

    expect(res.body.message).toBe(
      'A baixa administrativa só pode ser aplicada para encomendas com status prevista, recebida ou aguardando retirada.',
    );
  });

  it('PATCH /encomendas/:id/baixa-administrativa deve marcar retirada automaticamente para o titular da encomenda', async () => {
    const created = await auth(
      portariaToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .send({
          uuid_usuario: UUID_MORADOR,
          recebido_por_uuid_usuario: UUID_PORTARIA,
          palavra_chave: 'BaixaAutoTitular',
          codigo_rastreamento: `BAT-${Date.now()}`,
          restricao_retirada: 'pessoal',
        }),
    ).expect(201);

    const entregueEmRetroativo = '2026-01-15T10:00:00.000Z';
    const retirada = await auth(
      adminToken,
      request(app.getHttpServer())
        .patch(
          `${BASE_URL}/${created.body.uuid as string}/baixa-administrativa`,
        )
        .send({
          status: 'retirada',
          justificativa: 'Entrega confirmada pela administração.',
          entregue_em: entregueEmRetroativo,
        }),
    ).expect(200);

    expect(retirada.body.status).toBe('retirada');
    expect(retirada.body.entregue_por_uuid_usuario).toBe(UUID_ADMIN);
    expect(retirada.body.entregue_para_uuid_usuario).toBe(UUID_MORADOR);
    expect(new Date(retirada.body.entregue_em as string)).toEqual(
      new Date(entregueEmRetroativo),
    );
    expect(retirada.body.baixa_administrativa_em).toBeTruthy();
  });

  it('PATCH /encomendas/:id/baixa-administrativa deve exigir entregue_em quando status é retirada', async () => {
    const created = await auth(
      portariaToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .send({
          uuid_usuario: UUID_MORADOR,
          recebido_por_uuid_usuario: UUID_PORTARIA,
          palavra_chave: 'BaixaSemData',
          codigo_rastreamento: `BSD-${Date.now()}`,
          restricao_retirada: 'pessoal',
        }),
    ).expect(201);

    const res = await auth(
      adminToken,
      request(app.getHttpServer())
        .patch(
          `${BASE_URL}/${created.body.uuid as string}/baixa-administrativa`,
        )
        .send({
          status: 'retirada',
          justificativa: 'Entrega confirmada pela administração.',
        }),
    ).expect(400);

    expect(res.body.message).toBe(
      'O campo entregue_em é obrigatório para baixa administrativa com status retirada.',
    );
  });

  it('PATCH /encomendas/:id/baixa-administrativa deve rejeitar entregue_em no futuro', async () => {
    const created = await auth(
      portariaToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .send({
          uuid_usuario: UUID_MORADOR,
          recebido_por_uuid_usuario: UUID_PORTARIA,
          palavra_chave: 'BaixaDataFutura',
          codigo_rastreamento: `BDF-${Date.now()}`,
          restricao_retirada: 'pessoal',
        }),
    ).expect(201);

    const umAnoNoFuturo = new Date();
    umAnoNoFuturo.setFullYear(umAnoNoFuturo.getFullYear() + 1);

    const res = await auth(
      adminToken,
      request(app.getHttpServer())
        .patch(
          `${BASE_URL}/${created.body.uuid as string}/baixa-administrativa`,
        )
        .send({
          status: 'retirada',
          justificativa: 'Entrega confirmada pela administração.',
          entregue_em: umAnoNoFuturo.toISOString(),
        }),
    ).expect(400);

    expect(res.body.message).toBe(
      'O campo entregue_em não pode ser uma data futura.',
    );
  });

  it('PATCH /encomendas/:id/baixa-administrativa deve rejeitar entregue_em quando status é cancelada', async () => {
    const created = await auth(
      portariaToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .send({
          uuid_usuario: UUID_MORADOR,
          recebido_por_uuid_usuario: UUID_PORTARIA,
          palavra_chave: 'BaixaCancDtErro',
          codigo_rastreamento: `BCE-${Date.now()}`,
          restricao_retirada: 'pessoal',
        }),
    ).expect(201);

    const res = await auth(
      adminToken,
      request(app.getHttpServer())
        .patch(
          `${BASE_URL}/${created.body.uuid as string}/baixa-administrativa`,
        )
        .send({
          status: 'cancelada',
          justificativa: 'Encomenda extraviada.',
          entregue_em: '2026-01-15T10:00:00.000Z',
        }),
    ).expect(400);

    expect(res.body.message).toBe(
      'O campo entregue_em só pode ser informado para baixa administrativa com status retirada.',
    );
  });

  it('PATCH /encomendas/:id/baixa-administrativa: baixa_administrativa_em não muda com edição posterior de campo livre', async () => {
    const created = await auth(
      portariaToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .send({
          uuid_usuario: UUID_MORADOR,
          recebido_por_uuid_usuario: UUID_PORTARIA,
          palavra_chave: 'BaixaEstavel',
          codigo_rastreamento: `BES-${Date.now()}`,
          restricao_retirada: 'pessoal',
        }),
    ).expect(201);

    const retirada = await auth(
      adminToken,
      request(app.getHttpServer())
        .patch(
          `${BASE_URL}/${created.body.uuid as string}/baixa-administrativa`,
        )
        .send({
          status: 'retirada',
          justificativa: 'Entrega confirmada pela administração.',
          entregue_em: '2026-01-15T10:00:00.000Z',
        }),
    ).expect(200);

    const baixaAdministrativaEmOriginal = retirada.body
      .baixa_administrativa_em as string;

    await auth(
      adminToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${created.body.uuid as string}`)
        .send({ descricao: 'Correção de descrição, meses depois.' }),
    ).expect(200);

    const encomenda = await knex('encomendas')
      .where({ uuid: created.body.uuid as string })
      .whereNull('deleted_at')
      .first('baixa_administrativa_em');

    expect(new Date(encomenda.baixa_administrativa_em as Date)).toEqual(
      new Date(baixaAdministrativaEmOriginal),
    );
  });

  it('PATCH /encomendas/:id/baixa-administrativa deve permitir cancelamento para admin e persistir justificativa na encomenda e no evento', async () => {
    const justificativa = 'Destinatário solicitou cancelamento da encomenda.';
    const res = await auth(
      adminToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${encomendaPortariaUuid}/baixa-administrativa`)
        .send({ status: 'cancelada', justificativa }),
    ).expect(200);

    expect(res.body.status).toBe('cancelada');

    const encomenda = await knex('encomendas')
      .where({ uuid: encomendaPortariaUuid })
      .whereNull('deleted_at')
      .first('uuid', 'justificativa_baixa_administrativa');

    const evento = await knex('encomendas_eventos')
      .where({ uuid_encomenda: encomendaPortariaUuid })
      .where('evento', 'like', '%status cancelada%')
      .whereNull('deleted_at')
      .first('uuid', 'justificativa');

    expect(encomenda).toBeTruthy();
    expect(encomenda.justificativa_baixa_administrativa).toBe(justificativa);
    expect(evento).toBeTruthy();
    expect(evento.justificativa).toBe(justificativa);
  });

  it('DELETE /encomendas/:id deve validar UUID do parâmetro', async () => {
    await auth(
      adminToken,
      request(app.getHttpServer()).delete(`${BASE_URL}/invalido`),
    ).expect(400);
  });

  it('DELETE /encomendas/:id deve permitir soft delete ao próprio morador', async () => {
    const created = await auth(
      moradorToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        palavra_chave: 'SoftDelete',
        descricao: 'Encomenda para remover e restaurar',
        codigo_rastreamento: 'SFT123456',
      }),
    ).expect(201);

    encomendaSoftDeleteUuid = created.body.uuid as string;

    await auth(
      moradorToken,
      request(app.getHttpServer()).delete(
        `${BASE_URL}/${encomendaSoftDeleteUuid}`,
      ),
    ).expect(204);

    await auth(
      moradorToken,
      request(app.getHttpServer()).get(
        `${BASE_URL}/${encomendaSoftDeleteUuid}`,
      ),
    ).expect(404);
  });

  it('PATCH /encomendas/:id/restore deve permitir apenas super e admin', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer()).patch(
        `${BASE_URL}/${encomendaSoftDeleteUuid}/restore`,
      ),
    ).expect(403);

    const res = await auth(
      adminToken,
      request(app.getHttpServer()).patch(
        `${BASE_URL}/${encomendaSoftDeleteUuid}/restore`,
      ),
    ).expect(200);

    expect(res.body.uuid).toBe(encomendaSoftDeleteUuid);
    expect(res.body.deleted_at).toBeNull();
    expect(res.body.deleted_by).toBeNull();
  });

  it('DELETE /encomendas/:id/hard deve permitir apenas super', async () => {
    const created = await auth(
      adminToken,
      request(app.getHttpServer()).post(BASE_URL).send({
        uuid_usuario: UUID_MORADOR,
        palavra_chave: 'HardDelete',
        descricao: 'Encomenda para hard delete',
        codigo_rastreamento: 'HRD123456',
        recebido_por_uuid_usuario: UUID_PORTARIA,
      }),
    ).expect(201);

    encomendaHardDeleteUuid = created.body.uuid as string;

    await auth(
      adminToken,
      request(app.getHttpServer()).delete(
        `${BASE_URL}/${encomendaHardDeleteUuid}/hard`,
      ),
    ).expect(403);

    await auth(
      superToken,
      request(app.getHttpServer()).delete(
        `${BASE_URL}/${encomendaHardDeleteUuid}/hard`,
      ),
    ).expect(204);

    const registro = await knex('encomendas')
      .where({ uuid: encomendaHardDeleteUuid })
      .first('uuid');

    expect(registro).toBeUndefined();
  });

  it('PATCH /encomendas/:id/restore deve validar UUID do parâmetro', async () => {
    await auth(
      superToken,
      request(app.getHttpServer()).patch(`${BASE_URL}/invalido/restore`),
    ).expect(400);
  });

  it('DELETE /encomendas/:id/hard deve validar UUID do parâmetro', async () => {
    await auth(
      superToken,
      request(app.getHttpServer()).delete(`${BASE_URL}/invalido/hard`),
    ).expect(400);
  });

  it('GET /encomendas/filter deve encontrar registro retirado do morador por rastreamento', async () => {
    const res = await auth(
      moradorToken,
      request(app.getHttpServer())
        .get(`${BASE_URL}/filter`)
        .query({ status: 'retirada', codigo_rastreamento: 'ML123123123' }),
    ).expect(200);

    expect(res.body).toHaveLength(1);
    expect(res.body[0].uuid).toBe(UUID_SEED_RETIRADA_MORADOR);
  });

  it('POST /encomendas deve rejeitar recebido_por_uuid_usuario de porteiro com acesso revogado', async () => {
    const porteiroRevogadoUuid =
      await criarUsuarioComAcessoRevogado('portaria');

    const res = await auth(
      adminToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .send({
          uuid_usuario: UUID_MORADOR,
          palavra_chave: 'RecebedorRevogado',
          codigo_rastreamento: `RCV-${Date.now()}`,
          recebido_por_uuid_usuario: porteiroRevogadoUuid,
        }),
    ).expect(400);

    expect(res.body.message).toContain('acesso ativo');
  });

  it('POST /encomendas deve rejeitar uuid_usuario de morador com acesso revogado', async () => {
    const moradorUnidade = await knex('usuarios')
      .where({ uuid: UUID_MORADOR })
      .first('uuid_unidade');
    const moradorRevogadoUuid = await criarUsuarioComAcessoRevogado(
      'morador',
      moradorUnidade.uuid_unidade as string,
    );

    const res = await auth(
      portariaToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .send({
          uuid_usuario: moradorRevogadoUuid,
          palavra_chave: 'DestinatarioRevogado',
          codigo_rastreamento: `DTR-${Date.now()}`,
          recebido_por_uuid_usuario: UUID_PORTARIA,
        }),
    ).expect(400);

    expect(res.body.message).toContain('acesso ativo');
  });

  it('PATCH /encomendas/:id/update-status deve rejeitar entregue_para_uuid_usuario de morador com acesso revogado', async () => {
    const moradorUnidade = await knex('usuarios')
      .where({ uuid: UUID_MORADOR })
      .first('uuid_unidade');
    const moradorRevogadoUuid = await criarUsuarioComAcessoRevogado(
      'morador',
      moradorUnidade.uuid_unidade as string,
    );

    const created = await auth(
      adminToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .send({
          uuid_usuario: UUID_MORADOR,
          recebido_por_uuid_usuario: UUID_PORTARIA,
          palavra_chave: 'RetiradaRevogado',
          codigo_rastreamento: `RTR-${Date.now()}`,
          restricao_retirada: 'unidade',
        }),
    ).expect(201);

    const res = await auth(
      portariaToken,
      request(app.getHttpServer())
        .patch(`${BASE_URL}/${created.body.uuid as string}/update-status`)
        .send({
          status: 'retirada',
          entregue_para_uuid_usuario: moradorRevogadoUuid,
        }),
    ).expect(400);

    expect(res.body.message).toContain('acesso ativo');
  });

  describe('isolamento multi-tenant por condomínio (card #49)', () => {
    let adminOutroCondominioToken: string;
    let portariaOutroCondominioToken: string;
    let encomendaOutroCondominioUuid: string;
    let encomendaOutroCondominioExcluidaUuid: string;
    const uuidCondominioOutro = randomUUID();
    const uuidUnidadeOutro = randomUUID();
    const usuariosOutroCondominio: string[] = [];
    const encomendasOutroCondominio: string[] = [];

    const construirToken = (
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

    beforeAll(async () => {
      const runId = Date.now();
      const unidadeCodigo = `9${String(runId).slice(-3)}`;

      await knex('condominios').insert({
        uuid: uuidCondominioOutro,
        nome: 'Condomínio Outro (Teste #49)',
        // O morador deste condomínio nasce pelo auto-cadastro, que só procura
        // a unidade em condomínio com cadastro público (#159).
        cadastro_publico: true,
        created_by: 'test',
        updated_by: 'test',
      });

      await knex('unidades').insert({
        uuid: uuidUnidadeOutro,
        uuid_condominio: uuidCondominioOutro,
        unidade: unidadeCodigo,
        quadra: '01',
        lote: '01',
        created_by: 'test',
        updated_by: 'test',
      });

      const adminOutroRes = await auth(
        superToken,
        request(app.getHttpServer())
          .post('/usuarios')
          .send({
            nome: 'Admin Outro Condominio',
            email: `admin.outro.${runId}@teste.com`,
            celular: `11${String(runId).slice(-9)}`,
            cpf_cnpj: `21${String(runId).slice(-9)}`,
            senha: 'Senha@123',
            perfil: 'admin',
            unidade: unidadeCodigo,
            // Com dois condomínios, o super informa o condomínio (card #167).
            uuid_condominio: uuidCondominioOutro,
          }),
      ).expect(201);
      usuariosOutroCondominio.push(adminOutroRes.body.uuid as string);
      adminOutroCondominioToken = construirToken(
        adminOutroRes.body.uuid as string,
        adminOutroRes.body.nome as string,
        adminOutroRes.body.email as string,
        'admin',
      );

      const portariaOutroRes = await auth(
        superToken,
        request(app.getHttpServer())
          .post('/usuarios')
          .send({
            nome: 'Portaria Outro Condominio',
            email: `portaria.outro.${runId}@teste.com`,
            celular: `12${String(runId).slice(-9)}`,
            cpf_cnpj: `22${String(runId).slice(-9)}`,
            senha: 'Senha@123',
            perfil: 'portaria',
            unidade: unidadeCodigo,
            uuid_condominio: uuidCondominioOutro,
          }),
      ).expect(201);
      usuariosOutroCondominio.push(portariaOutroRes.body.uuid as string);
      portariaOutroCondominioToken = construirToken(
        portariaOutroRes.body.uuid as string,
        portariaOutroRes.body.nome as string,
        portariaOutroRes.body.email as string,
        'portaria',
      );

      const moradorOutroRes = await request(app.getHttpServer())
        .post('/authenticate/sign-up')
        .send({
          nome: 'Morador Outro Condominio',
          email: `morador.outro.${runId}@teste.com`,
          celular: `13${String(runId).slice(-9)}`,
          cpf_cnpj: `23${String(runId).slice(-9)}`,
          senha: 'Senha@123',
          unidade: unidadeCodigo,
        })
        .expect(201);
      const moradorOutroUuid = moradorOutroRes.body.usuario.uuid as string;
      usuariosOutroCondominio.push(moradorOutroUuid);
      await auth(
        superToken,
        request(app.getHttpServer()).patch(
          `/usuarios/${moradorOutroUuid}/aprove-user`,
        ),
      ).expect(200);

      const encomendaOutroRes = await auth(
        portariaOutroCondominioToken,
        request(app.getHttpServer())
          .post(BASE_URL)
          .send({
            uuid_usuario: moradorOutroUuid,
            recebido_por_uuid_usuario: portariaOutroRes.body.uuid as string,
            palavra_chave: 'OutroCondominio',
            codigo_rastreamento: `OUT-${runId}`,
          }),
      ).expect(201);
      encomendaOutroCondominioUuid = encomendaOutroRes.body.uuid as string;
      encomendasOutroCondominio.push(encomendaOutroCondominioUuid);

      const encomendaExcluidaRes = await auth(
        portariaOutroCondominioToken,
        request(app.getHttpServer())
          .post(BASE_URL)
          .send({
            uuid_usuario: moradorOutroUuid,
            recebido_por_uuid_usuario: portariaOutroRes.body.uuid as string,
            palavra_chave: 'OutroCondomExcluida',
            codigo_rastreamento: `OUTDEL-${runId}`,
          }),
      ).expect(201);
      encomendaOutroCondominioExcluidaUuid = encomendaExcluidaRes.body
        .uuid as string;
      encomendasOutroCondominio.push(encomendaOutroCondominioExcluidaUuid);
      await auth(
        superToken,
        request(app.getHttpServer()).delete(
          `${BASE_URL}/${encomendaOutroCondominioExcluidaUuid}`,
        ),
      ).expect(204);
    });

    // Remove o segundo condomínio e o que o referencia. Se ficasse no banco,
    // os arquivos seguintes da execução teriam dois condomínios, e o
    // `POST /usuarios` do super sem `uuid_condominio` passaria a 400 (card #167).
    afterAll(async () => {
      if (encomendasOutroCondominio.length > 0) {
        await knex('notificacoes')
          .whereIn('uuid_encomenda', encomendasOutroCondominio)
          .del();
        await knex('encomendas_eventos')
          .whereIn('uuid_encomenda', encomendasOutroCondominio)
          .del();
        await knex('encomendas')
          .whereIn('uuid', encomendasOutroCondominio)
          .del();
      }
      if (usuariosOutroCondominio.length > 0) {
        await knex('notificacoes')
          .whereIn('uuid_usuario', usuariosOutroCondominio)
          .del();
        await knex('device_tokens')
          .whereIn('uuid_usuario', usuariosOutroCondominio)
          .del();
        await knex('usuarios').whereIn('uuid', usuariosOutroCondominio).del();
      }
      await knex('unidades').where({ uuid: uuidUnidadeOutro }).del();
      await knex('condominios').where({ uuid: uuidCondominioOutro }).del();
    });

    it('GET /encomendas não deve incluir encomenda de outro condomínio para portaria', async () => {
      const res = await auth(
        portariaToken,
        request(app.getHttpServer()).get(BASE_URL),
      ).expect(200);

      const uuids = (res.body as Array<{ uuid: string }>).map((e) => e.uuid);
      expect(uuids).not.toContain(encomendaOutroCondominioUuid);
    });

    it('GET /encomendas/:id deve retornar 403 para admin em encomenda de outro condomínio', async () => {
      await auth(
        adminToken,
        request(app.getHttpServer()).get(
          `${BASE_URL}/${encomendaOutroCondominioUuid}`,
        ),
      ).expect(403);
    });

    it('PATCH /encomendas/:id/update-status deve retornar 403 para portaria em encomenda de outro condomínio', async () => {
      await auth(
        portariaToken,
        request(app.getHttpServer())
          .patch(`${BASE_URL}/${encomendaOutroCondominioUuid}/update-status`)
          .send({
            status: 'retirada',
            entregue_para_uuid_usuario: UUID_MORADOR,
          }),
      ).expect(403);

      const encomenda = await knex('encomendas')
        .where({ uuid: encomendaOutroCondominioUuid })
        .first('status');
      expect(encomenda.status).toBe('aguardando retirada');
    });

    it('PATCH /encomendas/:id/baixa-administrativa deve retornar 403 para admin em encomenda de outro condomínio', async () => {
      await auth(
        adminToken,
        request(app.getHttpServer())
          .patch(
            `${BASE_URL}/${encomendaOutroCondominioUuid}/baixa-administrativa`,
          )
          .send({
            status: 'cancelada',
            justificativa: 'Tentativa cross-tenant.',
          }),
      ).expect(403);

      const encomenda = await knex('encomendas')
        .where({ uuid: encomendaOutroCondominioUuid })
        .first('justificativa_baixa_administrativa');
      expect(encomenda.justificativa_baixa_administrativa).toBeNull();
    });

    it('PATCH /encomendas/:id/restore deve retornar 403 para admin em encomenda excluída de outro condomínio', async () => {
      await auth(
        adminToken,
        request(app.getHttpServer()).patch(
          `${BASE_URL}/${encomendaOutroCondominioExcluidaUuid}/restore`,
        ),
      ).expect(403);

      const encomenda = await knex('encomendas')
        .where({ uuid: encomendaOutroCondominioExcluidaUuid })
        .first('deleted_at');
      expect(encomenda.deleted_at).not.toBeNull();
    });

    it('DELETE /encomendas/:id deve retornar 403 para portaria em encomenda de outro condomínio', async () => {
      await auth(
        portariaToken,
        request(app.getHttpServer()).delete(
          `${BASE_URL}/${encomendaOutroCondominioUuid}`,
        ),
      ).expect(403);

      const encomenda = await knex('encomendas')
        .where({ uuid: encomendaOutroCondominioUuid })
        .first('deleted_at');
      expect(encomenda.deleted_at).toBeNull();
    });

    it('super continua com acesso irrestrito a encomenda de qualquer condomínio', async () => {
      await auth(
        superToken,
        request(app.getHttpServer()).get(
          `${BASE_URL}/${encomendaOutroCondominioUuid}`,
        ),
      ).expect(200);
    });

    it('admin/portaria do outro condomínio continua com acesso normal à própria encomenda', async () => {
      await auth(
        adminOutroCondominioToken,
        request(app.getHttpServer()).get(
          `${BASE_URL}/${encomendaOutroCondominioUuid}`,
        ),
      ).expect(200);
    });
  });
});
