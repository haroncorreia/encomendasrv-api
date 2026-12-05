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
  CondominioFixture,
  criarFixtureDoisCondominios,
  FixtureDoisCondominios,
  inserirUnidadeFixture,
  inserirUsuarioFixture,
  removerFixtureDoisCondominios,
  tokenDoUsuarioFixture,
  UnidadeFixture,
  UsuarioFixture,
} from './utils/e2e-dois-condominios';

const BASE_URL = '/usuarios';

/** O que quem não é `super` recebe do condomínio embutido. */
const CAMPOS_NEGOCIO_CONDOMINIO = [
  'uuid',
  'nome',
  'cnpj',
  'cep',
  'endereco',
  'bairro',
  'cidade',
  'uf',
  'telefone',
  'email',
].sort();

interface UsuarioResposta {
  uuid: string;
  perfil: string;
  created_by: string;
  updated_by: string;
  deleted_by: string | null;
  condominio: Record<string, unknown> | null;
  unidade: Record<string, unknown> | null;
  aprovado_por: Record<string, unknown> | null;
}

/**
 * Privacidade nas respostas de `/usuarios*` (spec
 * `privacidade-dados-em-respostas`, change `ocultar-autoria-e-dados-internos`,
 * card #239, Issues #230, #193 e #223): para admin, portaria e morador, a
 * autoria do `super` vem como "plataforma", o condomínio embutido só com os
 * campos de negócio e o aprovador reduzido; o `super` continua vendo tudo. O A
 * é o condomínio do seed; o `super` autor é um usuário de perfil `super` de
 * verdade no banco, porque o mascaramento lê o perfil do cadastro.
 */
describe('Privacidade nas respostas de /usuarios (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let jwtService: JwtService;
  let configService: ConfigService;
  let fx: FixtureDoisCondominios;

  let superAutor: UsuarioFixture;
  let tokenSuper: string;
  let superExcluido: UsuarioFixture;
  /** Unidade do A com a autoria do `super` (e-mail e uuid). */
  let unidadeDoSuper: UnidadeFixture;
  let condominioAComUnidadeDoSuper: CondominioFixture;
  /**
   * Campos de negócio do A como estão no banco: outros e2e alteram o
   * cadastro do condomínio do seed (o endereço, por exemplo), por isso a
   * referência é lida no início deste arquivo, e não fixa.
   */
  let negocioDoA: Record<string, unknown>;

  let alvoDoSuper: UsuarioFixture;
  let porteiroDoSuper: UsuarioFixture;
  let alvoDoAdmin: UsuarioFixture;
  let outroAdmin: UsuarioFixture;
  let tokenOutroAdmin: string;
  let aprovadoPeloOutroAdmin: UsuarioFixture;
  let excluidoPeloOutroAdmin: UsuarioFixture;
  let moradorProprio: UsuarioFixture;
  let tokenMoradorProprio: string;
  let pendente: UsuarioFixture;

  const http = () => request(app.getHttpServer());
  const token = (usuario: UsuarioFixture) =>
    tokenDoUsuarioFixture(jwtService, configService, usuario);
  const comToken = (tokenAcesso: string, req: request.Test) =>
    req.set('Authorization', `Bearer ${tokenAcesso}`);

  const ler = async (tokenAcesso: string, caminho: string) =>
    comToken(tokenAcesso, http().get(`${BASE_URL}${caminho}`)).expect(200);

  /** O usuário `uuid` numa listagem de `/usuarios*`. */
  const naLista = async (
    tokenAcesso: string,
    caminho: string,
    uuid: string,
  ): Promise<UsuarioResposta> => {
    const res = await ler(tokenAcesso, caminho);
    const item = (res.body as UsuarioResposta[]).find((u) => u.uuid === uuid);
    if (!item) {
      throw new Error(`Usuário ${uuid} não veio em GET ${BASE_URL}${caminho}.`);
    }
    return item;
  };

  const porId = async (tokenAcesso: string, uuid: string) =>
    (await ler(tokenAcesso, `/${uuid}`)).body as UsuarioResposta;

  const chavesDe = (objeto: unknown) =>
    Object.keys(objeto as Record<string, unknown>).sort();

  /**
   * Tipo de cada campo de primeiro nível, como um app antigo o distingue
   * (requisito "Formato das respostas preservado"): objeto, string, `null`...
   */
  const tiposDe = (objeto: unknown) =>
    Object.fromEntries(
      Object.entries(objeto as Record<string, unknown>).map(
        ([chave, valor]) => [
          chave,
          valor === null
            ? 'null'
            : Array.isArray(valor)
              ? 'array'
              : typeof valor,
        ],
      ),
    );

  /**
   * Condomínio embutido como admin, portaria e morador o recebem: só os
   * campos de negócio, com os valores do banco (o endereço, que a tela de
   * perfil dos apps lê, inclusive).
   */
  const esperarCondominioDeNegocio = (usuario: UsuarioResposta) => {
    expect(chavesDe(usuario.condominio)).toEqual(CAMPOS_NEGOCIO_CONDOMINIO);
    expect(usuario.condominio).toEqual(negocioDoA);
  };

  /** Leitura, por quem não é super, do alvo que o super aprovou. */
  const esperarVisaoDoAlvoDoSuper = (usuario: UsuarioResposta) => {
    esperarCondominioDeNegocio(usuario);
    expect(usuario.aprovado_por).toEqual({
      uuid: superAutor.uuid,
      nome: 'Plataforma',
    });
    expect(usuario.unidade).toMatchObject({
      uuid: unidadeDoSuper.uuid,
      created_by: 'plataforma',
      updated_by: 'plataforma',
    });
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

    negocioDoA = await knex('condominios')
      .where({ uuid: fx.condominioA.uuid })
      .first<Record<string, unknown>>(CAMPOS_NEGOCIO_CONDOMINIO);
    expect(negocioDoA.endereco).toEqual(expect.any(String));

    superAutor = await inserirUsuarioFixture(knex, fx, {
      perfil: 'super',
      condominio: null,
      aprovado: true,
      rotulo: 'privsuper',
    });
    tokenSuper = token(superAutor);
    superExcluido = await inserirUsuarioFixture(knex, fx, {
      perfil: 'super',
      condominio: null,
      aprovado: true,
      excluido: true,
      rotulo: 'privsuperexcl',
    });

    unidadeDoSuper = await inserirUnidadeFixture(knex, fx, {
      condominio: fx.condominioA,
      codigo: 'PV01',
    });
    await knex('unidades')
      .where({ uuid: unidadeDoSuper.uuid })
      .update({ created_by: superAutor.email, updated_by: superAutor.uuid });
    condominioAComUnidadeDoSuper = {
      ...fx.condominioA,
      unidade: unidadeDoSuper,
    };

    const novo = (
      perfil: 'morador' | 'portaria' | 'admin',
      aprovado: boolean,
      rotulo: string,
    ) =>
      inserirUsuarioFixture(knex, fx, {
        perfil,
        condominio: condominioAComUnidadeDoSuper,
        aprovado,
        rotulo,
      });

    alvoDoSuper = await novo('morador', false, 'privalvosuper');
    porteiroDoSuper = await novo('portaria', false, 'privporteiro');
    alvoDoAdmin = await novo('morador', false, 'privalvoadmin');
    // Autoria de um super que já foi excluído: continua mascarada.
    await knex('usuarios')
      .where({ uuid: alvoDoAdmin.uuid })
      .update({ created_by: superExcluido.email });
    outroAdmin = await novo('admin', true, 'privoutroadmin');
    tokenOutroAdmin = token(outroAdmin);
    aprovadoPeloOutroAdmin = await novo('morador', false, 'privaprovoutro');
    excluidoPeloOutroAdmin = await novo('morador', true, 'privexcloutro');
    moradorProprio = await novo('morador', true, 'privproprio');
    tokenMoradorProprio = token(moradorProprio);
    pendente = await novo('morador', false, 'privpendente');
  });

  afterAll(async () => {
    if (fx) {
      await removerFixtureDoisCondominios(knex, fx);
    }
    await app.close();
    await knex.destroy();
  });

  describe('usuário aprovado, excluído e restaurado pelo super (2.1)', () => {
    it('Autoria gravada por uuid: o super aprova, e o admin (GET /usuarios/:id e /moradores) e a portaria (/moradores) recebem updated_by "plataforma", aprovado_por {uuid, nome: "Plataforma"}, o condomínio só de negócio e a unidade sem a autoria do super', async () => {
      await comToken(
        tokenSuper,
        http().patch(`${BASE_URL}/${alvoDoSuper.uuid}/aprove-user`),
      ).expect(200);

      const leituras = [
        await porId(fx.tokens.adminA, alvoDoSuper.uuid),
        await naLista(fx.tokens.adminA, '/moradores', alvoDoSuper.uuid),
        await naLista(fx.tokens.portariaA, '/moradores', alvoDoSuper.uuid),
      ];

      for (const usuario of leituras) {
        esperarVisaoDoAlvoDoSuper(usuario);
        expect(usuario.updated_by).toBe('plataforma');
      }
    });

    it('Super vê tudo como hoje: GET /usuarios/:id do super traz o uuid dele em updated_by, o aprovador completo sem credenciais e o condomínio com status e autoria', async () => {
      const usuario = await porId(tokenSuper, alvoDoSuper.uuid);

      expect(usuario.updated_by).toBe(superAutor.uuid);
      expect(usuario.aprovado_por).toMatchObject({
        uuid: superAutor.uuid,
        email: superAutor.email,
        perfil: 'super',
      });
      expect(usuario.aprovado_por).toHaveProperty('cpf_cnpj');
      expect(usuario.aprovado_por).not.toHaveProperty('senha');
      expect(usuario.condominio).toHaveProperty('status');
      expect(usuario.condominio).toHaveProperty('cadastro_publico');
      expect(usuario.condominio).toHaveProperty('created_by');
      expect(usuario.unidade).toMatchObject({
        created_by: superAutor.email,
        updated_by: superAutor.uuid,
      });
    });

    it('Admin vê usuário excluído pelo super: GET /usuarios/removed do admin traz deleted_by e updated_by "plataforma"; o super vê o e-mail', async () => {
      await comToken(
        tokenSuper,
        http().delete(`${BASE_URL}/${alvoDoSuper.uuid}`),
      ).expect(204);

      const doAdmin = await naLista(
        fx.tokens.adminA,
        '/removed',
        alvoDoSuper.uuid,
      );
      const doSuper = await naLista(tokenSuper, '/removed', alvoDoSuper.uuid);

      esperarVisaoDoAlvoDoSuper(doAdmin);
      expect(doAdmin.deleted_by).toBe('plataforma');
      expect(doAdmin.updated_by).toBe('plataforma');
      expect(doSuper.deleted_by).toBe(superAutor.email);
    });

    it('Depois da restauração pelo super: o admin e a portaria leem updated_by "plataforma" e deleted_by null, como gravado', async () => {
      await comToken(
        tokenSuper,
        http().patch(`${BASE_URL}/${alvoDoSuper.uuid}/restore`),
      ).expect(204);

      const leituras = [
        await porId(fx.tokens.adminA, alvoDoSuper.uuid),
        await naLista(fx.tokens.portariaA, '/moradores', alvoDoSuper.uuid),
      ];

      for (const usuario of leituras) {
        esperarVisaoDoAlvoDoSuper(usuario);
        expect(usuario.updated_by).toBe('plataforma');
        expect(usuario.deleted_by).toBeNull();
      }
    });

    it('Admin lista os usuários: em GET /usuarios, o usuário aprovado, excluído e restaurado pelo super vem com updated_by "plataforma", deleted_by null, aprovado_por {uuid, nome: "Plataforma"}, o condomínio só de negócio e a unidade sem a autoria do super', async () => {
      const usuario = await naLista(fx.tokens.adminA, '', alvoDoSuper.uuid);

      esperarVisaoDoAlvoDoSuper(usuario);
      expect(usuario.updated_by).toBe('plataforma');
      expect(usuario.deleted_by).toBeNull();
    });

    it('Formato das respostas preservado: para o mesmo usuário, GET /usuarios/:id do admin e do super trazem as mesmas chaves de primeiro nível, com os mesmos tipos (null onde o super recebe null)', async () => {
      const doAdmin = await porId(fx.tokens.adminA, alvoDoSuper.uuid);
      const doSuper = await porId(tokenSuper, alvoDoSuper.uuid);

      expect(chavesDe(doAdmin)).toEqual(chavesDe(doSuper));
      expect(tiposDe(doAdmin)).toEqual(tiposDe(doSuper));
      // A leitura do admin é a mascarada: muda o conteúdo, não o formato.
      expect(doAdmin.aprovado_por).toEqual({
        uuid: superAutor.uuid,
        nome: 'Plataforma',
      });
      expect(doSuper.aprovado_por).toHaveProperty('email', superAutor.email);
    });

    it('Porteiro aprovado pelo super: GET /usuarios/porteiros do admin e da portaria traz aprovado_por {uuid, nome: "Plataforma"}, updated_by "plataforma" e o condomínio só de negócio', async () => {
      await comToken(
        tokenSuper,
        http().patch(`${BASE_URL}/${porteiroDoSuper.uuid}/aprove-user`),
      ).expect(200);

      for (const tokenLeitor of [fx.tokens.adminA, fx.tokens.portariaA]) {
        const usuario = await naLista(
          tokenLeitor,
          '/porteiros',
          porteiroDoSuper.uuid,
        );

        esperarVisaoDoAlvoDoSuper(usuario);
        expect(usuario.updated_by).toBe('plataforma');
      }
    });
  });

  describe('retorno das escritas do admin (2.1)', () => {
    it('Super excluído continua mascarado: o retorno de aprovar traz created_by "plataforma" (gravado por um super já excluído), aprovado_por {uuid, nome, email} do próprio admin, a unidade sem a autoria do super e o condomínio só de negócio', async () => {
      const res = await comToken(
        fx.tokens.adminA,
        http().patch(`${BASE_URL}/${alvoDoAdmin.uuid}/aprove-user`),
      ).expect(200);
      const usuario = res.body as UsuarioResposta;

      esperarCondominioDeNegocio(usuario);
      expect(usuario.created_by).toBe('plataforma');
      // O uuid do próprio admin, gravado pelo aprovar: nunca mascarado.
      expect(usuario.updated_by).toBe(fx.a.admin.uuid);
      expect(usuario.aprovado_por).toEqual({
        uuid: fx.a.admin.uuid,
        nome: fx.a.admin.nome,
        email: fx.a.admin.email,
      });
      expect(usuario.unidade).toMatchObject({
        created_by: 'plataforma',
        updated_by: 'plataforma',
      });
    });

    it('o retorno de revogar traz aprovado_por null, created_by "plataforma" e o condomínio só de negócio', async () => {
      const res = await comToken(
        fx.tokens.adminA,
        http().patch(`${BASE_URL}/${alvoDoAdmin.uuid}/revoke-user`),
      ).expect(200);
      const usuario = res.body as UsuarioResposta;

      esperarCondominioDeNegocio(usuario);
      expect(usuario.aprovado_por).toBeNull();
      expect(usuario.created_by).toBe('plataforma');
    });

    it('o retorno de PATCH /usuarios/:id/update-role e /unidade traz o condomínio só de negócio e a unidade sem a autoria do super', async () => {
      const papel = await comToken(
        fx.tokens.adminA,
        http()
          .patch(`${BASE_URL}/${alvoDoAdmin.uuid}/update-role`)
          .send({ perfil: 'portaria' }),
      ).expect(200);
      const unidade = await comToken(
        fx.tokens.adminA,
        http()
          .patch(`${BASE_URL}/${alvoDoAdmin.uuid}/unidade`)
          .send({ unidade: unidadeDoSuper.codigo }),
      ).expect(200);

      for (const usuario of [papel.body, unidade.body] as UsuarioResposta[]) {
        esperarCondominioDeNegocio(usuario);
        expect(usuario.created_by).toBe('plataforma');
        expect(usuario.unidade).toMatchObject({
          created_by: 'plataforma',
          updated_by: 'plataforma',
        });
      }
    });
  });

  describe('aprovação e exclusão por outro admin do condomínio (2.2)', () => {
    it('Admin vê aprovação feita por outro admin: aprovado_por é {uuid, nome, email} desse admin, sem cpf_cnpj, rg nem celular', async () => {
      await comToken(
        tokenOutroAdmin,
        http().patch(`${BASE_URL}/${aprovadoPeloOutroAdmin.uuid}/aprove-user`),
      ).expect(200);

      const usuario = await porId(
        fx.tokens.adminA,
        aprovadoPeloOutroAdmin.uuid,
      );

      expect(usuario.aprovado_por).toEqual({
        uuid: outroAdmin.uuid,
        nome: outroAdmin.nome,
        email: outroAdmin.email,
      });
      // Autoria de admin, gravada por uuid: fica como está.
      expect(usuario.updated_by).toBe(outroAdmin.uuid);
    });

    it('Autoria de outro funcionário do condomínio: no /removed do admin, deleted_by é o e-mail do outro admin', async () => {
      await comToken(
        tokenOutroAdmin,
        http().delete(`${BASE_URL}/${excluidoPeloOutroAdmin.uuid}`),
      ).expect(204);

      const usuario = await naLista(
        fx.tokens.adminA,
        '/removed',
        excluidoPeloOutroAdmin.uuid,
      );

      expect(usuario.deleted_by).toBe(outroAdmin.email);
    });
  });

  describe('perfil do morador, pendentes e visão do super', () => {
    it('Morador consulta o próprio perfil: GET /usuarios/:id traz o condomínio com nome e endereço, sem status, motivo_suspensao, status_alterado_*, cadastro_publico nem autoria', async () => {
      const usuario = await porId(tokenMoradorProprio, moradorProprio.uuid);

      esperarCondominioDeNegocio(usuario);
      expect(usuario.condominio?.endereco).toEqual(expect.any(String));
      for (const campo of [
        'status',
        'motivo_suspensao',
        'status_alterado_em',
        'status_alterado_por',
        'cadastro_publico',
        'created_by',
        'updated_by',
        'deleted_by',
      ]) {
        expect(usuario.condominio).not.toHaveProperty(campo);
      }
    });

    it('PATCH /usuarios/:id do próprio morador devolve o condomínio só de negócio e a unidade sem a autoria do super', async () => {
      const res = await comToken(
        tokenMoradorProprio,
        http()
          .patch(`${BASE_URL}/${moradorProprio.uuid}`)
          .send({ nome: moradorProprio.nome }),
      ).expect(200);
      const usuario = res.body as UsuarioResposta;

      esperarCondominioDeNegocio(usuario);
      expect(usuario.updated_by).toBe(moradorProprio.email);
      expect(usuario.unidade).toMatchObject({ created_by: 'plataforma' });
    });

    it('Usuário sem aprovação: na fila de pendentes do admin, aprovado_por continua null e o condomínio vem só de negócio', async () => {
      const usuario = await naLista(
        fx.tokens.adminA,
        '/moradores/pendentes',
        pendente.uuid,
      );

      expect(usuario.aprovado_por).toBeNull();
      esperarCondominioDeNegocio(usuario);
    });

    it('Super vê o condomínio completo: GET /usuarios do super traz status, motivo_suspensao e a autoria do condomínio', async () => {
      const usuario = await naLista(tokenSuper, '', moradorProprio.uuid);

      expect(usuario.condominio).toHaveProperty('status');
      expect(usuario.condominio).toHaveProperty('motivo_suspensao');
      expect(usuario.condominio).toHaveProperty('created_by');
      expect(usuario.unidade).toMatchObject({
        created_by: superAutor.email,
      });
    });
  });
});
