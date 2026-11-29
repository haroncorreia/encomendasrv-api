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
  inserirTransportadoraFixture,
  inserirUsuarioFixture,
  removerFixtureDoisCondominios,
  tokenDoUsuarioFixture,
  UsuarioFixture,
} from './utils/e2e-dois-condominios';

const BASE_URL = '/encomendas';

const MENSAGEM_TRANSPORTADORA_INVALIDA =
  'O campo uuid_transportadora deve referenciar uma transportadora válida.';

/** O que a transportadora embutida traz: sem as colunas de autoria. */
const CAMPOS_SEM_AUTORIA = [
  'uuid',
  'uuid_condominio',
  'nome',
  'created_at',
  'updated_at',
  'deleted_at',
].sort();

interface EncomendaResposta {
  uuid: string;
  uuid_condominio: string;
  uuid_transportadora: string | null;
  transportadora: Record<string, unknown> | null;
}

/** SQL e valores de uma consulta emitida pelo knex. */
interface ConsultaEmitida {
  sql: string;
  bindings?: unknown[];
}

/**
 * Transportadora da encomenda no condomínio da encomenda (spec
 * `isolamento-multitenant-encomendas`, change `transportadoras-por-condominio`,
 * card #220): a validação no registro e na alteração, a transportadora
 * embutida sem autoria e a busca pelo nome no escopo de quem chama. O A é o
 * condomínio do seed; o B, o da fixture. Os cenários têm o nome da spec.
 */
describe('Encomendas: transportadora do condomínio da encomenda (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let jwtService: JwtService;
  let configService: ConfigService;
  let fx: FixtureDoisCondominios;

  let unidadeMoradorA: string;
  let moradorSemCondominio: UsuarioFixture;
  let superReal: UsuarioFixture;
  /** "Correios" do seed (A) e uma "Correios" do B. */
  let correiosA: string;
  let correiosB: string;

  /** Consultas emitidas pelo knex do app enquanto `consultas` não é `null`. */
  let consultas: ConsultaEmitida[] | null = null;
  const anotarConsulta = (consulta: ConsultaEmitida) => {
    consultas?.push(consulta);
  };

  let sequenciaRastreio = 0;
  const novoRastreio = () => {
    sequenciaRastreio += 1;
    return `TR220-${fx.sufixo}-${sequenciaRastreio}`;
  };

  const http = () => request(app.getHttpServer());
  const token = (usuario: UsuarioFixture) =>
    tokenDoUsuarioFixture(jwtService, configService, usuario);
  const comToken = (tokenAcesso: string, req: request.Test) =>
    req.set('Authorization', `Bearer ${tokenAcesso}`);

  /**
   * `POST /encomendas` com o corpo do app (portaria do A para o morador do A,
   * por padrão); registra a encomenda criada para o teardown.
   */
  const registrar = async (tokenAcesso: string, corpo: object = {}) => {
    const codigo = novoRastreio();
    const res = await comToken(
      tokenAcesso,
      http()
        .post(BASE_URL)
        .send({
          uuid_usuario: fx.a.morador.uuid,
          recebido_por_uuid_usuario: fx.a.portaria.uuid,
          palavra_chave: 'Transp220',
          codigo_rastreamento: codigo,
          ...corpo,
        }),
    );
    if (res.status === 201) {
      fx.encomendasCriadas.push((res.body as EncomendaResposta).uuid);
    }
    return { res, codigo };
  };

  const encomendasComRastreio = (codigo: string) =>
    knex('encomendas').where({ codigo_rastreamento: codigo }).pluck('uuid');

  /** Encomenda gravada direto no banco, com a transportadora informada. */
  const encomendaNoBanco = async (
    dados: {
      titular: { uuid: string };
      uuidCondominio: string;
      uuidUnidade: string;
      rotulo: string;
    },
    uuidTransportadora: string | null,
  ) => {
    const uuid = await inserirEncomendaFixture(knex, fx, dados);
    await knex('encomendas')
      .where({ uuid })
      .update({ uuid_transportadora: uuidTransportadora });
    return uuid;
  };

  const encomendaDoMoradorA = (rotulo: string, transportadora: string | null) =>
    encomendaNoBanco(
      {
        titular: fx.a.morador,
        uuidCondominio: fx.condominioA.uuid,
        uuidUnidade: unidadeMoradorA,
        rotulo,
      },
      transportadora,
    );

  const transportadoraDaEncomenda = async (uuid: string) =>
    (
      await knex('encomendas')
        .where({ uuid })
        .first<{ uuid_transportadora: string | null }>('uuid_transportadora')
    ).uuid_transportadora;

  const uuidsDe = (corpo: unknown) => {
    const lista = Array.isArray(corpo)
      ? corpo
      : (corpo as { data: unknown[] }).data;
    return (lista as EncomendaResposta[]).map((e) => e.uuid);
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
    knex.on('query', anotarConsulta);

    fx = await criarFixtureDoisCondominios(knex, jwtService, configService);

    const moradorA = await knex('usuarios')
      .where({ uuid: fx.a.morador.uuid })
      .first<{ uuid_unidade: string }>('uuid_unidade');
    unidadeMoradorA = moradorA.uuid_unidade;

    moradorSemCondominio = await inserirUsuarioFixture(knex, fx, {
      perfil: 'morador',
      condominio: null,
      aprovado: true,
      rotulo: 'moradorsemenc220',
    });
    superReal = await inserirUsuarioFixture(knex, fx, {
      perfil: 'super',
      condominio: null,
      aprovado: true,
      rotulo: 'superenc220',
    });

    const correiosDoSeed = await knex('transportadoras')
      .where({ nome: 'Correios', uuid_condominio: fx.condominioA.uuid })
      .first<{ uuid: string } | undefined>('uuid');
    if (!correiosDoSeed) {
      throw new Error('Transportadora "Correios" do seed não encontrada no A.');
    }
    correiosA = correiosDoSeed.uuid;
    correiosB = await inserirTransportadoraFixture(knex, fx, {
      condominio: fx.condominioB,
      nome: 'Correios',
    });
  });

  afterAll(async () => {
    knex?.removeListener('query', anotarConsulta);
    if (fx) {
      await removerFixtureDoisCondominios(knex, fx);
    }
    await app.close();
    await knex.destroy();
  });

  describe('registro e alteração', () => {
    it('Portaria não usa transportadora de outro condomínio: POST /encomendas da portaria do A com a transportadora do B responde 400 com a mensagem de sempre, e nada é gravado', async () => {
      const { res, codigo } = await registrar(fx.tokens.portariaA, {
        uuid_transportadora: correiosB,
      });

      expect({
        status: res.status,
        mensagem: (res.body as { message: unknown }).message,
        gravadas: await encomendasComRastreio(codigo),
      }).toEqual({
        status: 400,
        mensagem: MENSAGEM_TRANSPORTADORA_INVALIDA,
        gravadas: [],
      });
    });

    it('Alteração não troca para transportadora de outro condomínio: PATCH /encomendas/:id do admin do A para a transportadora do B responde 400, e a transportadora continua a mesma', async () => {
      const encomenda = await encomendaDoMoradorA('alteracao', correiosA);

      const res = await comToken(
        fx.tokens.adminA,
        http()
          .patch(`${BASE_URL}/${encomenda}`)
          .send({ uuid_transportadora: correiosB }),
      );

      expect({
        status: res.status,
        mensagem: (res.body as { message: unknown }).message,
        transportadora: await transportadoraDaEncomenda(encomenda),
      }).toEqual({
        status: 400,
        mensagem: MENSAGEM_TRANSPORTADORA_INVALIDA,
        transportadora: correiosA,
      });
    });

    it('Transportadora do próprio condomínio é aceita: POST da portaria do A com a "Correios" do A grava a encomenda com ela, como hoje', async () => {
      const { res } = await registrar(fx.tokens.portariaA, {
        uuid_transportadora: correiosA,
      });

      expect(res.status).toBe(201);
      expect(
        await transportadoraDaEncomenda((res.body as EncomendaResposta).uuid),
      ).toBe(correiosA);
    });

    it('Transportadora do próprio condomínio é aceita: a alteração para uma transportadora do A e para nula continua aceita', async () => {
      const encomenda = await encomendaDoMoradorA('alteracaoaceita', null);
      const alterar = (uuidTransportadora: string | null) =>
        comToken(
          fx.tokens.adminA,
          http()
            .patch(`${BASE_URL}/${encomenda}`)
            .send({ uuid_transportadora: uuidTransportadora }),
        ).expect(200);

      await alterar(correiosA);
      const comTransportadora = await transportadoraDaEncomenda(encomenda);
      await alterar(null);

      expect({
        comTransportadora,
        semTransportadora: await transportadoraDaEncomenda(encomenda),
      }).toEqual({ comTransportadora: correiosA, semTransportadora: null });
    });

    it('morador sem condomínio com uuid_transportadora: 400 de transportadora inválida, sem consultar transportadoras (nunca com IS NULL), e nada é gravado', async () => {
      consultas = [];
      let emitidas: ConsultaEmitida[];
      let resposta: request.Response;
      let codigo: string;
      try {
        ({ res: resposta, codigo } = await registrar(
          token(moradorSemCondominio),
          {
            uuid_usuario: undefined,
            recebido_por_uuid_usuario: undefined,
            uuid_transportadora: correiosA,
          },
        ));
      } finally {
        emitidas = consultas ?? [];
        consultas = null;
      }

      expect({
        status: resposta.status,
        mensagem: (resposta.body as { message: unknown }).message,
        consultasDeTransportadora: emitidas
          .map((c) => c.sql)
          .filter((sql) => sql.includes('`transportadoras`')),
        gravadas: await encomendasComRastreio(codigo),
      }).toEqual({
        status: 400,
        mensagem: MENSAGEM_TRANSPORTADORA_INVALIDA,
        consultasDeTransportadora: [],
        gravadas: [],
      });
    });
  });

  describe('transportadora embutida', () => {
    it('Morador recebe a transportadora sem autoria: GET /encomendas do morador traz transportadora com uuid e nome, sem created_by, updated_by e deleted_by', async () => {
      const encomenda = await encomendaDoMoradorA('embutida', correiosA);

      const res = await comToken(
        fx.tokens.moradorA,
        http().get(BASE_URL),
      ).expect(200);
      const item = (res.body as EncomendaResposta[]).find(
        (e) => e.uuid === encomenda,
      );

      expect({
        chaves: Object.keys(item?.transportadora ?? {}).sort(),
        transportadora: {
          uuid: item?.transportadora?.uuid,
          nome: item?.transportadora?.nome,
        },
      }).toEqual({
        chaves: CAMPOS_SEM_AUTORIA,
        transportadora: { uuid: correiosA, nome: 'Correios' },
      });
    });

    it.each<[string, () => string]>([
      ['admin', () => fx.tokens.adminA],
      ['portaria', () => fx.tokens.portariaA],
      ['super', () => token(superReal)],
    ])(
      'Morador recebe a transportadora sem autoria: o %s também recebe a transportadora embutida sem autoria em GET /encomendas/:id',
      async (_perfil, tokenDe) => {
        const encomenda = await encomendaDoMoradorA('embutidaid', correiosA);

        const res = await comToken(
          tokenDe(),
          http().get(`${BASE_URL}/${encomenda}`),
        ).expect(200);
        const corpo = res.body as EncomendaResposta;

        expect({
          chaves: Object.keys(corpo.transportadora ?? {}).sort(),
          uuid: corpo.transportadora?.uuid,
        }).toEqual({ chaves: CAMPOS_SEM_AUTORIA, uuid: correiosA });
      },
    );

    it('encomenda com transportadora excluída continua com transportadora: null', async () => {
      const excluida = await inserirTransportadoraFixture(knex, fx, {
        condominio: fx.condominioA,
        nome: `Excluida Enc ${fx.sufixo}`,
        excluida: true,
      });
      const encomenda = await encomendaDoMoradorA('excluida', excluida);

      const res = await comToken(
        fx.tokens.moradorA,
        http().get(`${BASE_URL}/${encomenda}`),
      ).expect(200);

      expect((res.body as EncomendaResposta).transportadora).toBeNull();
    });
  });

  describe('busca', () => {
    /**
     * A e B com a própria transportadora de mesmo nome (único desta execução,
     * para a busca não achar encomendas de outros testes). A encomenda
     * `cruzadaA` é do A e aponta para a do B: um dado que a API não aceita
     * mais, gravado direto no banco. É ela que distingue a busca no escopo de
     * quem chama da busca na base inteira.
     */
    let nome: string;
    let doA: string;
    let doB: string;
    let cruzadaA: string;

    beforeAll(async () => {
      nome = `Correios Busca ${fx.sufixo}`;
      const transportadoraA = await inserirTransportadoraFixture(knex, fx, {
        condominio: fx.condominioA,
        nome,
      });
      const transportadoraB = await inserirTransportadoraFixture(knex, fx, {
        condominio: fx.condominioB,
        nome,
      });

      doA = await encomendaDoMoradorA('buscaa', transportadoraA);
      cruzadaA = await encomendaDoMoradorA('buscacruzada', transportadoraB);
      doB = await encomendaNoBanco(
        {
          titular: fx.b.moradorAtivo,
          uuidCondominio: fx.condominioB.uuid,
          uuidUnidade: fx.condominioB.unidade.uuid,
          rotulo: 'buscab',
        },
        transportadoraB,
      );
    });

    it.each([
      ['/filter?paginate=true&busca=', 'GET /encomendas/filter (paginado)'],
      ['/filter?busca=', 'GET /encomendas/filter'],
      ['?paginate=true&busca=', 'GET /encomendas (paginado)'],
      ['?busca=', 'GET /encomendas'],
    ])(
      'Busca por nome no condomínio da portaria (%s): a portaria do A busca o nome que A e B usam, e recebe a encomenda do A com a transportadora do A, e nenhuma do B',
      async (rota) => {
        const res = await comToken(
          fx.tokens.portariaA,
          http().get(`${BASE_URL}${rota}${encodeURIComponent(nome)}`),
        ).expect(200);

        expect(uuidsDe(res.body)).toEqual([doA]);
      },
    );

    it('Busca por nome no condomínio da portaria: o super recebe a encomenda de cada condomínio com a transportadora do próprio condomínio', async () => {
      const res = await comToken(
        token(superReal),
        http().get(
          `${BASE_URL}/filter?paginate=true&busca=${encodeURIComponent(nome)}`,
        ),
      ).expect(200);

      expect([...uuidsDe(res.body)].sort()).toEqual([doA, doB].sort());
      expect(uuidsDe(res.body)).not.toContain(cruzadaA);
    });
  });
});
