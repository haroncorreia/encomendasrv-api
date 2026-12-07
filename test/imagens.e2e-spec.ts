import { existsSync, rmSync } from 'fs';
import sharp from 'sharp';
import { join } from 'path';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { Knex } from 'knex';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { KNEX_CONNECTION } from '../src/database/database.constants';
import { garantirSuperE2E } from './utils/e2e-usuarios';

const BASE_URL = '/imagens';
const ENCOMENDAS_URL = '/encomendas';
const SEEDED_ADMIN_EMAIL = 'admin@cfrecantoverde.com.br';
const SEEDED_PORTARIA_EMAIL = 'portaria@cfrecantoverde.com.br';
const SEEDED_MORADOR_EMAIL = 'pedro@cfrecantoverde.com.br';

let UUID_PORTARIA: string;
let UUID_MORADOR: string;
let UUID_SEED_ENCOMENDA: string;
let UUID_ENCOMENDA_SEM_IMAGEM: string;

// JPEG real: o servidor agora mede as dimensões do arquivo em vez de copiá-las
// do DTO, então o payload precisa ser decodificável. 1920x2560 cai para
// 960x1280 no limite de imagem comum, exercitando a compressão.
let FAKE_JPEG_BUFFER: Buffer;
let FAKE_JPEG_BASE64: string;

const buildImagemPayload = () => ({
  imagem_base64: FAKE_JPEG_BASE64,
  imagem: {
    nome: 'encomenda_test.jpeg',
    tipo: 'jpeg',
    tamanho: FAKE_JPEG_BUFFER.length,
    altura: 1280,
    largura: 960,
    coordenadas: {
      latitude: 37.4219983,
      longitude: -122.084,
      accuracy: 5,
    },
  },
});

describe('ImagensModule (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let jwtService: JwtService;
  let configService: ConfigService;
  let superToken: string;
  let adminToken: string;
  let portariaToken: string;
  let moradorToken: string;
  let uploadedImagemUuid: string;
  let imagemParaRestaurarUuid: string;
  let imagemCriadaViaEncomendaUuid: string;
  let encomendaComImagemUuid: string;

  beforeAll(async () => {
    FAKE_JPEG_BUFFER = await sharp({
      create: {
        width: 1920,
        height: 2560,
        channels: 3,
        background: { r: 130, g: 90, b: 50 },
      },
    })
      .jpeg({ quality: 85 })
      .toBuffer();
    FAKE_JPEG_BASE64 = FAKE_JPEG_BUFFER.toString('base64');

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

    const [superUsuario, adminUsuario, portariaUsuario, moradorUsuario] =
      await Promise.all([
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
          .first('uuid', 'nome', 'email', 'perfil'),
      ]);

    expect(superUsuario).toBeTruthy();
    expect(adminUsuario).toBeTruthy();
    expect(portariaUsuario).toBeTruthy();
    expect(moradorUsuario).toBeTruthy();

    UUID_PORTARIA = portariaUsuario.uuid as string;
    UUID_MORADOR = moradorUsuario.uuid as string;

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
    const enc1 = await auth(
      portariaToken,
      request(app.getHttpServer()).post(ENCOMENDAS_URL).send({
        uuid_usuario: UUID_MORADOR,
        recebido_por_uuid_usuario: UUID_PORTARIA,
        palavra_chave: 'EncomendaParaImagem',
      }),
    ).expect(201);
    UUID_SEED_ENCOMENDA = enc1.body.uuid as string;

    const enc2 = await auth(
      portariaToken,
      request(app.getHttpServer()).post(ENCOMENDAS_URL).send({
        uuid_usuario: UUID_MORADOR,
        recebido_por_uuid_usuario: UUID_PORTARIA,
        palavra_chave: 'EncomendaSemImagem',
      }),
    ).expect(201);
    UUID_ENCOMENDA_SEM_IMAGEM = enc2.body.uuid as string;
  });

  afterAll(async () => {
    const uploadsDir = join(process.cwd(), 'uploads', 'imagens');

    if (existsSync(uploadsDir)) {
      const files = await knex('imagens')
        .whereIn(
          'uuid',
          [
            uploadedImagemUuid,
            imagemParaRestaurarUuid,
            imagemCriadaViaEncomendaUuid,
          ].filter(Boolean),
        )
        .select('nome_arquivo');

      for (const row of files) {
        const filePath = join(uploadsDir, row.nome_arquivo as string);
        if (existsSync(filePath)) {
          rmSync(filePath, { force: true });
        }
      }
    }

    await app.close();
    await knex.destroy();
  });

  const auth = (token: string, req: request.Test) =>
    req.set('Authorization', `Bearer ${token}`);

  // ─── Autenticação ─────────────────────────────────────────────────────────

  it('GET /imagens deve retornar 401 sem autenticação', async () => {
    await request(app.getHttpServer()).get(BASE_URL).expect(401);
  });

  it('GET /imagens/:id deve retornar 401 sem autenticação', async () => {
    await request(app.getHttpServer())
      .get(`${BASE_URL}/${UUID_SEED_ENCOMENDA}`)
      .expect(401);
  });

  it('GET /imagens/:id/arquivo deve retornar 401 sem autenticação', async () => {
    await request(app.getHttpServer())
      .get(`${BASE_URL}/${UUID_SEED_ENCOMENDA}/arquivo`)
      .expect(401);
  });

  it('POST /imagens deve retornar 401 sem autenticação', async () => {
    await request(app.getHttpServer()).post(BASE_URL).expect(401);
  });

  it('DELETE /imagens/:id deve retornar 401 sem autenticação', async () => {
    await request(app.getHttpServer())
      .delete(`${BASE_URL}/${UUID_SEED_ENCOMENDA}`)
      .expect(401);
  });

  it('PATCH /imagens/:id/restore deve retornar 401 sem autenticação', async () => {
    await request(app.getHttpServer())
      .patch(`${BASE_URL}/${UUID_SEED_ENCOMENDA}/restore`)
      .expect(401);
  });

  // ─── Autorização por perfil ────────────────────────────────────────────────

  it('POST /imagens deve retornar 403 para perfil morador', async () => {
    await auth(
      moradorToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .attach('arquivo', FAKE_JPEG_BUFFER, {
          filename: 'test.jpeg',
          contentType: 'image/jpeg',
        })
        .field('uuid_referencia', UUID_SEED_ENCOMENDA)
        .field('tabela_referencia', 'encomendas'),
    ).expect(403);
  });

  it('DELETE /imagens/:id deve retornar 403 para perfil portaria', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer()).delete(`${BASE_URL}/${UUID_SEED_ENCOMENDA}`),
    ).expect(403);
  });

  it('DELETE /imagens/:id deve retornar 403 para perfil morador', async () => {
    await auth(
      moradorToken,
      request(app.getHttpServer()).delete(`${BASE_URL}/${UUID_SEED_ENCOMENDA}`),
    ).expect(403);
  });

  it('PATCH /imagens/:id/restore deve retornar 403 para perfil portaria', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer()).patch(
        `${BASE_URL}/${UUID_SEED_ENCOMENDA}/restore`,
      ),
    ).expect(403);
  });

  it('PATCH /imagens/:id/restore deve retornar 403 para perfil morador', async () => {
    await auth(
      moradorToken,
      request(app.getHttpServer()).patch(
        `${BASE_URL}/${UUID_SEED_ENCOMENDA}/restore`,
      ),
    ).expect(403);
  });

  // ─── POST /imagens (upload multipart) ─────────────────────────────────────

  it('POST /imagens deve retornar 400 ao enviar arquivo sem uuid_referencia', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .attach('arquivo', FAKE_JPEG_BUFFER, {
          filename: 'test.jpeg',
          contentType: 'image/jpeg',
        })
        .field('tabela_referencia', 'encomendas'),
    ).expect(400);
  });

  it('POST /imagens deve retornar 400 ao enviar arquivo sem tabela_referencia', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .attach('arquivo', FAKE_JPEG_BUFFER, {
          filename: 'test.jpeg',
          contentType: 'image/jpeg',
        })
        .field('uuid_referencia', UUID_SEED_ENCOMENDA),
    ).expect(400);
  });

  it('POST /imagens deve retornar 400 ao enviar uuid_referencia com formato inválido', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .attach('arquivo', FAKE_JPEG_BUFFER, {
          filename: 'test.jpeg',
          contentType: 'image/jpeg',
        })
        .field('uuid_referencia', 'uuid-invalido')
        .field('tabela_referencia', 'encomendas'),
    ).expect(400);
  });

  it('POST /imagens deve retornar 400 ao enviar arquivo de tipo não permitido', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .attach('arquivo', FAKE_JPEG_BUFFER, {
          filename: 'test.pdf',
          contentType: 'application/pdf',
        })
        .field('uuid_referencia', UUID_SEED_ENCOMENDA)
        .field('tabela_referencia', 'encomendas'),
    ).expect(400);
  });

  it('POST /imagens deve retornar 400 ao não enviar arquivo', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .field('uuid_referencia', UUID_SEED_ENCOMENDA)
        .field('tabela_referencia', 'encomendas'),
    ).expect(400);
  });

  it('POST /imagens deve criar imagem via upload multipart com perfil portaria e retornar 201', async () => {
    const res = await auth(
      portariaToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .attach('arquivo', FAKE_JPEG_BUFFER, {
          filename: 'encomenda_portaria.jpeg',
          contentType: 'image/jpeg',
        })
        .field('uuid_referencia', UUID_SEED_ENCOMENDA)
        .field('tabela_referencia', 'encomendas'),
    ).expect(201);

    expect(res.body.uuid).toBeDefined();
    expect(res.body.uuid_referencia).toBe(UUID_SEED_ENCOMENDA);
    expect(res.body.tabela_referencia).toBe('encomendas');
    expect(res.body.tipo).toBe('jpeg');
    expect(res.body.nome_original).toBe('encomenda_portaria.jpeg');
    expect(res.body.caminho).toBeDefined();
    expect(res.body.deleted_at).toBeNull();

    uploadedImagemUuid = res.body.uuid as string;
  });

  it('POST /imagens deve criar imagem via upload multipart com perfil admin e retornar 201', async () => {
    const res = await auth(
      adminToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .attach('arquivo', FAKE_JPEG_BUFFER, {
          filename: 'encomenda_admin.jpeg',
          contentType: 'image/jpeg',
        })
        .field('uuid_referencia', UUID_SEED_ENCOMENDA)
        .field('tabela_referencia', 'encomendas'),
    ).expect(201);

    expect(res.body.uuid).toBeDefined();
    imagemParaRestaurarUuid = res.body.uuid as string;
  });

  it('POST /imagens deve criar imagem via upload multipart com perfil super e retornar 201', async () => {
    const res = await auth(
      superToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .attach('arquivo', FAKE_JPEG_BUFFER, {
          filename: 'encomenda_super.jpeg',
          contentType: 'image/jpeg',
        })
        .field('uuid_referencia', UUID_SEED_ENCOMENDA)
        .field('tabela_referencia', 'encomendas'),
    ).expect(201);

    expect(res.body.uuid).toBeDefined();
  });

  // ─── GET /imagens ──────────────────────────────────────────────────────────

  // A lista e os metadados de todas as fotos são só do super (change
  // `isolar-encomendas-e-derivados`, card #122); os cenários de isolamento
  // ficam em `imagens-isolamento.e2e-spec.ts`.
  it('GET /imagens deve retornar lista de imagens para o super e 403 para a portaria', async () => {
    const res = await auth(
      superToken,
      request(app.getHttpServer()).get(BASE_URL),
    ).expect(200);

    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(0);
    expect(
      res.body.some(
        (item: { uuid: string }) => item.uuid === uploadedImagemUuid,
      ),
    ).toBe(true);

    await auth(
      portariaToken,
      request(app.getHttpServer()).get(BASE_URL),
    ).expect(403);
  });

  it('GET /imagens deve retornar 403 para perfil morador', async () => {
    const res = await auth(
      moradorToken,
      request(app.getHttpServer()).get(BASE_URL),
    ).expect(403);

    expect(Array.isArray(res.body)).toBe(false);
  });

  // ─── GET /imagens/:id ──────────────────────────────────────────────────────

  it('GET /imagens/:id deve retornar 400 para UUID com formato inválido', async () => {
    await auth(
      superToken,
      request(app.getHttpServer()).get(`${BASE_URL}/nao-e-uuid`),
    ).expect(400);
  });

  it('GET /imagens/:id deve retornar 404 para UUID inexistente', async () => {
    await auth(
      superToken,
      request(app.getHttpServer()).get(
        `${BASE_URL}/99999999-9999-4999-8999-999999999999`,
      ),
    ).expect(404);
  });

  it('GET /imagens/:id deve retornar os dados da imagem para UUID válido', async () => {
    const res = await auth(
      superToken,
      request(app.getHttpServer()).get(`${BASE_URL}/${uploadedImagemUuid}`),
    ).expect(200);

    expect(res.body.uuid).toBe(uploadedImagemUuid);
    expect(res.body.uuid_referencia).toBe(UUID_SEED_ENCOMENDA);
    expect(res.body.tabela_referencia).toBe('encomendas');
    expect(res.body.tipo).toBe('jpeg');
    expect(res.body.nome_arquivo).toBeDefined();
    expect(res.body.caminho).toBeDefined();
  });

  // ─── GET /imagens/:id/arquivo ──────────────────────────────────────────────

  it('GET /imagens/:id/arquivo deve retornar 404 para UUID inexistente', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer()).get(
        `${BASE_URL}/99999999-9999-4999-8999-999999999999/arquivo`,
      ),
    ).expect(404);
  });

  it('GET /imagens/:id/arquivo deve servir o arquivo com content-type correto', async () => {
    const res = await auth(
      portariaToken,
      request(app.getHttpServer()).get(
        `${BASE_URL}/${uploadedImagemUuid}/arquivo`,
      ),
    ).expect(200);

    expect(res.headers['content-type']).toContain('image/jpeg');
  });

  // ─── DELETE /imagens/:id ───────────────────────────────────────────────────

  it('DELETE /imagens/:id deve retornar 404 para UUID inexistente', async () => {
    await auth(
      adminToken,
      request(app.getHttpServer()).delete(
        `${BASE_URL}/99999999-9999-4999-8999-999999999999`,
      ),
    ).expect(404);
  });

  it('DELETE /imagens/:id deve excluir (soft delete) a imagem e retornar 204', async () => {
    await auth(
      adminToken,
      request(app.getHttpServer()).delete(
        `${BASE_URL}/${imagemParaRestaurarUuid}`,
      ),
    ).expect(204);

    // Metadados por id são só do super (card #122).
    await auth(
      superToken,
      request(app.getHttpServer()).get(
        `${BASE_URL}/${imagemParaRestaurarUuid}`,
      ),
    ).expect(404);
  });

  it('DELETE /imagens/:id com token super também deve excluir a imagem', async () => {
    const uploadRes = await auth(
      superToken,
      request(app.getHttpServer())
        .post(BASE_URL)
        .attach('arquivo', FAKE_JPEG_BUFFER, {
          filename: 'para_deletar_super.jpeg',
          contentType: 'image/jpeg',
        })
        .field('uuid_referencia', UUID_SEED_ENCOMENDA)
        .field('tabela_referencia', 'encomendas'),
    ).expect(201);

    await auth(
      superToken,
      request(app.getHttpServer()).delete(
        `${BASE_URL}/${uploadRes.body.uuid as string}`,
      ),
    ).expect(204);

    await auth(
      superToken,
      request(app.getHttpServer()).get(
        `${BASE_URL}/${uploadRes.body.uuid as string}`,
      ),
    ).expect(404);
  });

  // ─── PATCH /imagens/:id/restore ────────────────────────────────────────────

  it('PATCH /imagens/:id/restore deve retornar 404 para UUID não excluído', async () => {
    await auth(
      adminToken,
      request(app.getHttpServer()).patch(
        `${BASE_URL}/${uploadedImagemUuid}/restore`,
      ),
    ).expect(404);
  });

  it('PATCH /imagens/:id/restore deve restaurar a imagem excluída e retornar 200', async () => {
    const res = await auth(
      adminToken,
      request(app.getHttpServer()).patch(
        `${BASE_URL}/${imagemParaRestaurarUuid}/restore`,
      ),
    ).expect(200);

    expect(res.body.uuid).toBe(imagemParaRestaurarUuid);
    expect(res.body.deleted_at).toBeNull();

    // Metadados por id são só do super (card #122).
    await auth(
      superToken,
      request(app.getHttpServer()).get(
        `${BASE_URL}/${imagemParaRestaurarUuid}`,
      ),
    ).expect(200);
  });

  // ─── Integração: POST /encomendas com imagem ──────────────────────────────

  it('POST /encomendas deve criar encomenda sem imagem normalmente (compatibilidade)', async () => {
    const res = await auth(
      portariaToken,
      request(app.getHttpServer()).post(ENCOMENDAS_URL).send({
        uuid_usuario: UUID_MORADOR,
        recebido_por_uuid_usuario: UUID_PORTARIA,
        descricao: 'Encomenda sem imagem',
      }),
    ).expect(201);

    expect(res.body.uuid).toBeDefined();
    expect(res.body.status).toBe('aguardando retirada');
  });

  it('POST /encomendas deve rejeitar quando apenas imagem_base64 é enviado sem metadados', async () => {
    const res = await auth(
      portariaToken,
      request(app.getHttpServer()).post(ENCOMENDAS_URL).send({
        uuid_usuario: UUID_MORADOR,
        recebido_por_uuid_usuario: UUID_PORTARIA,
        descricao: 'Encomenda com base64 sem metadados',
        imagem_base64: FAKE_JPEG_BASE64,
      }),
    ).expect(201);

    const imagens = await knex('imagens')
      .where({
        uuid_referencia: res.body.uuid as string,
        tabela_referencia: 'encomendas',
      })
      .whereNull('deleted_at')
      .select('uuid');

    expect(imagens).toHaveLength(0);
  });

  it('POST /encomendas deve retornar 400 ao enviar imagem com tipo não permitido', async () => {
    await auth(
      portariaToken,
      request(app.getHttpServer())
        .post(ENCOMENDAS_URL)
        .send({
          uuid_usuario: UUID_MORADOR,
          recebido_por_uuid_usuario: UUID_PORTARIA,
          descricao: 'Encomenda com tipo inválido',
          imagem_base64: FAKE_JPEG_BASE64,
          imagem: {
            nome: 'arquivo.gif',
            tipo: 'gif',
            tamanho: FAKE_JPEG_BUFFER.length,
          },
        }),
    ).expect(400);
  });

  it('POST /encomendas deve ignorar imagem quando imagem_base64 estiver vazio', async () => {
    const res = await auth(
      portariaToken,
      request(app.getHttpServer())
        .post(ENCOMENDAS_URL)
        .send({
          uuid_usuario: UUID_MORADOR,
          recebido_por_uuid_usuario: UUID_PORTARIA,
          descricao: 'Encomenda com base64 vazio',
          imagem_base64: '',
          imagem: {
            nome: 'arquivo.jpeg',
            tipo: 'jpeg',
            tamanho: 100,
          },
        }),
    ).expect(201);

    const imagens = await knex('imagens')
      .where({
        uuid_referencia: res.body.uuid as string,
        tabela_referencia: 'encomendas',
      })
      .whereNull('deleted_at')
      .select('uuid');

    expect(imagens).toHaveLength(0);
  });

  it('POST /encomendas deve criar encomenda com imagem pela portaria e persistir a imagem', async () => {
    const res = await auth(
      portariaToken,
      request(app.getHttpServer())
        .post(ENCOMENDAS_URL)
        .send({
          uuid_usuario: UUID_MORADOR,
          recebido_por_uuid_usuario: UUID_PORTARIA,
          descricao: 'Caixa',
          ...buildImagemPayload(),
        }),
    ).expect(201);

    expect(res.body.uuid).toBeDefined();
    expect(res.body.status).toBe('aguardando retirada');

    encomendaComImagemUuid = res.body.uuid as string;

    const imagensDB = await knex('imagens')
      .where({
        uuid_referencia: encomendaComImagemUuid,
        tabela_referencia: 'encomendas',
      })
      .whereNull('deleted_at')
      .select('*');

    expect(imagensDB).toHaveLength(1);
    expect(imagensDB[0].tipo).toBe('jpeg');
    expect(imagensDB[0].status_momento_captura).toBe('recebida');
    expect(imagensDB[0].nome_original).toBe('encomenda_test.jpeg');
    expect(imagensDB[0].altura).toBe(1280);
    expect(imagensDB[0].largura).toBe(960);
    expect(String(imagensDB[0].latitude)).toContain('37.421');
    expect(String(imagensDB[0].longitude)).toContain('-122.084');
    expect(Number(imagensDB[0].accuracy)).toBe(5);

    const caminhoAbsoluto = join(process.cwd(), imagensDB[0].caminho as string);
    expect(existsSync(caminhoAbsoluto)).toBe(true);

    imagemCriadaViaEncomendaUuid = imagensDB[0].uuid as string;
  });

  it('PATCH /encomendas/:id/update-status com retirada deve persistir imagem com momento de captura retirada', async () => {
    const res = await auth(
      portariaToken,
      request(app.getHttpServer())
        .patch(`${ENCOMENDAS_URL}/${encomendaComImagemUuid}/update-status`)
        .send({
          status: 'retirada',
          entregue_para_uuid_usuario: UUID_MORADOR,
          ...buildImagemPayload(),
        }),
    ).expect(200);

    expect(res.body.uuid).toBe(encomendaComImagemUuid);
    expect(res.body.status).toBe('retirada');

    const imagensDB = await knex('imagens')
      .where({
        uuid_referencia: encomendaComImagemUuid,
        tabela_referencia: 'encomendas',
      })
      .whereNull('deleted_at')
      .select('*');

    expect(imagensDB).toHaveLength(2);
    expect(
      imagensDB.some((imagem) => imagem.status_momento_captura === 'recebida'),
    ).toBe(true);
    expect(
      imagensDB.some((imagem) => imagem.status_momento_captura === 'retirada'),
    ).toBe(true);
    expect(imagensDB.every((imagem) => imagem.tipo === 'jpeg')).toBe(true);
  });

  it('GET /encomendas/:id deve incluir o array imagens no retorno com a imagem criada', async () => {
    const res = await auth(
      portariaToken,
      request(app.getHttpServer()).get(
        `${ENCOMENDAS_URL}/${encomendaComImagemUuid}`,
      ),
    ).expect(200);

    expect(res.body.uuid).toBe(encomendaComImagemUuid);
    expect(Array.isArray(res.body.imagens)).toBe(true);
    expect(res.body.imagens).toHaveLength(2);
    expect(res.body.imagens[0].tipo).toBe('jpeg');
    expect(res.body.imagens[0].nome_original).toBe('encomenda_test.jpeg');
    expect(res.body.imagens[0].uuid_referencia).toBe(encomendaComImagemUuid);
  });

  it('GET /encomendas retorna imagens para todas as encomendas no perfil portaria', async () => {
    const res = await auth(
      portariaToken,
      request(app.getHttpServer()).get(ENCOMENDAS_URL),
    ).expect(200);

    expect(Array.isArray(res.body)).toBe(true);
    const comImagem = res.body.find(
      (item: { uuid: string }) => item.uuid === encomendaComImagemUuid,
    );
    expect(comImagem).toBeDefined();
    expect(Array.isArray(comImagem.imagens)).toBe(true);
    expect(comImagem.imagens.length).toBeGreaterThanOrEqual(1);
  });

  it('GET /encomendas/:id deve retornar imagens vazio para encomenda sem imagem', async () => {
    const res = await auth(
      adminToken,
      request(app.getHttpServer()).get(
        `${ENCOMENDAS_URL}/${UUID_ENCOMENDA_SEM_IMAGEM}`,
      ),
    ).expect(200);

    expect(Array.isArray(res.body.imagens)).toBe(true);
    expect(res.body.imagens).toHaveLength(0);
  });
});
