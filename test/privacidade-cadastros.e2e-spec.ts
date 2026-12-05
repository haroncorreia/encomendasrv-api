import { randomUUID } from 'crypto';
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
  inserirEncomendaFixture,
  inserirImagemFixture,
  inserirUnidadeFixture,
  inserirUsuarioFixture,
  removerFixtureDoisCondominios,
  tokenDoUsuarioFixture,
  UnidadeFixture,
  UsuarioFixture,
} from './utils/e2e-dois-condominios';

type Objeto = Record<string, unknown>;

/**
 * Privacidade da autoria nos demais cadastros (spec
 * `privacidade-dados-em-respostas`, change `ocultar-autoria-e-dados-internos`,
 * card #239, Issue #230): notificações, transportadoras, unidades, imagens e
 * device tokens gravados pelo `super` chegam com "plataforma" em
 * `created_by`, `updated_by` e `deleted_by` para admin, portaria e morador,
 * conforme o que cada perfil já pode ler; o `super` vê o e-mail. Os literais
 * de sistema (`system@cron`) passam como estão. O A é o condomínio do seed; o
 * `super` autor é um usuário de perfil `super` de verdade no banco, e os
 * leitores são usuários dedicados do A, removidos no teardown da fixture.
 */
describe('Privacidade da autoria nos cadastros (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let jwtService: JwtService;
  let configService: ConfigService;
  let fx: FixtureDoisCondominios;

  let superAutor: UsuarioFixture;
  /** Unidade do A com a autoria do `super`, a do morador dedicado. */
  let unidadeDoSuper: UnidadeFixture;
  let admin: UsuarioFixture;
  let portaria: UsuarioFixture;
  let morador: UsuarioFixture;

  const tokens = {} as Record<
    'super' | 'admin' | 'portaria' | 'morador',
    string
  >;

  const http = () => request(app.getHttpServer());
  const comToken = (token: string, req: request.Test) =>
    req.set('Authorization', `Bearer ${token}`);
  const ler = async (token: string, caminho: string, query: Objeto = {}) =>
    (await comToken(token, http().get(caminho).query(query)).expect(200))
      .body as unknown;

  const itemDaLista = (corpo: unknown, uuid: string): Objeto => {
    const item = (corpo as Objeto[]).find((registro) => registro.uuid === uuid);
    if (!item) {
      throw new Error(`Registro ${uuid} não veio na lista.`);
    }
    return item;
  };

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

    superAutor = await inserirUsuarioFixture(knex, fx, {
      perfil: 'super',
      condominio: null,
      aprovado: true,
      rotulo: 'privcadsuper',
    });

    unidadeDoSuper = await inserirUnidadeFixture(knex, fx, {
      condominio: fx.condominioA,
      codigo: 'PC01',
    });
    await knex('unidades')
      .where({ uuid: unidadeDoSuper.uuid })
      .update({ created_by: superAutor.email, updated_by: superAutor.email });

    const doA = { ...fx.condominioA, unidade: unidadeDoSuper };
    admin = await inserirUsuarioFixture(knex, fx, {
      perfil: 'admin',
      condominio: doA,
      aprovado: true,
      rotulo: 'privcadadmin',
    });
    portaria = await inserirUsuarioFixture(knex, fx, {
      perfil: 'portaria',
      condominio: doA,
      aprovado: true,
      rotulo: 'privcadportaria',
    });
    morador = await inserirUsuarioFixture(knex, fx, {
      perfil: 'morador',
      condominio: doA,
      aprovado: true,
      rotulo: 'privcadmorador',
    });

    for (const [perfil, usuario] of [
      ['super', superAutor],
      ['admin', admin],
      ['portaria', portaria],
      ['morador', morador],
    ] as const) {
      tokens[perfil] = tokenDoUsuarioFixture(
        jwtService,
        configService,
        usuario,
      );
    }
  });

  afterAll(async () => {
    if (fx) {
      await removerFixtureDoisCondominios(knex, fx);
    }
    await app.close();
    await knex.destroy();
  });

  describe('notificações', () => {
    const notificacoes = {} as Record<
      'admin' | 'portaria' | 'morador' | 'cron',
      string
    >;

    beforeAll(async () => {
      const inserir = async (dono: UsuarioFixture, autor: string) => {
        const uuid = randomUUID();
        await knex('notificacoes').insert({
          uuid,
          uuid_usuario: dono.uuid,
          uuid_encomenda: null,
          tipo: 'ALERTA_SISTEMA',
          titulo: 'Notificação do e2e de privacidade',
          mensagem: 'Gravada para o e2e de privacidade',
          canal: 'app',
          enviado_em: new Date(),
          created_by: autor,
          updated_by: autor,
        });
        return uuid;
      };

      notificacoes.admin = await inserir(admin, superAutor.email);
      notificacoes.portaria = await inserir(portaria, superAutor.email);
      notificacoes.morador = await inserir(morador, superAutor.email);
      notificacoes.cron = await inserir(morador, 'system@cron');
    });

    it('Morador lê as próprias: em GET /notificacoes, /not-read, /filter e /:id, a do super traz "plataforma" e a do cron continua "system@cron"', async () => {
      const lista = await ler(tokens.morador, '/notificacoes');
      const naoLidas = await ler(tokens.morador, '/notificacoes/not-read');
      const filtradas = await ler(tokens.morador, '/notificacoes/filter', {
        tipo: 'ALERTA_SISTEMA',
      });
      const porId = await ler(
        tokens.morador,
        `/notificacoes/${notificacoes.morador}`,
      );

      for (const corpo of [lista, naoLidas, filtradas]) {
        expect(itemDaLista(corpo, notificacoes.morador)).toMatchObject({
          created_by: 'plataforma',
          updated_by: 'plataforma',
        });
        expect(itemDaLista(corpo, notificacoes.cron).created_by).toBe(
          'system@cron',
        );
      }
      expect(porId).toMatchObject({ created_by: 'plataforma' });
    });

    it('Admin marca como lida: o retorno de PATCH /notificacoes/:id/mark-as-read traz created_by "plataforma" e o próprio e-mail em updated_by', async () => {
      expect(
        itemDaLista(
          await ler(tokens.admin, '/notificacoes'),
          notificacoes.admin,
        ).created_by,
      ).toBe('plataforma');

      const res = await comToken(
        tokens.admin,
        http().patch(`/notificacoes/${notificacoes.admin}/mark-as-read`),
      ).expect(200);

      expect(res.body.created_by).toBe('plataforma');
      expect(res.body.updated_by).toBe(admin.email);
    });

    it('Portaria marca em lote: o retorno de PATCH /notificacoes/mark-as-read traz created_by "plataforma"', async () => {
      const res = await comToken(
        tokens.portaria,
        http()
          .patch('/notificacoes/mark-as-read')
          .send({ uuids_notificacoes: [notificacoes.portaria] }),
      ).expect(200);

      expect(res.body).toEqual([
        expect.objectContaining({
          uuid: notificacoes.portaria,
          created_by: 'plataforma',
          updated_by: portaria.email,
        }),
      ]);
    });

    it('Super vê o e-mail; depois de ele excluir, o retorno da restauração pelo admin traz created_by "plataforma" e deleted_by null', async () => {
      const doSuper = await ler(
        tokens.super,
        `/notificacoes/${notificacoes.morador}`,
      );
      expect(doSuper).toMatchObject({ created_by: superAutor.email });

      await comToken(
        tokens.super,
        http().delete(`/notificacoes/${notificacoes.morador}`),
      ).expect(204);

      const res = await comToken(
        tokens.admin,
        http().patch(`/notificacoes/${notificacoes.morador}/restore`),
      ).expect(200);

      expect(res.body.created_by).toBe('plataforma');
      expect(res.body.deleted_by).toBeNull();
      expect(res.body.updated_by).toBe(admin.email);
    });
  });

  describe('transportadoras', () => {
    let transportadora: string;

    it('o super cria uma transportadora no A; o retorno dele traz o próprio e-mail', async () => {
      const res = await comToken(
        tokens.super,
        http()
          .post('/transportadoras')
          .send({
            nome: `Privacidade ${fx.sufixo}`,
            uuid_condominio: fx.condominioA.uuid,
          }),
      ).expect(201);
      transportadora = res.body.uuid;
      fx.transportadorasCriadas.push(transportadora);

      expect(res.body.created_by).toBe(superAutor.email);
    });

    it('Admin lê a transportadora do super: GET /transportadoras e /:id trazem created_by e updated_by "plataforma"; portaria e morador continuam sem autoria', async () => {
      const leituras = [
        itemDaLista(
          await ler(tokens.admin, '/transportadoras'),
          transportadora,
        ),
        (await ler(
          tokens.admin,
          `/transportadoras/${transportadora}`,
        )) as Objeto,
      ];
      for (const registro of leituras) {
        expect(registro).toMatchObject({
          created_by: 'plataforma',
          updated_by: 'plataforma',
        });
      }

      for (const token of [tokens.portaria, tokens.morador]) {
        const registro = itemDaLista(
          await ler(token, '/transportadoras'),
          transportadora,
        );
        expect(registro).not.toHaveProperty('created_by');
      }
    });

    it('Admin vê a exclusão feita pelo super: em GET /transportadoras/removed, deleted_by e created_by são "plataforma"; o super vê o e-mail', async () => {
      await comToken(
        tokens.super,
        http().delete(`/transportadoras/${transportadora}`),
      ).expect(204);

      const doAdmin = itemDaLista(
        await ler(tokens.admin, '/transportadoras/removed'),
        transportadora,
      );
      const doSuper = itemDaLista(
        await ler(tokens.super, '/transportadoras/removed'),
        transportadora,
      );

      expect(doAdmin).toMatchObject({
        created_by: 'plataforma',
        updated_by: 'plataforma',
        deleted_by: 'plataforma',
      });
      expect(doSuper.deleted_by).toBe(superAutor.email);
    });

    it('os retornos de restaurar e de editar do admin trazem created_by "plataforma" e o próprio e-mail em updated_by', async () => {
      const restaurada = await comToken(
        tokens.admin,
        http().patch(`/transportadoras/${transportadora}/restore`),
      ).expect(200);
      const editada = await comToken(
        tokens.admin,
        http()
          .patch(`/transportadoras/${transportadora}`)
          .send({ nome: `Privacidade editada ${fx.sufixo}` }),
      ).expect(200);

      for (const res of [restaurada, editada]) {
        expect(res.body.created_by).toBe('plataforma');
        expect(res.body.updated_by).toBe(admin.email);
        expect(res.body.deleted_by).toBeNull();
      }
    });
  });

  describe('unidades', () => {
    it('o super exclui e restaura a unidade; admin e portaria (GET /unidades, /filter e /:id) e o morador dela (GET /unidades/:id) recebem created_by e updated_by "plataforma"', async () => {
      await comToken(
        tokens.super,
        http().delete(`/unidades/${unidadeDoSuper.uuid}`),
      ).expect(204);
      await comToken(
        tokens.super,
        http().patch(`/unidades/${unidadeDoSuper.uuid}/restore`),
      ).expect(200);

      const leituras: Objeto[] = [];
      for (const token of [tokens.admin, tokens.portaria]) {
        leituras.push(
          itemDaLista(
            // A unidade mais recente do A: vem na primeira página.
            await ler(token, '/unidades'),
            unidadeDoSuper.uuid,
          ),
          itemDaLista(
            await ler(token, '/unidades/filter', {
              unidade: unidadeDoSuper.codigo,
            }),
            unidadeDoSuper.uuid,
          ),
          (await ler(token, `/unidades/${unidadeDoSuper.uuid}`)) as Objeto,
        );
      }
      leituras.push(
        (await ler(
          tokens.morador,
          `/unidades/${unidadeDoSuper.uuid}`,
        )) as Objeto,
      );

      for (const unidade of leituras) {
        expect(unidade).toMatchObject({
          created_by: 'plataforma',
          updated_by: 'plataforma',
          deleted_by: null,
        });
      }

      const doSuper = (await ler(
        tokens.super,
        `/unidades/${unidadeDoSuper.uuid}`,
      )) as Objeto;
      expect(doSuper.updated_by).toBe(superAutor.email);
    });

    it('o retorno da restauração pelo admin traz created_by "plataforma" e o próprio e-mail em updated_by', async () => {
      await comToken(
        tokens.admin,
        http().delete(`/unidades/${unidadeDoSuper.uuid}`),
      ).expect(204);

      const res = await comToken(
        tokens.admin,
        http().patch(`/unidades/${unidadeDoSuper.uuid}/restore`),
      ).expect(200);

      expect(res.body.created_by).toBe('plataforma');
      expect(res.body.updated_by).toBe(admin.email);
    });
  });

  describe('imagens', () => {
    let imagem: string;

    beforeAll(async () => {
      const encomenda = await inserirEncomendaFixture(knex, fx, {
        titular: morador,
        uuidCondominio: fx.condominioA.uuid,
        uuidUnidade: unidadeDoSuper.uuid,
        rotulo: 'privcadimagem',
      });
      imagem = await inserirImagemFixture(knex, fx, {
        uuidReferencia: encomenda,
        conteudo: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
      });
      await knex('imagens')
        .where({ uuid: imagem })
        .update({ created_by: superAutor.email, updated_by: superAutor.email });
    });

    it('Admin restaura a foto gravada pelo super: o retorno traz created_by "plataforma" e o próprio e-mail em updated_by; o super vê o e-mail em GET /imagens/:id', async () => {
      await comToken(tokens.admin, http().delete(`/imagens/${imagem}`)).expect(
        204,
      );

      const res = await comToken(
        tokens.admin,
        http().patch(`/imagens/${imagem}/restore`),
      ).expect(200);

      expect(res.body.created_by).toBe('plataforma');
      expect(res.body.updated_by).toBe(admin.email);

      const doSuper = (await ler(tokens.super, `/imagens/${imagem}`)) as Objeto;
      expect(doSuper.created_by).toBe(superAutor.email);
    });
  });

  describe('device tokens', () => {
    const token = `privacidade-${randomUUID()}`;

    afterAll(async () => {
      await knex('device_tokens').where({ token }).del();
    });

    it('Token registrado pelo super e reatribuído: o retorno de POST /device-tokens do morador, do admin e da portaria traz created_by "plataforma" e o próprio e-mail em updated_by', async () => {
      const doSuper = await comToken(
        tokens.super,
        http().post('/device-tokens').send({ token, platform: 'android' }),
      ).expect(201);
      expect(doSuper.body.created_by).toBe(superAutor.email);

      for (const [perfil, usuario] of [
        ['morador', morador],
        ['admin', admin],
        ['portaria', portaria],
      ] as const) {
        const res = await comToken(
          tokens[perfil],
          http().post('/device-tokens').send({ token, platform: 'android' }),
        ).expect(201);

        expect(res.body.uuid_usuario).toBe(usuario.uuid);
        expect(res.body.created_by).toBe('plataforma');
        expect(res.body.updated_by).toBe(usuario.email);
      }
    });
  });
});
