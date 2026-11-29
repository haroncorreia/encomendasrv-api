import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { Knex } from 'knex';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { KNEX_CONNECTION } from '../src/database/database.constants';
import { TransportadorasService } from '../src/transportadoras/transportadoras.service';
import { criarGeradorDeCnpj } from './utils/e2e-cnpj';
import {
  ContagemFixture,
  contarTabelasDaFixture,
  FixturePlataforma,
  UsuarioPlataforma,
} from './utils/e2e-plataforma';

/**
 * Lista padrão da spec, escrita aqui de novo: o teste não lê a constante do
 * código sob teste.
 */
const LISTA_PADRAO = [
  'Correios',
  'Amazon',
  'Mercado Livre',
  'Shopee',
  'Jadlog',
  'Loggi',
  'Total Express',
  'Fedex',
  'UPS',
  'DHL',
  'Outra',
];

/** Prefixo do nome de todo condomínio criado por este arquivo. */
const PREFIXO_NOME = 'LP e2e';

/** Admin do seed: o condomínio dele é o Recanto Verde. */
const SEED_ADMIN_EMAIL = 'admin@cfrecantoverde.com.br';

interface TransportadoraResposta {
  uuid: string;
  uuid_condominio: string;
  nome: string;
  created_by: string;
  updated_by: string;
  deleted_at: string | null;
}

/**
 * Condomínio novo nasce com a lista padrão de transportadoras (spec
 * `isolamento-multitenant-transportadoras`, change
 * `transportadoras-por-condominio`, card #220). Os condomínios são criados
 * pela API (`POST /condominios`, do `super`) e removidos no `afterAll` pela
 * fixture da Plataforma, que confere que não ficou resíduo. Os cenários têm o
 * nome da spec.
 */
describe('Condomínio novo nasce com a lista padrão de transportadoras (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let fx: FixturePlataforma;
  let contagemAntes: ContagemFixture;
  let superUsuario: UsuarioPlataforma;
  let uuidRecantoVerde: string;

  const gerarCnpj = criarGeradorDeCnpj();
  let sequenciaNome = 0;
  const nomeNovo = (rotulo: string) => {
    sequenciaNome += 1;
    return `${PREFIXO_NOME} ${rotulo} ${sequenciaNome}`.slice(0, 50);
  };

  const http = () => request(app.getHttpServer());
  const comToken = (token: string, req: request.Test) =>
    req.set('Authorization', `Bearer ${token}`);

  /** `POST /condominios` do `super`; registra o criado para a limpeza. */
  const criarCondominio = async (nome: string, cnpj = gerarCnpj()) => {
    const res = await comToken(
      superUsuario.token,
      http().post('/condominios').send({ nome, cnpj }),
    );
    if (res.status === 201) {
      fx.registrarCondominio((res.body as { uuid: string }).uuid);
    }
    return res;
  };

  /** Condomínio criado pela API e um admin dele, inserido no banco. */
  const condominioComAdmin = async (rotulo: string) => {
    const res = await criarCondominio(nomeNovo(rotulo));
    expect(res.status).toBe(201);
    const uuid = (res.body as { uuid: string }).uuid;
    const admin = await fx.inserirUsuario({
      perfil: 'admin',
      uuidCondominio: uuid,
      rotulo: `admin${rotulo}`,
    });
    return { uuid, admin };
  };

  const listar = async (token: string) => {
    const res = await comToken(token, http().get('/transportadoras')).expect(
      200,
    );
    return res.body as TransportadoraResposta[];
  };

  const contar = async (consulta: Knex.QueryBuilder) => {
    const [linha] = await consulta.count({ total: '*' });
    return Number(linha.total);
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
    contagemAntes = await contarTabelasDaFixture(knex);
    fx = new FixturePlataforma(
      knex,
      app.get(JwtService),
      app.get(ConfigService),
      'LP',
    );

    const adminDoSeed = await knex('usuarios')
      .where({ email: SEED_ADMIN_EMAIL })
      .first<{ uuid_condominio: string | null } | undefined>('uuid_condominio');
    if (!adminDoSeed?.uuid_condominio) {
      throw new Error(`Condomínio do admin do seed não encontrado.`);
    }
    uuidRecantoVerde = adminDoSeed.uuid_condominio;

    superUsuario = await fx.inserirUsuario({
      perfil: 'super',
      uuidCondominio: null,
      rotulo: 'superlp',
    });
  });

  afterAll(async () => {
    if (fx) {
      // Rede de segurança: qualquer condomínio deste arquivo criado pela API
      // sem registrar.
      const soltos = await knex('condominios')
        .where('nome', 'like', `${PREFIXO_NOME}%`)
        .pluck('uuid');
      soltos.forEach((uuid: string) => fx.registrarCondominio(uuid));
      await fx.remover();
    }

    const contagemDepois = await contarTabelasDaFixture(knex);

    await app.close();
    await knex.destroy();

    expect(contagemDepois).toEqual(contagemAntes);
  });

  it('Condomínio criado já tem transportadoras: o admin do condomínio novo recebe as 11 da lista padrão, todas do condomínio novo, ativas e com autoria "sistema"', async () => {
    const { uuid, admin } = await condominioComAdmin('novo');

    const lista = await listar(admin.token);

    expect({
      nomes: lista.map((t) => t.nome).sort(),
      condominios: [...new Set(lista.map((t) => t.uuid_condominio))],
      autoria: [
        ...new Set(lista.map((t) => `${t.created_by}/${t.updated_by}`)),
      ],
      excluidas: lista.filter((t) => t.deleted_at !== null).length,
    }).toEqual({
      nomes: [...LISTA_PADRAO].sort(),
      condominios: [uuid],
      autoria: ['sistema/sistema'],
      excluidas: 0,
    });
  });

  it('Condomínio criado já tem transportadoras: os outros condomínios não são alterados', async () => {
    const antes = await knex('transportadoras').orderBy('uuid').select('*');

    const res = await criarCondominio(nomeNovo('outros'));
    expect(res.status).toBe(201);
    const novo = (res.body as { uuid: string }).uuid;

    expect(
      await knex('transportadoras')
        .whereNot({ uuid_condominio: novo })
        .orderBy('uuid')
        .select('*'),
    ).toEqual(antes);
  });

  it('Lista do condomínio novo é independente: o admin do condomínio novo exclui "Correios", e a "Correios" do Recanto Verde continua ativa', async () => {
    const { admin } = await condominioComAdmin('independente');
    const correiosDoNovo = (await listar(admin.token)).find(
      (t) => t.nome === 'Correios',
    );
    if (!correiosDoNovo) {
      throw new Error('O condomínio novo deveria ter a "Correios".');
    }

    await comToken(
      admin.token,
      http().delete(`/transportadoras/${correiosDoNovo.uuid}`),
    ).expect(204);

    expect({
      doNovo: await knex('transportadoras')
        .where({ uuid: correiosDoNovo.uuid })
        .first('deleted_by')
        .then((l: { deleted_by: string | null }) => l.deleted_by),
      doRecantoVerde: await knex('transportadoras')
        .where({ uuid_condominio: uuidRecantoVerde, nome: 'Correios' })
        .select('deleted_at'),
    }).toEqual({
      doNovo: admin.email,
      doRecantoVerde: [{ deleted_at: null }],
    });
  });

  it('Se a cópia falhar, o condomínio não é criado: POST /condominios responde 500, sem condomínio, sem auditoria e sem transportadoras novas', async () => {
    const transportadoras = app.get(TransportadorasService);
    const espiao = jest
      .spyOn(transportadoras, 'copiarListaPadrao')
      .mockRejectedValueOnce(
        new Error('Falha simulada na cópia da lista padrão (e2e).'),
      );
    const nome = nomeNovo('falha');
    const cnpj = gerarCnpj();
    const retrato = async () => ({
      condominios: await contar(knex('condominios')),
      transportadoras: await contar(knex('transportadoras')),
      auditorias: await contar(
        knex('auditoria').where('description', 'like', 'Condomínio criado.%'),
      ),
    });
    const antes = await retrato();

    try {
      const res = await criarCondominio(nome, cnpj);

      expect({
        status: res.status,
        copiou: espiao.mock.calls.length,
        comONome: await knex('condominios').where({ nome }).pluck('uuid'),
        comOCnpj: await knex('condominios').where({ cnpj }).pluck('uuid'),
        depois: await retrato(),
      }).toEqual({
        status: 500,
        copiou: 1,
        comONome: [],
        comOCnpj: [],
        depois: antes,
      });
    } finally {
      espiao.mockRestore();
    }
  });
});
