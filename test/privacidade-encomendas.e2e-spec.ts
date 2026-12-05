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

const BASE_URL = '/encomendas';
const EVENTOS_URL = '/encomendas-eventos';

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

type Objeto = Record<string, unknown>;

interface EncomendaResposta {
  uuid: string;
  status: string;
  created_by: string;
  updated_by: string;
  deleted_by: string | null;
  condominio: Objeto | null;
  unidade: Objeto | null;
  usuario: Objeto | null;
  recebido_por_usuario: Objeto | null;
  entregue_por_usuario: Objeto | null;
  entregue_para_usuario: Objeto | null;
  imagens: Objeto[];
}

interface EventoResposta {
  uuid: string;
  uuid_encomenda: string;
  created_by: string;
  updated_by: string;
}

interface Envelope<T> {
  data: T[];
  total: number;
}

/**
 * Privacidade nas respostas de `/encomendas*` e `/encomendas-eventos*` (spec
 * `privacidade-dados-em-respostas`, change `ocultar-autoria-e-dados-internos`,
 * card #239, Issues #230 e #193): para admin, portaria e morador, a autoria do
 * `super` vem como "plataforma", o condomínio embutido só com os campos de
 * negócio e os funcionários do recebimento e da entrega reduzidos pelo perfil
 * de quem lê; o `super` continua vendo tudo. O titular (`usuario`) e o
 * `entregue_para_usuario` não mudam. O A é o condomínio do seed; o `super`
 * autor é um usuário de perfil `super` de verdade no banco.
 */
describe('Privacidade nas respostas de /encomendas (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let jwtService: JwtService;
  let configService: ConfigService;
  let fx: FixtureDoisCondominios;

  let superAutor: UsuarioFixture;
  let tokenSuper: string;
  /** Unidade do A com a autoria do `super`. */
  let unidadeDoSuper: UnidadeFixture;
  let moradorDono: UsuarioFixture;
  let tokenMorador: string;
  /** Segundo porteiro do A, que recebe a encomenda registrada pela portaria. */
  let porteiroDois: UsuarioFixture;

  /** Encomenda prevista, legada, criada pelo `super` antes do #169. */
  let encomendaDoSuper: string;
  /** Foto da encomenda do `super`, gravada por ele. */
  let imagemDoSuper: string;
  /** Encomenda legada do `super` para a baixa administrativa. */
  let encomendaParaBaixa: string;
  /** Encomenda registrada pela portaria, recebida pelo segundo porteiro. */
  let encomendaDaPortaria: string;

  const http = () => request(app.getHttpServer());
  const comToken = (token: string, req: request.Test) =>
    req.set('Authorization', `Bearer ${token}`);

  const encomenda = async (token: string, uuid: string) =>
    (await comToken(token, http().get(`${BASE_URL}/${uuid}`)).expect(200))
      .body as EncomendaResposta;

  /** A encomenda `uuid` numa resposta de lista ou de envelope paginado. */
  const naLista = (corpo: unknown, uuid: string): EncomendaResposta => {
    const lista = Array.isArray(corpo)
      ? (corpo as EncomendaResposta[])
      : (corpo as Envelope<EncomendaResposta>).data;
    const item = lista.find((e) => e.uuid === uuid);
    if (!item) {
      throw new Error(`Encomenda ${uuid} não veio na lista.`);
    }
    return item;
  };

  const eventosDaEncomenda = async (token: string, uuid: string) =>
    (
      await comToken(
        token,
        http().get(`${EVENTOS_URL}/filter`).query({ uuid_encomenda: uuid }),
      ).expect(200)
    ).body as EventoResposta[];

  const chavesDe = (objeto: unknown) => Object.keys(objeto as Objeto).sort();

  /**
   * Tipo de cada campo de primeiro nível, como um app antigo o distingue
   * (requisito "Formato das respostas preservado"): objeto, string, `null`...
   */
  const tiposDe = (objeto: unknown) =>
    Object.fromEntries(
      Object.entries(objeto as Objeto).map(([chave, valor]) => [
        chave,
        valor === null ? 'null' : Array.isArray(valor) ? 'array' : typeof valor,
      ]),
    );

  /** O que admin, portaria e morador recebem de qualquer encomenda. */
  const esperarEncomendaDeQuemNaoESuper = (resposta: EncomendaResposta) => {
    expect(chavesDe(resposta.condominio)).toEqual(CAMPOS_NEGOCIO_CONDOMINIO);
    expect(resposta.unidade).toMatchObject({
      created_by: 'plataforma',
      updated_by: 'plataforma',
    });
    // Fora do escopo: o titular continua como hoje.
    expect(chavesDe(resposta.usuario)).toEqual(
      ['celular', 'email', 'nome', 'perfil', 'uuid', 'uuid_condominio'].sort(),
    );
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
      rotulo: 'privencsuper',
    });
    tokenSuper = tokenDoUsuarioFixture(jwtService, configService, superAutor);

    unidadeDoSuper = await inserirUnidadeFixture(knex, fx, {
      condominio: fx.condominioA,
      codigo: 'PE01',
    });
    await knex('unidades')
      .where({ uuid: unidadeDoSuper.uuid })
      .update({ created_by: superAutor.email, updated_by: superAutor.uuid });

    moradorDono = await inserirUsuarioFixture(knex, fx, {
      perfil: 'morador',
      condominio: { ...fx.condominioA, unidade: unidadeDoSuper },
      aprovado: true,
      rotulo: 'privencdono',
    });
    tokenMorador = tokenDoUsuarioFixture(
      jwtService,
      configService,
      moradorDono,
    );
    porteiroDois = await inserirUsuarioFixture(knex, fx, {
      perfil: 'portaria',
      condominio: fx.condominioA,
      aprovado: true,
      rotulo: 'privencporteiro',
    });

    const legadaDoSuper = async (rotulo: string) => {
      const uuid = await inserirEncomendaFixture(knex, fx, {
        titular: moradorDono,
        uuidCondominio: fx.condominioA.uuid,
        uuidUnidade: unidadeDoSuper.uuid,
        status: 'prevista',
        rotulo,
      });
      await knex('encomendas')
        .where({ uuid })
        .update({ created_by: superAutor.email, updated_by: superAutor.email });
      return uuid;
    };

    encomendaDoSuper = await legadaDoSuper('privencsuper');
    encomendaParaBaixa = await legadaDoSuper('privencbaixa');

    imagemDoSuper = await inserirImagemFixture(knex, fx, {
      uuidReferencia: encomendaDoSuper,
      conteudo: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
    });
    await knex('imagens')
      .where({ uuid: imagemDoSuper })
      .update({ created_by: superAutor.email, updated_by: fx.a.admin.email });
  });

  afterAll(async () => {
    if (fx) {
      await removerFixtureDoisCondominios(knex, fx);
    }
    await app.close();
    await knex.destroy();
  });

  describe('encomenda movimentada pelo super (3.1)', () => {
    it('Encomenda legada do super: a portaria, em GET /encomendas/previstas, recebe created_by e updated_by "plataforma", a unidade sem a autoria do super e o condomínio só de negócio', async () => {
      const res = await comToken(
        fx.tokens.portariaA,
        http().get(`${BASE_URL}/previstas`),
      ).expect(200);
      const prevista = naLista(res.body, encomendaDoSuper);

      esperarEncomendaDeQuemNaoESuper(prevista);
      expect(prevista.created_by).toBe('plataforma');
      expect(prevista.updated_by).toBe('plataforma');
    });

    it('o super marca a encomenda como recebida e registra a retirada; o retorno dele traz o próprio e-mail em updated_by', async () => {
      await comToken(
        tokenSuper,
        http()
          .patch(`${BASE_URL}/${encomendaDoSuper}/update-status`)
          .send({ status: 'recebida' }),
      ).expect(200);

      const res = await comToken(
        tokenSuper,
        http().patch(`${BASE_URL}/${encomendaDoSuper}/update-status`).send({
          status: 'retirada',
          entregue_para_uuid_usuario: moradorDono.uuid,
        }),
      ).expect(200);

      expect(res.body.updated_by).toBe(superAutor.email);
      expect(res.body.recebido_por_uuid_usuario).toBe(superAutor.uuid);
      expect(res.body.entregue_por_uuid_usuario).toBe(superAutor.uuid);
    });

    it('Morador vê a retirada feita pelo super: GET /encomendas e /encomendas/:id trazem updated_by "plataforma", recebido_por_usuario e entregue_por_usuario {nome: "Plataforma"}, a foto do super mascarada e o condomínio só de negócio', async () => {
      const lista = await comToken(tokenMorador, http().get(BASE_URL)).expect(
        200,
      );
      const leituras = [
        naLista(lista.body, encomendaDoSuper),
        await encomenda(tokenMorador, encomendaDoSuper),
      ];

      for (const resposta of leituras) {
        esperarEncomendaDeQuemNaoESuper(resposta);
        expect(resposta.created_by).toBe('plataforma');
        expect(resposta.updated_by).toBe('plataforma');
        expect(resposta.recebido_por_usuario).toEqual({ nome: 'Plataforma' });
        expect(resposta.entregue_por_usuario).toEqual({ nome: 'Plataforma' });
        expect(resposta.imagens).toEqual([
          expect.objectContaining({
            uuid: imagemDoSuper,
            created_by: 'plataforma',
            updated_by: fx.a.admin.email,
          }),
        ]);
        // Fora do escopo: quem retirou continua como hoje.
        expect(resposta.entregue_para_usuario).toMatchObject({
          uuid: moradorDono.uuid,
          email: moradorDono.email,
        });
      }
    });

    it('Morador lê o histórico: os eventos gravados pelo super, em /encomendas-eventos/filter e /encomendas-eventos/:id, trazem created_by e updated_by "plataforma"', async () => {
      const eventos = await eventosDaEncomenda(tokenMorador, encomendaDoSuper);

      expect(eventos.length).toBeGreaterThanOrEqual(3);
      for (const evento of eventos) {
        expect(evento.created_by).toBe('plataforma');
        expect(evento.updated_by).toBe('plataforma');
      }

      const umEvento = await comToken(
        tokenMorador,
        http().get(`${EVENTOS_URL}/${eventos[0].uuid}`),
      ).expect(200);
      expect(umEvento.body.created_by).toBe('plataforma');
    });

    it('Portaria vê a retirada feita pelo super: GET /encomendas/:id, /encomendas/filter e o envelope paginado trazem recebido_por_usuario e entregue_por_usuario {uuid, nome: "Plataforma"}; o histórico paginado traz "plataforma"', async () => {
      const paginada = await comToken(
        fx.tokens.portariaA,
        http().get(BASE_URL).query({ paginate: true }),
      ).expect(200);
      const filtrada = await comToken(
        fx.tokens.portariaA,
        http().get(`${BASE_URL}/filter`).query({ uuid: encomendaDoSuper }),
      ).expect(200);
      const leituras = [
        await encomenda(fx.tokens.portariaA, encomendaDoSuper),
        naLista(paginada.body, encomendaDoSuper),
        naLista(filtrada.body, encomendaDoSuper),
      ];

      const plataforma = { uuid: superAutor.uuid, nome: 'Plataforma' };
      for (const resposta of leituras) {
        esperarEncomendaDeQuemNaoESuper(resposta);
        expect(resposta.updated_by).toBe('plataforma');
        expect(resposta.recebido_por_usuario).toEqual(plataforma);
        expect(resposta.entregue_por_usuario).toEqual(plataforma);
      }

      const historico = await comToken(
        fx.tokens.portariaA,
        http()
          .get(EVENTOS_URL)
          .query({ paginate: true, busca: encomendaDoSuper }),
      ).expect(200);
      const eventos = (historico.body as Envelope<EventoResposta>).data.filter(
        (evento) => evento.uuid_encomenda === encomendaDoSuper,
      );
      expect(eventos.length).toBeGreaterThanOrEqual(3);
      for (const evento of eventos) {
        expect(evento.created_by).toBe('plataforma');
      }
    });

    it('Super vê tudo como hoje: o e-mail dele em updated_by e nos eventos, os funcionários com e-mail e celular, e o condomínio com status', async () => {
      const resposta = await encomenda(tokenSuper, encomendaDoSuper);

      expect(resposta.updated_by).toBe(superAutor.email);
      expect(resposta.recebido_por_usuario).toMatchObject({
        uuid: superAutor.uuid,
        email: superAutor.email,
        perfil: 'super',
      });
      expect(resposta.recebido_por_usuario).toHaveProperty('celular');
      expect(resposta.condominio).toHaveProperty('status');
      expect(resposta.unidade).toMatchObject({
        created_by: superAutor.email,
      });
      expect(resposta.imagens[0].created_by).toBe(superAutor.email);

      const eventos = await eventosDaEncomenda(tokenSuper, encomendaDoSuper);
      expect(eventos.every((e) => e.created_by === superAutor.email)).toBe(
        true,
      );
    });

    it('Formato das respostas preservado: para a mesma encomenda, GET /encomendas/:id do morador e do super trazem as mesmas chaves de primeiro nível, com os mesmos tipos (null onde o super recebe null)', async () => {
      const doMorador = await encomenda(tokenMorador, encomendaDoSuper);
      const doSuper = await encomenda(tokenSuper, encomendaDoSuper);

      expect(chavesDe(doMorador)).toEqual(chavesDe(doSuper));
      expect(tiposDe(doMorador)).toEqual(tiposDe(doSuper));
      // A leitura do morador é a mascarada: muda o conteúdo, não o formato.
      expect(doMorador.entregue_por_usuario).toEqual({ nome: 'Plataforma' });
      expect(doSuper.entregue_por_usuario).toHaveProperty(
        'email',
        superAutor.email,
      );
    });
  });

  describe('retornos de escrita sobre encomenda legada do super (3.3)', () => {
    it('PATCH /encomendas/:id do admin devolve created_by "plataforma" e o próprio e-mail em updated_by', async () => {
      const res = await comToken(
        fx.tokens.adminA,
        http()
          .patch(`${BASE_URL}/${encomendaDoSuper}`)
          .send({ descricao: 'Descrição revisada pelo admin' }),
      ).expect(200);

      expect(res.body.created_by).toBe('plataforma');
      expect(res.body.updated_by).toBe(fx.a.admin.email);
    });

    it('a baixa administrativa do admin devolve created_by "plataforma"', async () => {
      const res = await comToken(
        fx.tokens.adminA,
        http()
          .patch(`${BASE_URL}/${encomendaParaBaixa}/baixa-administrativa`)
          .send({ status: 'cancelada', justificativa: 'Cancelada no e2e' }),
      ).expect(200);

      expect(res.body.created_by).toBe('plataforma');
      expect(res.body.updated_by).toBe(fx.a.admin.email);
    });

    it('a restauração pelo admin devolve created_by "plataforma" e deleted_by null', async () => {
      await comToken(
        fx.tokens.adminA,
        http().delete(`${BASE_URL}/${encomendaDoSuper}`),
      ).expect(204);

      const res = await comToken(
        fx.tokens.adminA,
        http().patch(`${BASE_URL}/${encomendaDoSuper}/restore`),
      ).expect(200);

      expect(res.body.created_by).toBe('plataforma');
      expect(res.body.deleted_by).toBeNull();
    });
  });

  describe('encomenda registrada e entregue pela portaria (3.2)', () => {
    it('Portaria registra uma encomenda: o retorno do POST traz o próprio e-mail em created_by', async () => {
      const res = await comToken(
        fx.tokens.portariaA,
        http().post(BASE_URL).send({
          uuid_usuario: moradorDono.uuid,
          recebido_por_uuid_usuario: porteiroDois.uuid,
          descricao: 'Registrada pela portaria no e2e de privacidade',
        }),
      ).expect(201);
      encomendaDaPortaria = res.body.uuid;
      fx.encomendasCriadas.push(encomendaDaPortaria);

      expect(res.body.created_by).toBe(fx.a.portaria.email);
    });

    it('Portaria lê o recebimento de outro porteiro: recebido_por_usuario é {uuid, uuid_condominio, nome, email, perfil}, sem celular', async () => {
      const resposta = await encomenda(
        fx.tokens.portariaA,
        encomendaDaPortaria,
      );

      expect(resposta.created_by).toBe(fx.a.portaria.email);
      expect(resposta.recebido_por_usuario).toEqual({
        uuid: porteiroDois.uuid,
        uuid_condominio: fx.condominioA.uuid,
        nome: porteiroDois.nome,
        email: porteiroDois.email,
        perfil: 'portaria',
      });
      expect(resposta.entregue_por_usuario).toBeNull();
    });

    it('Morador lê o recebimento: em GET /encomendas/aguardando-retirada, recebido_por_usuario é só {nome}', async () => {
      const res = await comToken(
        tokenMorador,
        http().get(`${BASE_URL}/aguardando-retirada`),
      ).expect(200);
      const resposta = naLista(res.body, encomendaDaPortaria);

      esperarEncomendaDeQuemNaoESuper(resposta);
      expect(resposta.recebido_por_usuario).toEqual({
        nome: porteiroDois.nome,
      });
    });

    it('a leitura do QR code pela portaria devolve o recebedor sem celular, o condomínio só de negócio e o entregue_para_usuario como hoje', async () => {
      const qr = await comToken(
        tokenMorador,
        http().post(`${BASE_URL}/${encomendaDaPortaria}/gerar-qrcode`),
      ).expect(201);

      const res = await comToken(
        fx.tokens.portariaA,
        http().post(`${BASE_URL}/ler-qrcode`).send({ token: qr.body.token }),
      ).expect(201);
      const resposta = res.body as EncomendaResposta;

      esperarEncomendaDeQuemNaoESuper(resposta);
      expect(resposta.recebido_por_usuario).not.toHaveProperty('celular');
      expect(resposta.recebido_por_usuario).toMatchObject({
        uuid: porteiroDois.uuid,
        email: porteiroDois.email,
      });
      expect(resposta.entregue_para_usuario).toHaveProperty('celular');
    });

    it('Morador vê a retirada feita pelo porteiro: entregue_por_usuario é só {nome}', async () => {
      const retirada = await comToken(
        fx.tokens.portariaA,
        http().patch(`${BASE_URL}/${encomendaDaPortaria}/update-status`).send({
          status: 'retirada',
          entregue_para_uuid_usuario: moradorDono.uuid,
        }),
      ).expect(200);
      expect(retirada.body.updated_by).toBe(fx.a.portaria.email);

      const resposta = await encomenda(tokenMorador, encomendaDaPortaria);

      expect(resposta.entregue_por_usuario).toEqual({
        nome: fx.a.portaria.nome,
      });
      expect(resposta.recebido_por_usuario).toEqual({
        nome: porteiroDois.nome,
      });
    });

    it('Portaria exclui a encomenda que registrou: ela vem na lista com o próprio e-mail em created_by, e o DELETE responde 204', async () => {
      const criada = await comToken(
        fx.tokens.portariaA,
        http().post(BASE_URL).send({
          uuid_usuario: moradorDono.uuid,
          recebido_por_uuid_usuario: porteiroDois.uuid,
          descricao: 'Registrada para exclusão no e2e de privacidade',
        }),
      ).expect(201);
      fx.encomendasCriadas.push(criada.body.uuid);

      const lista = await comToken(
        fx.tokens.portariaA,
        http().get(BASE_URL),
      ).expect(200);
      expect(naLista(lista.body, criada.body.uuid).created_by).toBe(
        fx.a.portaria.email,
      );

      await comToken(
        fx.tokens.portariaA,
        http().delete(`${BASE_URL}/${criada.body.uuid}`),
      ).expect(204);
    });
  });
});
