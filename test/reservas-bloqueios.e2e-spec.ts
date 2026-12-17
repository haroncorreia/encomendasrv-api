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

/** Recusas do bloqueio semanal e por faixa (card #279, design D6). */
const MENSAGEM_400_ANUAL_E_SEMANAL =
  'O bloqueio não pode ser anual e semanal ao mesmo tempo.';
const MENSAGEM_400_FAIXA_SO_EM_HORARIO =
  'A faixa de horário só vale para o bloqueio de um espaço reservado por horário.';
const MENSAGEM_400_DIAS =
  'Os dias da semana devem ser uma lista não vazia, sem repetição, de inteiros de 0 (domingo) a 6 (sábado).';
const MENSAGEM_400_SO_UMA_HORA =
  'Informe a hora de início e a de fim do bloqueio, ou nenhuma das duas.';
const MENSAGEM_400_FIM_ANTES_DO_INICIO =
  'A hora de fim do bloqueio deve ser posterior à hora de início.';

/** Campos do bloqueio na resposta (só admin e super). */
const CAMPOS_BLOQUEIO = [
  'uuid',
  'uuid_condominio',
  'uuid_espaco',
  'espaco',
  'data_inicio',
  'data_fim',
  'recorrente_anual',
  // Change `bloqueios-recorrentes-por-horario` (card #279, design D1).
  'dias_semana',
  'hora_inicio',
  'hora_fim',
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

  /**
   * Bloqueio semanal e por faixa de horário (change
   * `bloqueios-recorrentes-por-horario`, card #279, tarefa 2.2, design D1, D2
   * e D6 a D8, spec `espacos-reservaveis`): os dois exemplos do cliente, a
   * vigência sem término, as recusas, os campos novos na resposta, os
   * conflitos e a auditoria. Os espaços são só destes testes, para os
   * conflitos não verem as reservas dos outros.
   */
  describe('bloqueio semanal e por faixa de horário (card #279)', () => {
    let salaoSemanal: string;
    let quadraAulas: string;

    /** A linha gravada, com as datas como texto. */
    const linhaDo = (uuid: string) =>
      knex('espaco_bloqueios')
        .where({ uuid })
        .first(
          knex.raw("DATE_FORMAT(data_inicio, '%Y-%m-%d') AS data_inicio"),
          knex.raw("DATE_FORMAT(data_fim, '%Y-%m-%d') AS data_fim"),
          'dias_semana',
          'hora_inicio',
          'hora_fim',
        );

    const auditoriaDo = (uuid: string) =>
      knex('auditoria')
        .where('description', 'like', `%${uuid}%`)
        .pluck('description');

    beforeAll(async () => {
      salaoSemanal = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: 'Bloqueios salão semanal B',
        modo: 'dia_inteiro',
        hora_abertura: null,
        hora_fechamento: null,
        duracao_bloco_minutos: null,
        antecedencia_min_dias: 2,
        antecedencia_max_dias: 150,
        limite_tipo: 'reservas_ativas',
        quem_pode_reservar: 'proprietario_e_locatario',
      });
      quadraAulas = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: 'Bloqueios quadra das aulas B',
      });
    });

    it('Exemplo 1: salão toda terça e quinta, o dia inteiro, sem término: 201 com dias_semana [2, 4] e data_fim 9999-12-31; conflitos só nas terças e quintas da vigência; auditoria com os dias', async () => {
      const terca = await reservaB(salaoSemanal, '2031-11-11');
      const quinta = await reservaB(salaoSemanal, '2031-11-13');
      // Não são conflitos: quarta, terça antes do início e terça que já passou.
      await reservaB(salaoSemanal, '2031-11-12');
      await reservaB(salaoSemanal, '2031-10-28');
      await reservaB(salaoSemanal, '2020-11-10');

      const res = registrar(
        await criar(fx.tokens.adminB, {
          data_inicio: '2031-11-04',
          motivo: 'Manutenção semanal',
          uuid_espaco: salaoSemanal,
          dias_semana: [4, 2],
        }).expect(201),
      );

      expect(Object.keys(res.body as object).sort()).toEqual(
        [...CAMPOS_BLOQUEIO, 'conflitos'].sort(),
      );
      expect(res.body).toMatchObject({
        uuid_condominio: fx.condominioB.uuid,
        uuid_espaco: salaoSemanal,
        espaco: { uuid: salaoSemanal, nome: 'Bloqueios salão semanal B' },
        data_inicio: '2031-11-04',
        data_fim: '9999-12-31',
        recorrente_anual: false,
        dias_semana: [2, 4],
        hora_inicio: null,
        hora_fim: null,
        motivo: 'Manutenção semanal',
      });
      expect(uuidsDos(res.body.conflitos as Conflito[])).toEqual(
        [terca, quinta].sort(),
      );
      expect(await linhaDo(res.body.uuid as string)).toEqual({
        data_inicio: '2031-11-04',
        data_fim: '9999-12-31',
        dias_semana: 20,
        hora_inicio: null,
        hora_fim: null,
      });
      expect(await auditoriaDo(res.body.uuid as string)).toEqual([
        `Bloqueio criado: toda terça e quinta, a partir de 2031-11-04, motivo "Manutenção semanal". (uuid: ${res.body.uuid})`,
      ]);
    });

    it('Exemplo 2: quadra seg/qua/sex das 08:00 às 10:00, até 31/03: 201 com a faixa; conflitos só nos blocos da faixa, nos dias marcados e na vigência; auditoria com os dias e a faixa', async () => {
      const bloco = (inicio: string, fim: string) => ({
        horaInicio: inicio,
        horaFim: fim,
      });
      const segundaOito = await reservaB(
        quadraAulas,
        '2031-03-17',
        bloco('08:00:00', '09:00:00'),
      );
      const segundaNove = await reservaB(
        quadraAulas,
        '2031-03-17',
        bloco('09:00:00', '10:00:00'),
      );
      const quartaNove = await reservaB(
        quadraAulas,
        '2031-03-19',
        bloco('09:00:00', '10:00:00'),
      );
      // Não são conflitos: os blocos que encostam na faixa, a terça (dia não
      // marcado) e a segunda depois do fim da vigência.
      await reservaB(quadraAulas, '2031-03-17', bloco('07:00:00', '08:00:00'));
      await reservaB(quadraAulas, '2031-03-17', bloco('10:00:00', '11:00:00'));
      await reservaB(quadraAulas, '2031-03-18', bloco('08:00:00', '09:00:00'));
      await reservaB(quadraAulas, '2031-04-07', bloco('08:00:00', '09:00:00'));

      const res = registrar(
        await criar(fx.tokens.adminB, {
          data_inicio: '2031-03-10',
          data_fim: '2031-03-31',
          motivo: 'Aulas das crianças',
          uuid_espaco: quadraAulas,
          dias_semana: [1, 3, 5],
          hora_inicio: '08:00',
          hora_fim: '10:00',
        }).expect(201),
      );

      expect(res.body).toMatchObject({
        uuid_espaco: quadraAulas,
        data_inicio: '2031-03-10',
        data_fim: '2031-03-31',
        recorrente_anual: false,
        dias_semana: [1, 3, 5],
        hora_inicio: '08:00',
        hora_fim: '10:00',
      });
      expect(uuidsDos(res.body.conflitos as Conflito[])).toEqual(
        [segundaOito, segundaNove, quartaNove].sort(),
      );
      expect(await linhaDo(res.body.uuid as string)).toEqual({
        data_inicio: '2031-03-10',
        data_fim: '2031-03-31',
        dias_semana: 42,
        hora_inicio: '08:00:00',
        hora_fim: '10:00:00',
      });
      expect(await auditoriaDo(res.body.uuid as string)).toEqual([
        `Bloqueio criado: toda segunda, quarta e sexta, 08:00–10:00, de 2031-03-10 a 2031-03-31, motivo "Aulas das crianças". (uuid: ${res.body.uuid})`,
      ]);
    });

    it('faixa sem dias da semana e sem data_fim: um dia só, bloqueado só na faixa; conflito só no bloco da faixa', async () => {
      const dasTres = await reservaB(quadraAulas, '2031-05-06', {
        horaInicio: '15:00:00',
        horaFim: '16:00:00',
      });
      await reservaB(quadraAulas, '2031-05-06', {
        horaInicio: '16:00:00',
        horaFim: '17:00:00',
      });

      const res = registrar(
        await criar(fx.tokens.adminB, {
          data_inicio: '2031-05-06',
          motivo: 'Manutenção da rede',
          uuid_espaco: quadraAulas,
          hora_inicio: '14:00',
          hora_fim: '16:00',
        }).expect(201),
      );

      expect(res.body).toMatchObject({
        data_inicio: '2031-05-06',
        data_fim: '2031-05-06',
        dias_semana: null,
        hora_inicio: '14:00',
        hora_fim: '16:00',
      });
      expect(uuidsDos(res.body.conflitos as Conflito[])).toEqual([dasTres]);
      expect(await auditoriaDo(res.body.uuid as string)).toEqual([
        `Bloqueio criado: 2031-05-06 a 2031-05-06, 14:00–16:00, motivo "Manutenção da rede". (uuid: ${res.body.uuid})`,
      ]);
    });

    it('faixa até a meia-noite: o fim 24:00 é gravado e devolvido como 24:00', async () => {
      const res = registrar(
        await criar(fx.tokens.adminB, {
          data_inicio: '2031-05-09',
          motivo: 'Iluminação em manutenção',
          uuid_espaco: quadraAulas,
          dias_semana: [5],
          hora_inicio: '18:00',
          hora_fim: '24:00',
        }).expect(201),
      );

      expect(res.body).toMatchObject({
        hora_inicio: '18:00',
        hora_fim: '24:00',
      });
      expect(await linhaDo(res.body.uuid as string)).toMatchObject({
        hora_inicio: '18:00:00',
        hora_fim: '24:00:00',
      });
    });

    it('não semanal sem data_fim: continua de um dia só, com os campos novos nulos', async () => {
      const res = registrar(
        await criar(fx.tokens.adminB, {
          data_inicio: '2031-05-07',
          motivo: 'Dia só',
          uuid_espaco: salaoSemanal,
        }).expect(201),
      );

      expect(res.body).toMatchObject({
        data_inicio: '2031-05-07',
        data_fim: '2031-05-07',
        recorrente_anual: false,
        dias_semana: null,
        hora_inicio: null,
        hora_fim: null,
      });
    });

    it('Payload antigo (app 1.5.0), idêntico: 201 como antes, com dias_semana, hora_inicio e hora_fim nulos; a auditoria descreve as datas', async () => {
      const corpo = {
        data_inicio: '2031-12-25',
        data_fim: '2031-12-25',
        motivo: 'Natal do payload antigo',
        uuid_espaco: salaoSemanal,
        recorrente_anual: true,
      };

      const res = registrar(await criar(fx.tokens.adminB, corpo).expect(201));

      expect(Object.keys(res.body as object).sort()).toEqual(
        [...CAMPOS_BLOQUEIO, 'conflitos'].sort(),
      );
      expect(res.body).toMatchObject({
        ...corpo,
        espaco: { uuid: salaoSemanal, nome: 'Bloqueios salão semanal B' },
        dias_semana: null,
        hora_inicio: null,
        hora_fim: null,
      });
      expect(await linhaDo(res.body.uuid as string)).toEqual({
        data_inicio: '2031-12-25',
        data_fim: '2031-12-25',
        dias_semana: null,
        hora_inicio: null,
        hora_fim: null,
      });
      expect(await auditoriaDo(res.body.uuid as string)).toEqual([
        `Bloqueio criado: 2031-12-25 a 2031-12-25, todo ano, motivo "Natal do payload antigo". (uuid: ${res.body.uuid})`,
      ]);
    });

    it.each<[string, () => object, string]>([
      [
        'Anual e semanal juntos',
        () => ({
          uuid_espaco: salaoSemanal,
          recorrente_anual: true,
          dias_semana: [2],
        }),
        MENSAGEM_400_ANUAL_E_SEMANAL,
      ],
      [
        'faixa num bloqueio geral (sem espaço)',
        () => ({ dias_semana: [1], hora_inicio: '08:00', hora_fim: '10:00' }),
        MENSAGEM_400_FAIXA_SO_EM_HORARIO,
      ],
      [
        'Faixa no salão (dia inteiro)',
        () => ({
          uuid_espaco: salaoSemanal,
          dias_semana: [2],
          hora_inicio: '08:00',
          hora_fim: '10:00',
        }),
        MENSAGEM_400_FAIXA_SO_EM_HORARIO,
      ],
      [
        'dias_semana vazio',
        () => ({ uuid_espaco: salaoSemanal, dias_semana: [] }),
        MENSAGEM_400_DIAS,
      ],
      [
        'dias_semana fora de 0 a 6',
        () => ({ uuid_espaco: salaoSemanal, dias_semana: [7] }),
        MENSAGEM_400_DIAS,
      ],
      [
        'só uma das horas',
        () => ({ uuid_espaco: quadraAulas, hora_inicio: '08:00' }),
        MENSAGEM_400_SO_UMA_HORA,
      ],
      [
        'fim da faixa antes do início',
        () => ({
          uuid_espaco: quadraAulas,
          hora_inicio: '10:00',
          hora_fim: '08:00',
        }),
        MENSAGEM_400_FIM_ANTES_DO_INICIO,
      ],
    ])('%s: 400 sem gravar', async (rotulo, mudanca, mensagem) => {
      const motivo = `Validação #279: ${rotulo}`;

      const res = await criar(fx.tokens.adminB, {
        data_inicio: '2031-06-03',
        motivo,
        ...mudanca(),
      }).expect(400);

      expect([res.body.message].flat()).toEqual([mensagem]);
      expect(
        await knex('espaco_bloqueios').where({ motivo }).first(),
      ).toBeUndefined();
    });

    it('GET devolve os campos novos: os dias em ordem e a faixa em HH:MM no semanal; nulos no bloqueio antigo', async () => {
      const semanal = await inserirBloqueioE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        uuidEspaco: quadraAulas,
        dataInicio: '2031-09-01',
        dataFim: '9999-12-31',
        diasSemana: [5, 1, 3],
        horaInicio: '18:00',
        horaFim: '19:30',
        motivo: 'Treino',
      });
      const antigo = await inserirBloqueioE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        uuidEspaco: null,
        dataInicio: '2031-09-07',
        motivo: 'Feriado antigo',
      });

      const res = await listar(fx.tokens.adminB).expect(200);
      const lista = res.body as Array<Record<string, unknown>>;

      for (const item of lista) {
        expect(Object.keys(item).sort()).toEqual([...CAMPOS_BLOQUEIO].sort());
      }
      expect(lista.find((b) => b.uuid === semanal)).toMatchObject({
        data_inicio: '2031-09-01',
        data_fim: '9999-12-31',
        recorrente_anual: false,
        dias_semana: [1, 3, 5],
        hora_inicio: '18:00',
        hora_fim: '19:30',
      });
      expect(lista.find((b) => b.uuid === antigo)).toMatchObject({
        data_inicio: '2031-09-07',
        data_fim: '2031-09-07',
        dias_semana: null,
        hora_inicio: null,
        hora_fim: null,
      });
    });

    it('Remover um semanal com faixa: 204, e a auditoria descreve os dias, a faixa e a vigência', async () => {
      const uuid = await inserirBloqueioE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        uuidEspaco: quadraAulas,
        dataInicio: '2031-09-02',
        dataFim: '9999-12-31',
        diasSemana: [2, 4],
        horaInicio: '18:00',
        horaFim: '19:00',
        motivo: 'Treino a remover',
      });

      await remover(fx.tokens.adminB, uuid).expect(204);

      expect(
        await knex('espaco_bloqueios').where({ uuid }).first(),
      ).toBeUndefined();
      expect(await auditoriaDo(uuid)).toEqual([
        `Bloqueio removido: toda terça e quinta, 18:00–19:00, a partir de 2031-09-02, motivo "Treino a remover". (uuid: ${uuid})`,
      ]);
    });

    describe('dois condomínios', () => {
      it('Semanal geral do B: os conflitos são só as reservas do B nos dias marcados, nenhuma do A', async () => {
        const unidadeA = (
          await knex('usuarios')
            .where({ uuid: fx.a.morador.uuid })
            .first('uuid_unidade')
        ).uuid_unidade as string;
        const segundaNoB = await reservaB(quadraAulas, '2031-08-04', {
          horaInicio: '08:00:00',
          horaFim: '09:00:00',
        });
        // Não são conflitos: a terça do B e a segunda do A.
        await reservaB(quadraAulas, '2031-08-05', {
          horaInicio: '08:00:00',
          horaFim: '09:00:00',
        });
        await inserirReservaE2E(knex, registro, {
          uuidCondominio: fx.condominioA.uuid,
          uuidEspaco: quadraA,
          uuidUnidade: unidadeA,
          uuidUsuario: fx.a.morador.uuid,
          data: '2031-08-04',
          horaInicio: '08:00:00',
          horaFim: '09:00:00',
        });

        const res = registrar(
          await criar(fx.tokens.adminB, {
            data_inicio: '2031-08-04',
            data_fim: '2031-08-10',
            motivo: 'Semana de manutenção geral',
            dias_semana: [1],
          }).expect(201),
        );

        expect(res.body).toMatchObject({
          uuid_condominio: fx.condominioB.uuid,
          uuid_espaco: null,
          dias_semana: [1],
        });
        expect(uuidsDos(res.body.conflitos as Conflito[])).toEqual([
          segundaNoB,
        ]);
      });

      it('o admin do A não vê o semanal do B e recebe 403 ao removê-lo', async () => {
        const uuid = await inserirBloqueioE2E(knex, registro, {
          uuidCondominio: fx.condominioB.uuid,
          uuidEspaco: quadraAulas,
          dataInicio: '2031-09-03',
          dataFim: '9999-12-31',
          diasSemana: [3],
          horaInicio: '08:00',
          horaFim: '09:00',
          motivo: 'Semanal do B',
        });

        const res = await listar(fx.tokens.adminA).expect(200);
        expect(
          (res.body as Array<{ uuid: string }>).map((b) => b.uuid),
        ).not.toContain(uuid);

        const recusa = await remover(fx.tokens.adminA, uuid).expect(403);
        expect(recusa.body.message).toBe(MENSAGEM_403_OUTRO);
        expect(
          await knex('espaco_bloqueios').where({ uuid }).first(),
        ).toBeDefined();
      });

      it('Faixa com espaço de outro condomínio: 403 sem gravar (o espaço é conferido antes da faixa)', async () => {
        const motivo = 'Faixa em espaço de outro condomínio';

        const res = await criar(fx.tokens.adminB, {
          data_inicio: '2031-06-04',
          motivo,
          uuid_espaco: quadraA,
          dias_semana: [1],
          hora_inicio: '08:00',
          hora_fim: '10:00',
        }).expect(403);

        expect(res.body.message).toBe(MENSAGEM_403_ESPACO_OUTRO);
        expect(
          await knex('espaco_bloqueios').where({ motivo }).first(),
        ).toBeUndefined();
      });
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
