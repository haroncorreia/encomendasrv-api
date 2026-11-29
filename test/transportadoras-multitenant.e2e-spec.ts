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
  inserirTransportadoraFixture,
  inserirUsuarioFixture,
  removerFixtureDoisCondominios,
  tokenDoUsuarioFixture,
  UsuarioFixture,
} from './utils/e2e-dois-condominios';

const BASE_URL = '/transportadoras';

const MENSAGEM_403_OUTRO_CONDOMINIO =
  'Seu perfil não possui permissão para acessar transportadoras de outro condomínio.';
const MENSAGEM_403_CRIAR_SEM_CONDOMINIO =
  'Seu perfil não possui permissão para criar transportadoras sem condomínio vinculado.';
const MENSAGEM_403_CRIAR_EM_OUTRO =
  'Seu perfil não possui permissão para criar transportadoras em outro condomínio.';
const MENSAGEM_409_NOME = 'Já existe uma transportadora com este nome.';
const MENSAGEM_400_INFORME_CONDOMINIO =
  'Informe o condomínio (uuid_condominio).';

const TABELA = 'transportadoras';
const INDICE_COMPOSTO = 'transportadoras_uuid_condominio_nome_unique';
/** Índice comum que o cenário de restauração usa no lugar do composto. */
const INDICE_TEMPORARIO = 'transportadoras_e2e_restauracao';

/** O que a portaria e o morador recebem: sem as colunas de autoria. */
const CAMPOS_SEM_AUTORIA = [
  'uuid',
  'uuid_condominio',
  'nome',
  'created_at',
  'updated_at',
  'deleted_at',
];

/** A linha inteira, que o admin e o super recebem. */
const CAMPOS_COMPLETOS = [
  ...CAMPOS_SEM_AUTORIA,
  'created_by',
  'updated_by',
  'deleted_by',
];

interface TransportadoraResposta {
  uuid: string;
  uuid_condominio: string;
  nome: string;
  created_by?: string;
  updated_by?: string;
  deleted_by?: string | null;
  deleted_at: string | null;
}

/**
 * Catálogo de transportadoras por condomínio (spec
 * `isolamento-multitenant-transportadoras`, change
 * `transportadoras-por-condominio`, card #220). O condomínio A é o do seed,
 * com as transportadoras dele; o B é o da fixture, com transportadoras
 * gravadas direto no banco, inclusive uma "Correios" como a do A. Os cenários
 * têm o nome da spec.
 */
describe('Transportadoras isoladas por condomínio (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let jwtService: JwtService;
  let configService: ConfigService;
  let fx: FixtureDoisCondominios;

  /** `super` de verdade (perfil no banco), sem condomínio. */
  let superReal: UsuarioFixture;
  let adminSemCondominio: UsuarioFixture;
  let moradorSemCondominio: UsuarioFixture;

  /** "Correios" do seed (A) e a do B, com o mesmo nome. */
  let correiosA: string;
  let correiosB: string;
  /** Só no B. */
  let exclusivaB: string;
  let excluidaA: string;
  let excluidaB: string;

  const http = () => request(app.getHttpServer());
  const token = (usuario: UsuarioFixture) =>
    tokenDoUsuarioFixture(jwtService, configService, usuario);
  const comToken = (tokenAcesso: string, req: request.Test) =>
    req.set('Authorization', `Bearer ${tokenAcesso}`);

  const listar = (tokenAcesso: string, rota = '') =>
    comToken(tokenAcesso, http().get(`${BASE_URL}${rota}`));

  const corpoDaLista = (corpo: unknown) => corpo as TransportadoraResposta[];
  const uuidsDe = (corpo: unknown) => corpoDaLista(corpo).map((t) => t.uuid);
  const chavesDe = (objeto: unknown) => Object.keys(objeto as object).sort();

  /** Ativas de um condomínio, na ordem do banco (nome). */
  const ativasDoBanco = (uuidCondominio: string) =>
    knex('transportadoras')
      .where({ uuid_condominio: uuidCondominio })
      .whereNull('deleted_at')
      .orderBy('nome', 'asc')
      .orderBy('uuid', 'asc')
      .pluck('uuid');

  const linhaDoBanco = (uuid: string) =>
    knex(TABELA).where({ uuid }).first<
      | {
          uuid_condominio: string;
          nome: string;
          deleted_at: Date | null;
          updated_by: string;
        }
      | undefined
    >('uuid_condominio', 'nome', 'deleted_at', 'updated_by');

  /** Registros de auditoria da transportadora (a descrição cita o uuid). */
  const auditoriasDe = (uuid: string) =>
    knex('auditoria')
      .where('description', 'like', `%(uuid: ${uuid})`)
      .pluck('description');

  const inserirNoBanco = (
    condominio: { uuid: string },
    nome: string,
    excluida = false,
  ) => inserirTransportadoraFixture(knex, fx, { condominio, nome, excluida });

  const criar = async (tokenAcesso: string, corpo: object) => {
    const res = await comToken(tokenAcesso, http().post(BASE_URL).send(corpo));
    if (res.status === 201) {
      fx.transportadorasCriadas.push((res.body as TransportadoraResposta).uuid);
    }
    return res;
  };

  const renomear = (tokenAcesso: string, uuid: string, nome: string) =>
    comToken(tokenAcesso, http().patch(`${BASE_URL}/${uuid}`).send({ nome }));

  const excluir = (tokenAcesso: string, uuid: string) =>
    comToken(tokenAcesso, http().delete(`${BASE_URL}/${uuid}`));

  const restaurar = (tokenAcesso: string, uuid: string) =>
    comToken(tokenAcesso, http().patch(`${BASE_URL}/${uuid}/restore`));

  const comNome = (nome: string) =>
    knex(TABELA).where({ nome }).pluck('uuid_condominio');

  const mensagemDe = (corpo: unknown) =>
    (corpo as { message: unknown }).message;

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
      rotulo: 'supertr220',
    });
    adminSemCondominio = await inserirUsuarioFixture(knex, fx, {
      perfil: 'admin',
      condominio: null,
      aprovado: true,
      rotulo: 'adminsemtr220',
    });
    moradorSemCondominio = await inserirUsuarioFixture(knex, fx, {
      perfil: 'morador',
      condominio: null,
      aprovado: true,
      rotulo: 'moradorsemtr220',
    });

    const correiosDoSeed = await knex('transportadoras')
      .where({ nome: 'Correios', uuid_condominio: fx.condominioA.uuid })
      .first<{ uuid: string } | undefined>('uuid');
    if (!correiosDoSeed) {
      throw new Error('Transportadora "Correios" do seed não encontrada no A.');
    }
    correiosA = correiosDoSeed.uuid;

    const inserir = (
      condominio: { uuid: string },
      nome: string,
      excluida = false,
    ) => inserirTransportadoraFixture(knex, fx, { condominio, nome, excluida });

    correiosB = await inserir(fx.condominioB, 'Correios');
    exclusivaB = await inserir(fx.condominioB, `Exclusiva B ${fx.sufixo}`);
    excluidaA = await inserir(fx.condominioA, `Excluida A ${fx.sufixo}`, true);
    excluidaB = await inserir(fx.condominioB, `Excluida B ${fx.sufixo}`, true);
  });

  afterAll(async () => {
    // `fx` fica indefinido se a criação falhou (ela já desfaz o que inseriu).
    if (fx) {
      await removerFixtureDoisCondominios(knex, fx);
    }
    await app.close();
    await knex.destroy();
  });

  describe('listas', () => {
    it('Portaria não vê transportadoras de outro condomínio: GET /transportadoras devolve só as ativas do A, em ordem de nome', async () => {
      const res = await listar(fx.tokens.portariaA).expect(200);

      expect({
        uuids: uuidsDe(res.body),
        condominios: [
          ...new Set(corpoDaLista(res.body).map((t) => t.uuid_condominio)),
        ],
      }).toEqual({
        uuids: await ativasDoBanco(fx.condominioA.uuid),
        condominios: [fx.condominioA.uuid],
      });
      expect(uuidsDe(res.body)).toEqual(
        expect.arrayContaining([correiosA]) as unknown,
      );
      expect(uuidsDe(res.body)).not.toEqual(
        expect.arrayContaining([correiosB]) as unknown,
      );
    });

    it('Admin não vê excluídas de outro condomínio: GET /transportadoras/removed devolve só as excluídas do A', async () => {
      const res = await listar(fx.tokens.adminA, '/removed').expect(200);

      const excluidasDoA = await knex('transportadoras')
        .where({ uuid_condominio: fx.condominioA.uuid })
        .whereNotNull('deleted_at')
        .pluck('uuid');

      expect({
        uuids: [...uuidsDe(res.body)].sort(),
        temAExcluidaDoA: uuidsDe(res.body).includes(excluidaA),
        temAExcluidaDoB: uuidsDe(res.body).includes(excluidaB),
      }).toEqual({
        uuids: [...excluidasDoA].sort(),
        temAExcluidaDoA: true,
        temAExcluidaDoB: false,
      });
    });

    it('Super lista todos os condomínios: GET /transportadoras traz as ativas do A e do B, cada uma com o uuid_condominio', async () => {
      const res = await listar(token(superReal)).expect(200);
      const porUuid = new Map(
        corpoDaLista(res.body).map((t) => [t.uuid, t.uuid_condominio]),
      );

      expect({
        correiosA: porUuid.get(correiosA),
        correiosB: porUuid.get(correiosB),
        exclusivaB: porUuid.get(exclusivaB),
        semCondominio: corpoDaLista(res.body).filter((t) => !t.uuid_condominio)
          .length,
        excluidas: corpoDaLista(res.body).filter((t) => t.deleted_at !== null)
          .length,
      }).toEqual({
        correiosA: fx.condominioA.uuid,
        correiosB: fx.condominioB.uuid,
        exclusivaB: fx.condominioB.uuid,
        semCondominio: 0,
        excluidas: 0,
      });
    });

    it('Super lista todos os condomínios: GET /transportadoras/removed traz as excluídas do A e do B', async () => {
      const res = await listar(token(superReal), '/removed').expect(200);

      expect(uuidsDe(res.body)).toEqual(
        expect.arrayContaining([excluidaA, excluidaB]) as unknown,
      );
    });

    it.each<[string, () => UsuarioFixture]>([
      ['admin', () => adminSemCondominio],
      ['morador', () => moradorSemCondominio],
    ])(
      'Usuário sem condomínio recebe lista vazia (%s): GET /transportadoras responde 200 com []',
      async (_perfil, usuario) => {
        const res = await listar(token(usuario())).expect(200);

        expect(res.body).toEqual([]);
      },
    );

    it('Usuário sem condomínio recebe lista vazia: o admin sem condomínio também recebe [] em /removed', async () => {
      const res = await listar(token(adminSemCondominio), '/removed').expect(
        200,
      );

      expect(res.body).toEqual([]);
    });
  });

  describe('leitura por id', () => {
    it('Morador não lê transportadora de outro condomínio: GET /transportadoras/:id com uma do B responde 403', async () => {
      const res = await listar(fx.tokens.moradorA, `/${correiosB}`).expect(403);

      expect((res.body as { message: string }).message).toBe(
        MENSAGEM_403_OUTRO_CONDOMINIO,
      );
    });

    it('Morador não lê transportadora de outro condomínio: quem não tem condomínio recebe 403 também para uma do A', async () => {
      const res = await listar(
        token(moradorSemCondominio),
        `/${correiosA}`,
      ).expect(403);

      expect((res.body as { message: string }).message).toBe(
        MENSAGEM_403_OUTRO_CONDOMINIO,
      );
    });

    it('uuid inexistente continua 404, antes do 403, para quem tem e para quem não tem condomínio', async () => {
      const inexistente = randomUUID();

      await listar(fx.tokens.moradorA, `/${inexistente}`).expect(404);
      await listar(token(moradorSemCondominio), `/${inexistente}`).expect(404);
    });

    it('Portaria lê transportadora do próprio condomínio: GET /transportadoras/:id com uma do A responde 200 com a transportadora', async () => {
      const res = await listar(fx.tokens.portariaA, `/${correiosA}`).expect(
        200,
      );

      expect(res.body).toMatchObject({
        uuid: correiosA,
        uuid_condominio: fx.condominioA.uuid,
        nome: 'Correios',
      });
    });

    it('o super lê transportadora de qualquer condomínio por id', async () => {
      const res = await listar(token(superReal), `/${correiosB}`).expect(200);

      expect(res.body).toMatchObject({
        uuid: correiosB,
        uuid_condominio: fx.condominioB.uuid,
        nome: 'Correios',
      });
    });
  });

  describe('autoria', () => {
    it('Morador não recebe a autoria: cada item de GET /transportadoras traz uuid e nome, sem created_by, updated_by e deleted_by', async () => {
      const res = await listar(fx.tokens.moradorA).expect(200);

      expect(corpoDaLista(res.body).length).toBeGreaterThan(0);
      expect([
        ...new Set(corpoDaLista(res.body).map((t) => chavesDe(t).join(','))),
      ]).toEqual([[...CAMPOS_SEM_AUTORIA].sort().join(',')]);
    });

    it('Morador não recebe a autoria: a portaria também não, na lista e por id', async () => {
      const lista = await listar(fx.tokens.portariaA).expect(200);
      const porId = await listar(fx.tokens.portariaA, `/${correiosA}`).expect(
        200,
      );

      expect({
        lista: [
          ...new Set(
            corpoDaLista(lista.body).map((t) => chavesDe(t).join(',')),
          ),
        ],
        porId: chavesDe(porId.body),
      }).toEqual({
        lista: [[...CAMPOS_SEM_AUTORIA].sort().join(',')],
        porId: [...CAMPOS_SEM_AUTORIA].sort(),
      });
    });

    it('Admin continua vendo a autoria do próprio catálogo: cada item de GET /transportadoras/removed traz deleted_by, como hoje', async () => {
      const res = await listar(fx.tokens.adminA, '/removed').expect(200);
      const excluida = corpoDaLista(res.body).find((t) => t.uuid === excluidaA);

      expect({
        chaves: [
          ...new Set(corpoDaLista(res.body).map((t) => chavesDe(t).join(','))),
        ],
        deletedBy: excluida?.deleted_by,
      }).toEqual({
        chaves: [[...CAMPOS_COMPLETOS].sort().join(',')],
        deletedBy: 'e2e-fixture',
      });
    });

    it('Admin continua vendo a autoria do próprio catálogo: GET /transportadoras e /:id do admin trazem a linha inteira', async () => {
      const lista = await listar(fx.tokens.adminA).expect(200);
      const porId = await listar(fx.tokens.adminA, `/${correiosA}`).expect(200);

      expect({
        lista: [
          ...new Set(
            corpoDaLista(lista.body).map((t) => chavesDe(t).join(',')),
          ),
        ],
        porId: chavesDe(porId.body),
      }).toEqual({
        lista: [[...CAMPOS_COMPLETOS].sort().join(',')],
        porId: [...CAMPOS_COMPLETOS].sort(),
      });
    });
  });

  describe('escrita', () => {
    it('Admin não exclui transportadora de outro condomínio: DELETE do admin do B numa do A responde 403, ela continua ativa e nada é auditado', async () => {
      const res = await excluir(fx.tokens.adminB, correiosA).expect(403);

      expect({
        mensagem: mensagemDe(res.body),
        excluidaEm: (await linhaDoBanco(correiosA))?.deleted_at,
        auditorias: await auditoriasDe(correiosA),
      }).toEqual({
        mensagem: MENSAGEM_403_OUTRO_CONDOMINIO,
        excluidaEm: null,
        auditorias: [],
      });
    });

    it('Admin não renomeia transportadora de outro condomínio: PATCH do admin do B numa do A responde 403, o nome continua o mesmo e nada é auditado', async () => {
      const res = await renomear(
        fx.tokens.adminB,
        correiosA,
        `Renomeada ${fx.sufixo}`,
      ).expect(403);

      expect({
        mensagem: mensagemDe(res.body),
        nome: (await linhaDoBanco(correiosA))?.nome,
        auditorias: await auditoriasDe(correiosA),
      }).toEqual({
        mensagem: MENSAGEM_403_OUTRO_CONDOMINIO,
        nome: 'Correios',
        auditorias: [],
      });
    });

    it('Admin não restaura transportadora de outro condomínio: o restore do admin do B numa excluída do A responde 403, ela continua excluída e nada é auditado', async () => {
      const res = await restaurar(fx.tokens.adminB, excluidaA).expect(403);

      expect({
        mensagem: mensagemDe(res.body),
        continuaExcluida: (await linhaDoBanco(excluidaA))?.deleted_at !== null,
        auditorias: await auditoriasDe(excluidaA),
      }).toEqual({
        mensagem: MENSAGEM_403_OUTRO_CONDOMINIO,
        continuaExcluida: true,
        auditorias: [],
      });
    });

    it('o admin sem condomínio também recebe 403 ao excluir, renomear e restaurar, sem alterar nada', async () => {
      const tokenSem = token(adminSemCondominio);

      await excluir(tokenSem, correiosA).expect(403);
      await renomear(tokenSem, correiosA, `Sem ${fx.sufixo}`).expect(403);
      await restaurar(tokenSem, excluidaA).expect(403);

      expect({
        correiosA: await linhaDoBanco(correiosA),
        excluidaA: (await linhaDoBanco(excluidaA))?.deleted_at !== null,
        auditorias: [
          ...(await auditoriasDe(correiosA)),
          ...(await auditoriasDe(excluidaA)),
        ],
      }).toEqual({
        correiosA: expect.objectContaining({
          nome: 'Correios',
          deleted_at: null,
        }) as unknown,
        excluidaA: true,
        auditorias: [],
      });
    });

    it('Super altera transportadora de qualquer condomínio: o super renomeia, exclui e restaura uma do B, como hoje', async () => {
      const alvo = await inserirNoBanco(
        fx.condominioB,
        `Alvo Super B ${fx.sufixo}`,
      );
      const tokenSuper = token(superReal);
      const novoNome = `Alvo Super B Renomeada ${fx.sufixo}`;

      const renomeada = await renomear(tokenSuper, alvo, novoNome).expect(200);
      await excluir(tokenSuper, alvo).expect(204);
      const depoisDeExcluir = await linhaDoBanco(alvo);
      const restaurada = await restaurar(tokenSuper, alvo).expect(200);

      expect({
        renomeada: {
          nome: (renomeada.body as TransportadoraResposta).nome,
          updated_by: (renomeada.body as TransportadoraResposta).updated_by,
        },
        excluida: depoisDeExcluir?.deleted_at !== null,
        restaurada: (restaurada.body as TransportadoraResposta).deleted_at,
        final: await linhaDoBanco(alvo),
        auditorias: (await auditoriasDe(alvo)).sort(),
      }).toEqual({
        renomeada: { nome: novoNome, updated_by: superReal.email },
        excluida: true,
        restaurada: null,
        final: {
          uuid_condominio: fx.condominioB.uuid,
          nome: novoNome,
          deleted_at: null,
          updated_by: superReal.email,
        },
        auditorias: [
          `Transportadora atualizada. (uuid: ${alvo})`,
          `Transportadora removida (soft delete). (uuid: ${alvo})`,
          `Transportadora restaurada. (uuid: ${alvo})`,
        ].sort(),
      });
    });

    it('o admin altera o próprio catálogo como hoje: renomeia, exclui e restaura uma do A', async () => {
      const alvo = await inserirNoBanco(fx.condominioA, `Alvo A ${fx.sufixo}`);
      const novoNome = `Alvo A Renomeada ${fx.sufixo}`;

      await renomear(fx.tokens.adminA, alvo, novoNome).expect(200);
      await excluir(fx.tokens.adminA, alvo).expect(204);
      await restaurar(fx.tokens.adminA, alvo).expect(200);

      expect(await linhaDoBanco(alvo)).toEqual({
        uuid_condominio: fx.condominioA.uuid,
        nome: novoNome,
        deleted_at: null,
        updated_by: fx.a.admin.email,
      });
    });
  });

  describe('unicidade por condomínio', () => {
    it('Dois condomínios com a mesma transportadora: o admin do B cria "Amazon", que o A já tem, e responde 201; as duas coexistem', async () => {
      const res = await criar(fx.tokens.adminB, { nome: 'Amazon' });

      expect({
        status: res.status,
        condominio: (res.body as TransportadoraResposta).uuid_condominio,
        condominiosDaAmazon: (await comNome('Amazon')).sort(),
      }).toEqual({
        status: 201,
        condominio: fx.condominioB.uuid,
        condominiosDaAmazon: [fx.condominioA.uuid, fx.condominioB.uuid].sort(),
      });
    });

    it('Nome repetido no mesmo condomínio: criar "Correios" no A responde 409 com a mensagem de sempre', async () => {
      const res = await criar(fx.tokens.adminA, { nome: 'Correios' });

      expect({
        status: res.status,
        mensagem: mensagemDe(res.body),
        noA: (await comNome('Correios')).filter(
          (c) => c === fx.condominioA.uuid,
        ).length,
      }).toEqual({ status: 409, mensagem: MENSAGEM_409_NOME, noA: 1 });
    });

    it('Nome repetido no mesmo condomínio: renomear no A para o nome de uma ativa ou de uma excluída do A responde 409, e o nome não muda', async () => {
      const alvo = await inserirNoBanco(
        fx.condominioA,
        `Renomeavel A ${fx.sufixo}`,
      );
      const nomeDaExcluida = (await linhaDoBanco(excluidaA))?.nome as string;

      const paraAtiva = await renomear(fx.tokens.adminA, alvo, 'Amazon');
      const paraExcluida = await renomear(
        fx.tokens.adminA,
        alvo,
        nomeDaExcluida,
      );

      expect({
        ativa: [paraAtiva.status, mensagemDe(paraAtiva.body)],
        excluida: [paraExcluida.status, mensagemDe(paraExcluida.body)],
        nome: (await linhaDoBanco(alvo))?.nome,
      }).toEqual({
        ativa: [409, MENSAGEM_409_NOME],
        excluida: [409, MENSAGEM_409_NOME],
        nome: `Renomeavel A ${fx.sufixo}`,
      });
    });

    it('Dois condomínios com a mesma transportadora: renomear no A para um nome que só o B usa é aceito', async () => {
      const alvo = await inserirNoBanco(
        fx.condominioA,
        `Renomeavel A2 ${fx.sufixo}`,
      );
      const nomeDoB = `So No B ${fx.sufixo}`;
      await inserirNoBanco(fx.condominioB, nomeDoB);

      await renomear(fx.tokens.adminA, alvo, nomeDoB).expect(200);

      expect((await comNome(nomeDoB)).sort()).toEqual(
        [fx.condominioA.uuid, fx.condominioB.uuid].sort(),
      );
    });

    it('Dois condomínios com a mesma transportadora: restaurar no A uma excluída cujo nome só o B usa é aceito', async () => {
      const nome = `Restauravel A ${fx.sufixo}`;
      const alvo = await inserirNoBanco(fx.condominioA, nome, true);
      await inserirNoBanco(fx.condominioB, nome);

      const res = await restaurar(fx.tokens.adminA, alvo);

      expect({
        status: res.status,
        excluidaEm: (await linhaDoBanco(alvo))?.deleted_at,
      }).toEqual({ status: 200, excluidaEm: null });
    });

    /**
     * O índice composto conta as excluídas, e por isso o par "excluída e ativa
     * com o mesmo nome no mesmo condomínio" não se forma pela API nem pelo
     * banco: a checagem do restore é defesa em profundidade, como era com o
     * índice global. Para chegar a ela, o teste troca o índice único por um
     * comum (que segue servindo à FK) enquanto grava o par, e devolve o schema
     * no fim, conferido pelo `SHOW CREATE TABLE`.
     */
    it('Restauração com nome já usado no condomínio: restaurar no A uma excluída cujo nome outra do A usa responde 409, e ela continua excluída', async () => {
      const esquemaAntes = await esquemaDaTabela();
      const nome = `Repetida A ${fx.sufixo}`;

      try {
        await knex.raw('ALTER TABLE ?? ADD INDEX ?? (uuid_condominio, nome)', [
          TABELA,
          INDICE_TEMPORARIO,
        ]);
        await knex.raw('ALTER TABLE ?? DROP INDEX ??', [
          TABELA,
          INDICE_COMPOSTO,
        ]);
        await inserirNoBanco(fx.condominioA, nome);
        const excluida = await inserirNoBanco(fx.condominioA, nome, true);

        const res = await restaurar(fx.tokens.adminA, excluida);

        expect({
          status: res.status,
          mensagem: mensagemDe(res.body),
          continuaExcluida: (await linhaDoBanco(excluida))?.deleted_at !== null,
          auditorias: await auditoriasDe(excluida),
        }).toEqual({
          status: 409,
          mensagem: MENSAGEM_409_NOME,
          continuaExcluida: true,
          auditorias: [],
        });
      } finally {
        // Idempotente, para valer também se um dos DDL acima falhou. O
        // composto volta antes de o temporário sair: a FK precisa de um índice
        // que comece por `uuid_condominio`, e o MariaDB recusa remover o único.
        await knex(TABELA).where({ nome }).del();
        if (!(await indiceExiste(INDICE_COMPOSTO))) {
          await knex.raw(
            'ALTER TABLE ?? ADD UNIQUE ?? (uuid_condominio, nome)',
            [TABELA, INDICE_COMPOSTO],
          );
        }
        if (await indiceExiste(INDICE_TEMPORARIO)) {
          await knex.raw('ALTER TABLE ?? DROP INDEX ??', [
            TABELA,
            INDICE_TEMPORARIO,
          ]);
        }
      }

      expect(await esquemaDaTabela()).toEqual(esquemaAntes);
    });
  });

  describe('criação', () => {
    it('Admin cria no próprio condomínio sem informar o condomínio: POST só com nome, como os apps antigos, responde 201 com a transportadora no A', async () => {
      const nome = `Nova A ${fx.sufixo}`;

      const res = await criar(fx.tokens.adminA, { nome });

      expect({
        status: res.status,
        chaves: chavesDe(res.body),
        corpo: {
          nome: (res.body as TransportadoraResposta).nome,
          uuid_condominio: (res.body as TransportadoraResposta).uuid_condominio,
          created_by: (res.body as TransportadoraResposta).created_by,
        },
        noBanco: await comNome(nome),
      }).toEqual({
        status: 201,
        chaves: [...CAMPOS_COMPLETOS].sort(),
        corpo: {
          nome,
          uuid_condominio: fx.condominioA.uuid,
          created_by: fx.a.admin.email,
        },
        noBanco: [fx.condominioA.uuid],
      });
    });

    it('Admin cria no próprio condomínio sem informar o condomínio: o admin do B grava no B', async () => {
      const nome = `Nova B ${fx.sufixo}`;

      const res = await criar(fx.tokens.adminB, { nome });

      expect({ status: res.status, noBanco: await comNome(nome) }).toEqual({
        status: 201,
        noBanco: [fx.condominioB.uuid],
      });
    });

    it('o admin pode informar o próprio condomínio, inclusive em caixa alta', async () => {
      const nome = `Nova A Informada ${fx.sufixo}`;

      const res = await criar(fx.tokens.adminA, {
        nome,
        uuid_condominio: fx.condominioA.uuid.toUpperCase(),
      });

      expect({ status: res.status, noBanco: await comNome(nome) }).toEqual({
        status: 201,
        noBanco: [fx.condominioA.uuid],
      });
    });

    it('Admin não cria em outro condomínio: POST do admin do A com o uuid_condominio do B responde 403, e nada é gravado', async () => {
      const nome = `Intrusa ${fx.sufixo}`;

      const res = await criar(fx.tokens.adminA, {
        nome,
        uuid_condominio: fx.condominioB.uuid,
      });

      expect({
        status: res.status,
        mensagem: mensagemDe(res.body),
        noBanco: await comNome(nome),
      }).toEqual({
        status: 403,
        mensagem: MENSAGEM_403_CRIAR_EM_OUTRO,
        noBanco: [],
      });
    });

    it('Admin não cria em outro condomínio: o admin sem condomínio recebe 403, e nada é gravado', async () => {
      const nome = `Sem Condominio ${fx.sufixo}`;

      const res = await criar(token(adminSemCondominio), { nome });

      expect({
        status: res.status,
        mensagem: mensagemDe(res.body),
        noBanco: await comNome(nome),
      }).toEqual({
        status: 403,
        mensagem: MENSAGEM_403_CRIAR_SEM_CONDOMINIO,
        noBanco: [],
      });
    });

    it('Super com um condomínio só: POST do super sem uuid_condominio grava no único condomínio não excluído', async () => {
      const nome = `Super Unico ${fx.sufixo}`;
      // O B sai de cena só durante este teste: sobra o A.
      await knex('condominios')
        .where({ uuid: fx.condominioB.uuid })
        .update({ deleted_at: new Date(), deleted_by: 'e2e-fixture' });

      try {
        const res = await criar(token(superReal), { nome });

        expect({ status: res.status, noBanco: await comNome(nome) }).toEqual({
          status: 201,
          noBanco: [fx.condominioA.uuid],
        });
      } finally {
        await knex('condominios')
          .where({ uuid: fx.condominioB.uuid })
          .update({ deleted_at: null, deleted_by: null });
      }
    });

    it('Super com vários condomínios precisa informar: POST do super sem uuid_condominio, com A e B, responde 400, e nada é gravado', async () => {
      const nome = `Super Sem Escolha ${fx.sufixo}`;

      const res = await criar(token(superReal), { nome });

      expect({
        status: res.status,
        mensagem: mensagemDe(res.body),
        noBanco: await comNome(nome),
      }).toEqual({
        status: 400,
        mensagem: MENSAGEM_400_INFORME_CONDOMINIO,
        noBanco: [],
      });
    });

    it('Super escolhe o condomínio: POST do super com o uuid_condominio do B grava no B', async () => {
      const nome = `Super Em B ${fx.sufixo}`;

      const res = await criar(token(superReal), {
        nome,
        uuid_condominio: fx.condominioB.uuid,
      });

      expect({
        status: res.status,
        condominio: (res.body as TransportadoraResposta).uuid_condominio,
        noBanco: await comNome(nome),
      }).toEqual({
        status: 201,
        condominio: fx.condominioB.uuid,
        noBanco: [fx.condominioB.uuid],
      });
    });

    it('Super escolhe o condomínio: um uuid_condominio inexistente responde 400, e nada é gravado', async () => {
      const nome = `Super Inexistente ${fx.sufixo}`;
      const inexistente = randomUUID();

      const res = await criar(token(superReal), {
        nome,
        uuid_condominio: inexistente,
      });

      expect({
        status: res.status,
        mensagem: mensagemDe(res.body),
        noBanco: await comNome(nome),
      }).toEqual({
        status: 400,
        mensagem: `Condomínio '${inexistente}' não encontrado.`,
        noBanco: [],
      });
    });

    it('uuid_condominio que não é UUID responde 400 do validador, sem gravar', async () => {
      const nome = `Super Invalido ${fx.sufixo}`;

      const res = await criar(token(superReal), {
        nome,
        uuid_condominio: 'nao-e-uuid',
      });

      expect({
        status: res.status,
        mensagem: mensagemDe(res.body),
        noBanco: await comNome(nome),
      }).toEqual({
        status: 400,
        mensagem: ['O condomínio deve ser um UUID válido.'],
        noBanco: [],
      });
    });
  });

  async function indiceExiste(indice: string): Promise<boolean> {
    const [linhas] = (await knex.raw('SHOW INDEX FROM ?? WHERE Key_name = ?', [
      TABELA,
      indice,
    ])) as [unknown[], unknown];
    return linhas.length > 0;
  }

  /** `SHOW CREATE TABLE transportadoras`. */
  async function esquemaDaTabela(): Promise<string> {
    const [linhas] = (await knex.raw('SHOW CREATE TABLE ??', [TABELA])) as [
      Array<Record<string, string>>,
      unknown,
    ];
    return linhas[0]['Create Table'];
  }
});
