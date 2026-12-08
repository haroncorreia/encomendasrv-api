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
  removerFixtureDoisCondominios,
  tokenDoUsuarioFixture,
} from './utils/e2e-dois-condominios';
import {
  definirModuloReservas,
  fotografarModuloReservas,
  FotoModuloReservas,
  inserirBloqueioE2E,
  inserirEspacoE2E,
  inserirReservaE2E,
  novoRegistroReservas,
  removerReservasE2E,
  restaurarModuloReservas,
} from './utils/e2e-reservas';

const BASE_URL = '/reservas/bloqueios';

const MENSAGEM_403_PERFIL =
  'Recurso não permitido para o seu perfil de usuário.';
const MENSAGEM_403_ESPACO_OUTRO =
  'Seu perfil não possui permissão para usar espaços de outro condomínio.';
const MENSAGEM_403_OUTRO =
  'Seu perfil não possui permissão para acessar bloqueios de outro condomínio.';
const MENSAGEM_400_SUPER_SEM_CONDOMINIO =
  'Informe o condomínio (uuid_condominio).';

/** Campos do bloqueio na resposta (só admin e super). */
const CAMPOS_BLOQUEIO = [
  'uuid',
  'uuid_condominio',
  'uuid_espaco',
  'espaco',
  'data_inicio',
  'data_fim',
  'recorrente_anual',
  'motivo',
  'created_at',
  'created_by',
  'updated_at',
  'updated_by',
];

interface Conflito {
  uuid: string;
  status: string;
  data: string;
  hora_inicio: string | null;
  espaco: { uuid: string; nome: string };
  unidade: { uuid: string; unidade: string };
  reservado_por: { uuid: string; nome: string };
}

/**
 * Bloqueios de datas (change `reservas-de-espacos`, tarefas 2.3 e 2.4, specs
 * `espacos-reservaveis` e `isolamento-multitenant-reservas`). As reservas dos
 * conflitos são inseridas direto no banco, em datas futuras (2031), para não
 * depender do relógio; a que já passou (2020) não é conflito.
 */
describe('Reservas: bloqueios (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let jwtService: JwtService;
  let configService: ConfigService;
  let fx: FixtureDoisCondominios;
  const registro = novoRegistroReservas();
  const fotos: FotoModuloReservas[] = [];

  let moradorBToken: string;
  let quadraB: string;
  let salaoB: string;
  let quadraA: string;

  const http = () => request(app.getHttpServer());
  const comToken = (token: string, req: request.Test) =>
    req.set('Authorization', `Bearer ${token}`);

  const listar = (token: string, query = '') =>
    comToken(token, http().get(`${BASE_URL}${query}`));
  const criar = (token: string, corpo: object) =>
    comToken(token, http().post(BASE_URL).send(corpo));
  const remover = (token: string, uuid: string) =>
    comToken(token, http().delete(`${BASE_URL}/${uuid}`));

  const registrar = (res: request.Response) => {
    const uuid = (res.body as { uuid?: string }).uuid;
    if (uuid) {
      registro.bloqueios.push(uuid);
    }
    return res;
  };

  /** Reserva da unidade do morador ativo do B. */
  const reservaB = (
    uuidEspaco: string,
    data: string,
    extra: { horaInicio?: string; horaFim?: string; status?: string } = {},
  ) =>
    inserirReservaE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      uuidEspaco,
      uuidUnidade: fx.condominioB.unidade.uuid,
      uuidUsuario: fx.b.moradorAtivo.uuid,
      data,
      ...extra,
    });

  const uuidsDos = (conflitos: Conflito[]) =>
    conflitos.map((c) => c.uuid).sort();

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

    fotos.push(await fotografarModuloReservas(knex, fx.condominioA.uuid));
    await definirModuloReservas(knex, fx.condominioA.uuid, true);
    await definirModuloReservas(knex, fx.condominioB.uuid, true);

    moradorBToken = tokenDoUsuarioFixture(
      jwtService,
      configService,
      fx.b.moradorAtivo,
    );

    quadraB = await inserirEspacoE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      nome: 'Bloqueios quadra B',
    });
    salaoB = await inserirEspacoE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      nome: 'Bloqueios salão B',
      modo: 'dia_inteiro',
      hora_abertura: null,
      hora_fechamento: null,
      duracao_bloco_minutos: null,
      antecedencia_min_dias: 2,
      antecedencia_max_dias: 150,
      limite_tipo: 'reservas_ativas',
      quem_pode_reservar: 'proprietario_e_locatario',
    });
    quadraA = await inserirEspacoE2E(knex, registro, {
      uuidCondominio: fx.condominioA.uuid,
      nome: 'Bloqueios quadra A',
    });
  });

  afterAll(async () => {
    if (fx) {
      await removerReservasE2E(knex, registro);
      for (const foto of fotos) {
        await restaurarModuloReservas(knex, foto);
      }
      await removerFixtureDoisCondominios(knex, fx);
    }
    await app.close();
    await knex.destroy();
  });

  describe('POST /reservas/bloqueios', () => {
    it('Bloqueio de Carnaval para todos os espaços: 201, sem espaço, sem conflitos, com auditoria', async () => {
      const res = registrar(
        await criar(fx.tokens.adminB, {
          data_inicio: '2031-02-21',
          data_fim: '2031-02-26',
          motivo: '  Carnaval  ',
        }).expect(201),
      );

      expect(Object.keys(res.body as object).sort()).toEqual(
        [...CAMPOS_BLOQUEIO, 'conflitos'].sort(),
      );
      expect(res.body).toMatchObject({
        uuid_condominio: fx.condominioB.uuid,
        uuid_espaco: null,
        espaco: null,
        data_inicio: '2031-02-21',
        data_fim: '2031-02-26',
        recorrente_anual: false,
        motivo: 'Carnaval',
        conflitos: [],
        created_by: fx.b.admin.email,
      });
      expect(
        await knex('auditoria')
          .where('description', 'like', `%${res.body.uuid}%`)
          .select('method', 'user_mail'),
      ).toEqual([{ method: 'POST', user_mail: fx.b.admin.email }]);
    });

    it('um dia só: data_fim é opcional e vale a data de início', async () => {
      const res = registrar(
        await criar(fx.tokens.adminB, {
          data_inicio: '2031-05-01',
          motivo: 'Dia do trabalho',
          uuid_espaco: quadraB,
        }).expect(201),
      );

      expect(res.body).toMatchObject({
        data_inicio: '2031-05-01',
        data_fim: '2031-05-01',
        uuid_espaco: quadraB,
        espaco: { uuid: quadraB, nome: 'Bloqueios quadra B' },
      });
    });

    it('Evento do condomínio em dia já reservado: o bloqueio é criado, as reservas continuam confirmadas e saem como conflitos', async () => {
      const oito = await reservaB(quadraB, '2031-03-12', {
        horaInicio: '08:00:00',
        horaFim: '09:00:00',
      });
      const nove = await reservaB(quadraB, '2031-03-12', {
        horaInicio: '09:00:00',
        horaFim: '10:00:00',
        status: 'pendente',
      });
      // Não são conflitos: cancelada, outro espaço e outro dia.
      await reservaB(quadraB, '2031-03-12', {
        horaInicio: '10:00:00',
        horaFim: '11:00:00',
        status: 'cancelada',
      });
      await reservaB(salaoB, '2031-03-12');
      await reservaB(quadraB, '2031-03-13', {
        horaInicio: '08:00:00',
        horaFim: '09:00:00',
      });

      const res = registrar(
        await criar(fx.tokens.adminB, {
          data_inicio: '2031-03-12',
          data_fim: '2031-03-12',
          motivo: 'Evento do condomínio',
          uuid_espaco: quadraB,
        }).expect(201),
      );

      const conflitos = res.body.conflitos as Conflito[];
      expect(uuidsDos(conflitos)).toEqual([oito, nove].sort());
      expect(conflitos.find((c) => c.uuid === oito)).toMatchObject({
        status: 'confirmada',
        data: '2031-03-12',
        hora_inicio: '08:00',
        hora_fim: '09:00',
        espaco: { uuid: quadraB, nome: 'Bloqueios quadra B' },
        unidade: {
          uuid: fx.condominioB.unidade.uuid,
          unidade: fx.condominioB.unidade.codigo,
        },
        reservado_por: {
          uuid: fx.b.moradorAtivo.uuid,
          nome: fx.b.moradorAtivo.nome,
        },
      });
      expect(
        await knex('reservas').whereIn('uuid', [oito, nove]).pluck('status'),
      ).toEqual(expect.arrayContaining(['confirmada', 'pendente']));
    });

    it('bloqueio geral lista os conflitos de todos os espaços do condomínio, e não os do outro', async () => {
      const naQuadra = await reservaB(quadraB, '2031-04-10', {
        horaInicio: '06:00:00',
        horaFim: '07:00:00',
      });
      const noSalao = await reservaB(salaoB, '2031-04-11');
      await inserirReservaE2E(knex, registro, {
        uuidCondominio: fx.condominioA.uuid,
        uuidEspaco: quadraA,
        uuidUnidade: (
          await knex('usuarios')
            .where({ uuid: fx.a.morador.uuid })
            .first('uuid_unidade')
        ).uuid_unidade as string,
        uuidUsuario: fx.a.morador.uuid,
        data: '2031-04-10',
        horaInicio: '06:00:00',
        horaFim: '07:00:00',
      });

      const res = registrar(
        await criar(fx.tokens.adminB, {
          data_inicio: '2031-04-10',
          data_fim: '2031-04-11',
          motivo: 'Dedetização',
        }).expect(201),
      );

      expect(uuidsDos(res.body.conflitos as Conflito[])).toEqual(
        [naQuadra, noSalao].sort(),
      );
    });

    it('Bloqueio anual do salão em 25/12: lista a reserva futura de 25/12 e não a que já passou', async () => {
      const futura = await reservaB(salaoB, '2031-12-25');
      await reservaB(salaoB, '2020-12-25');

      const res = registrar(
        await criar(fx.tokens.adminB, {
          data_inicio: '2026-12-25',
          data_fim: '2026-12-25',
          recorrente_anual: true,
          motivo: 'Natal',
          uuid_espaco: salaoB,
        }).expect(201),
      );

      expect(res.body.recorrente_anual).toBe(true);
      expect(uuidsDos(res.body.conflitos as Conflito[])).toEqual([futura]);
    });

    it('Bloqueio com espaço de outro condomínio: 403 sem gravar', async () => {
      const motivo = 'Espaço de outro condomínio';

      const res = await criar(fx.tokens.adminB, {
        data_inicio: '2031-06-01',
        motivo,
        uuid_espaco: quadraA,
      }).expect(403);

      expect(res.body.message).toBe(MENSAGEM_403_ESPACO_OUTRO);
      expect(
        await knex('espaco_bloqueios').where({ motivo }).first(),
      ).toBeUndefined();
    });

    it('admin com uuid_condominio de outro condomínio: 403', async () => {
      await criar(fx.tokens.adminB, {
        data_inicio: '2031-06-02',
        motivo: 'Outro condomínio',
        uuid_condominio: fx.condominioA.uuid,
      }).expect(403);
    });

    it('espaço inexistente: 404', async () => {
      await criar(fx.tokens.adminB, {
        data_inicio: '2031-06-03',
        motivo: 'Inexistente',
        uuid_espaco: '00000000-0000-4000-8000-000000000000',
      }).expect(404);
    });

    it('super com uuid_condominio: 201 no condomínio informado', async () => {
      const res = registrar(
        await criar(fx.tokens.super, {
          data_inicio: '2031-07-01',
          motivo: 'Pelo super',
          uuid_condominio: fx.condominioB.uuid,
        }).expect(201),
      );
      expect(res.body.uuid_condominio).toBe(fx.condominioB.uuid);
    });

    it('super só com o espaço: o condomínio é o do espaço', async () => {
      const res = registrar(
        await criar(fx.tokens.super, {
          data_inicio: '2031-07-02',
          motivo: 'Super pelo espaço',
          uuid_espaco: quadraB,
        }).expect(201),
      );
      expect(res.body.uuid_condominio).toBe(fx.condominioB.uuid);
    });

    it('super sem condomínio nem espaço, com mais de um condomínio: 400', async () => {
      const res = await criar(fx.tokens.super, {
        data_inicio: '2031-07-03',
        motivo: 'Super sem nada',
      }).expect(400);
      expect(res.body.message).toBe(MENSAGEM_400_SUPER_SEM_CONDOMINIO);
    });

    it.each<[string, object, string]>([
      [
        'sem motivo',
        { motivo: undefined },
        'O motivo do bloqueio é obrigatório.',
      ],
      [
        'motivo só com espaços',
        { motivo: '   ' },
        'O motivo do bloqueio é obrigatório.',
      ],
      [
        'motivo longo',
        { motivo: 'x'.repeat(256) },
        'O motivo deve ter até 255 caracteres.',
      ],
      [
        'data inexistente',
        { data_inicio: '2031-02-30' },
        'A data de início deve ser uma data válida (AAAA-MM-DD).',
      ],
      [
        'data em outro formato',
        { data_fim: '01/03/2031' },
        'A data de fim deve ser uma data válida (AAAA-MM-DD).',
      ],
      [
        'fim antes do início',
        { data_inicio: '2031-03-10', data_fim: '2031-03-09' },
        'A data de fim não pode ser anterior à data de início.',
      ],
      [
        'anual não booleano',
        { recorrente_anual: 'sim' },
        'O campo recorrente_anual deve ser verdadeiro ou falso.',
      ],
    ])('%s: 400', async (_rotulo, mudanca, mensagem) => {
      const res = await criar(fx.tokens.adminB, {
        data_inicio: '2031-03-01',
        data_fim: '2031-03-02',
        motivo: 'Validação',
        ...mudanca,
      }).expect(400);

      expect([res.body.message].flat()).toEqual([mensagem]);
    });

    it.each<[string, () => string]>([
      ['morador', () => moradorBToken],
      ['portaria', () => fx.tokens.portariaB],
    ])('%s: 403', async (_rotulo, token) => {
      const res = await criar(token(), {
        data_inicio: '2031-03-01',
        motivo: 'Perfil',
      }).expect(403);
      expect(res.body.message).toBe(MENSAGEM_403_PERFIL);
    });
  });

  describe('GET /reservas/bloqueios', () => {
    let doB: string;
    let doA: string;

    beforeAll(async () => {
      doB = await inserirBloqueioE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        uuidEspaco: salaoB,
        dataInicio: '2026-12-31',
        dataFim: '2027-01-01',
        recorrenteAnual: true,
        motivo: 'Réveillon',
      });
      doA = await inserirBloqueioE2E(knex, registro, {
        uuidCondominio: fx.condominioA.uuid,
        uuidEspaco: null,
        dataInicio: '2031-09-07',
        motivo: 'Independência',
      });
    });

    it('Dois condomínios: o admin vê os do próprio, com o espaço, e nenhum do outro', async () => {
      const res = await listar(fx.tokens.adminB).expect(200);
      const lista = res.body as Array<{
        uuid: string;
        uuid_condominio: string;
        espaco: { nome: string } | null;
        data_inicio: string;
      }>;

      expect(lista.map((b) => b.uuid)).toContain(doB);
      expect(lista.map((b) => b.uuid)).not.toContain(doA);
      expect(
        lista.every((b) => b.uuid_condominio === fx.condominioB.uuid),
      ).toBe(true);
      expect(lista.find((b) => b.uuid === doB)).toMatchObject({
        espaco: { nome: 'Bloqueios salão B' },
        data_inicio: '2026-12-31',
        data_fim: '2027-01-01',
        recorrente_anual: true,
      });
      const datas = lista.map((b) => b.data_inicio);
      expect(datas).toEqual([...datas].sort());
    });

    it('super com uuid_condominio vê o condomínio informado; sem ele, 400', async () => {
      const res = await listar(
        fx.tokens.super,
        `?uuid_condominio=${fx.condominioA.uuid}`,
      ).expect(200);
      expect(
        (res.body as Array<{ uuid: string }>).map((b) => b.uuid),
      ).toContain(doA);

      await listar(fx.tokens.super).expect(400);
    });

    it.each<[string, () => string]>([
      ['morador', () => moradorBToken],
      ['portaria', () => fx.tokens.portariaB],
    ])('%s: 403', async (_rotulo, token) => {
      await listar(token()).expect(403);
    });
  });

  describe('DELETE /reservas/bloqueios/:id', () => {
    it('Remover um bloqueio: 204, a linha sai e a auditoria registra as datas e o motivo', async () => {
      const uuid = await inserirBloqueioE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        uuidEspaco: null,
        dataInicio: '2031-02-21',
        dataFim: '2031-02-26',
        motivo: 'Carnaval a remover',
      });

      await remover(fx.tokens.adminB, uuid).expect(204);

      expect(
        await knex('espaco_bloqueios').where({ uuid }).first(),
      ).toBeUndefined();
      expect(
        await knex('auditoria')
          .where('description', 'like', `%${uuid}%`)
          .pluck('description'),
      ).toEqual([
        `Bloqueio removido: 2031-02-21 a 2031-02-26, motivo "Carnaval a remover". (uuid: ${uuid})`,
      ]);
    });

    it('admin de outro condomínio: 403 e o bloqueio continua', async () => {
      const uuid = await inserirBloqueioE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        uuidEspaco: null,
        dataInicio: '2031-08-01',
        motivo: 'Não remover',
      });

      const res = await remover(fx.tokens.adminA, uuid).expect(403);

      expect(res.body.message).toBe(MENSAGEM_403_OUTRO);
      expect(
        await knex('espaco_bloqueios').where({ uuid }).first(),
      ).toBeDefined();
    });

    it('inexistente: 404', async () => {
      await remover(
        fx.tokens.adminB,
        '00000000-0000-4000-8000-000000000000',
      ).expect(404);
    });

    it('morador: 403', async () => {
      const uuid = await inserirBloqueioE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        uuidEspaco: null,
        dataInicio: '2031-08-02',
        motivo: 'Morador não remove',
      });
      await remover(moradorBToken, uuid).expect(403);
    });
  });

  it('Módulo desligado: o admin recebe 403 MODULO_INATIVO', async () => {
    await definirModuloReservas(knex, fx.condominioB.uuid, false);
    try {
      const res = await listar(fx.tokens.adminB).expect(403);
      expect(res.body).toMatchObject({
        codigo: 'MODULO_INATIVO',
        modulo: 'reservas',
      });
    } finally {
      await definirModuloReservas(knex, fx.condominioB.uuid, true);
    }
  });
});
