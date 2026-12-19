import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { Knex } from 'knex';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { Relogio } from '../src/common/tempo/relogio';
import { KNEX_CONNECTION } from '../src/database/database.constants';
import {
  criarFixtureDoisCondominios,
  FixtureDoisCondominios,
  inserirUsuarioFixture,
  removerFixtureDoisCondominios,
  tokenDoUsuarioFixture,
  UsuarioFixture,
} from './utils/e2e-dois-condominios';
import {
  definirModuloReservas,
  fotografarModuloReservas,
  FotoModuloReservas,
  inserirEspacoE2E,
  inserirReservaE2E,
  novoRegistroReservas,
  removerReservasE2E,
  restaurarModuloReservas,
} from './utils/e2e-reservas';
import { garantirSuperE2E, UsuarioDoBanco } from './utils/e2e-usuarios';

/** 10:00 de 10/03/2031 em Rio Branco (UTC-5). */
const AGORA = new Date('2031-03-10T15:00:00Z');

const CAMPOS_RESERVA_MORADOR = [
  'uuid',
  'uuid_espaco',
  'uuid_unidade',
  'data',
  'hora_inicio',
  'hora_fim',
  'status',
  'motivo',
  'created_at',
  'cancelada_em',
  'decidida_em',
  'espaco',
  'reservado_por',
  'minha',
  'pode_cancelar',
  'encerrada',
  // Change `reserva-pela-administracao` (design D6).
  'feita_pela_administracao',
];

const CAMPOS_RESERVA_AGENDA = [
  'uuid',
  'uuid_condominio',
  'uuid_espaco',
  'uuid_unidade',
  'uuid_usuario',
  'data',
  'hora_inicio',
  'hora_fim',
  'status',
  'motivo',
  'cancelada_em',
  'decidida_em',
  'created_at',
  'espaco',
  'unidade',
  'reservado_por',
  'cancelada_por',
  'decidida_por',
  'encerrada',
  // Change `reserva-pela-administracao` (design D6).
  'registrada_por',
  // Change `ciencia-da-taxa-na-reserva` (card #308, design D7).
  'ciencia_em',
];

interface Item {
  uuid: string;
  minha?: boolean;
  pode_cancelar?: boolean;
  encerrada?: boolean;
}

interface Pagina {
  data: Item[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

/**
 * `GET /reservas/minhas` e `GET /reservas` (change `reservas-de-espacos`,
 * tarefa 3.6, specs `reservas-de-espacos` e
 * `isolamento-multitenant-reservas`), com o relógio fixo em 10/03/2031 10:00
 * no fuso do condomínio.
 */
describe('Reservas: minhas e agenda (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let fx: FixtureDoisCondominios;
  const registro = novoRegistroReservas();
  const fotos: FotoModuloReservas[] = [];

  let moradorU1: string;
  let moradorU1b: UsuarioFixture;
  let moradorU2: UsuarioFixture;
  let moradorA: string;

  /** Reservas por rótulo (ver `beforeAll`). */
  const r: Record<string, string> = {};
  let quadraB: string;
  let salaoB: string;

  const get = (token: string, url: string) =>
    request(app.getHttpServer())
      .get(url)
      .set('Authorization', `Bearer ${token}`);

  const uuids = (itens: Item[]) => itens.map((item) => item.uuid);

  /** Ordem esperada entre reservas do mesmo dia e hora: por uuid. */
  const porUuid = (...rotulos: string[]) =>
    rotulos.map((rotulo) => r[rotulo]).sort();

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(Relogio)
      .useValue({ agora: () => AGORA })
      .compile();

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
    const jwtService = app.get(JwtService);
    const configService = app.get(ConfigService);
    fx = await criarFixtureDoisCondominios(knex, jwtService, configService);

    fotos.push(await fotografarModuloReservas(knex, fx.condominioA.uuid));
    await definirModuloReservas(knex, fx.condominioA.uuid, true);
    await definirModuloReservas(knex, fx.condominioB.uuid, true);

    moradorU1 = tokenDoUsuarioFixture(
      jwtService,
      configService,
      fx.b.moradorAtivo,
    );
    moradorA = fx.tokens.moradorA;
    moradorU1b = await inserirUsuarioFixture(knex, fx, {
      perfil: 'morador',
      condominio: fx.condominioB,
      aprovado: true,
      rotulo: 'listaU1b',
    });
    moradorU2 = await inserirUsuarioFixture(knex, fx, {
      perfil: 'morador',
      condominio: fx.condominioB,
      aprovado: true,
      rotulo: 'listaU2',
    });
    await knex('usuarios')
      .where({ uuid: moradorU2.uuid })
      .update({ uuid_unidade: fx.condominioB.outraUnidade.uuid });

    quadraB = await inserirEspacoE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      nome: 'Lista quadra',
    });
    const areiaB = await inserirEspacoE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      nome: 'Lista areia',
    });
    salaoB = await inserirEspacoE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      nome: 'Lista salão',
      modo: 'dia_inteiro',
      hora_abertura: null,
      hora_fechamento: null,
      duracao_bloco_minutos: null,
      antecedencia_min_dias: 2,
      antecedencia_max_dias: 150,
      limite_tipo: 'reservas_ativas',
      quem_pode_reservar: 'proprietario_e_locatario',
    });
    const quadraA = await inserirEspacoE2E(knex, registro, {
      uuidCondominio: fx.condominioA.uuid,
      nome: 'Lista quadra do A',
    });

    const U1 = fx.condominioB.unidade.uuid;
    const U2 = fx.condominioB.outraUnidade.uuid;
    const reserva = (
      uuidEspaco: string,
      uuidUnidade: string,
      uuidUsuario: string,
      data: string,
      horas: [string, string] | null,
      status = 'confirmada',
    ) =>
      inserirReservaE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        uuidEspaco,
        uuidUnidade,
        uuidUsuario,
        data,
        horaInicio: horas?.[0] ?? null,
        horaFim: horas?.[1] ?? null,
        status,
      });

    const eu = fx.b.moradorAtivo.uuid;
    r.r1 = await reserva(quadraB, U1, eu, '2031-03-12', ['08:00', '09:00']);
    r.r2 = await reserva(
      areiaB,
      U1,
      eu,
      '2031-03-11',
      ['09:00', '10:00'],
      'pendente',
    );
    r.r3 = await reserva(quadraB, U1, eu, '2031-03-05', ['08:00', '09:00']);
    r.r4 = await reserva(
      quadraB,
      U1,
      eu,
      '2031-03-01',
      ['08:00', '09:00'],
      'cancelada',
    );
    await knex('reservas')
      .where({ uuid: r.r4 })
      .update({
        motivo: 'Manutenção',
        cancelada_por: fx.b.admin.uuid,
        cancelada_em: new Date('2031-02-28T12:00:00Z'),
      });
    // Outro morador da mesma unidade.
    r.r5 = await reserva(quadraB, U1, moradorU1b.uuid, '2031-03-11', [
      '07:00',
      '08:00',
    ]);
    // Hoje: uma encerrada às 10:00 (agora) e outra em andamento.
    r.r6 = await reserva(areiaB, U1, eu, '2031-03-10', ['09:00', '10:00']);
    r.r7 = await reserva(quadraB, U1, eu, '2031-03-10', ['10:00', '11:00']);
    // Unidade 2: fora das "minhas" da unidade 1.
    r.r8 = await reserva(quadraB, U2, moradorU2.uuid, '2031-03-11', [
      '08:00',
      '09:00',
    ]);
    r.r10 = await reserva(salaoB, U2, moradorU2.uuid, '2031-03-11', null);
    r.r11 = await reserva(areiaB, U2, moradorU2.uuid, '2031-03-11', [
      '08:00',
      '09:00',
    ]);
    // Feita por um morador depois revogado: continua com a unidade.
    r.r12 = await reserva(
      quadraB,
      U1,
      fx.b.moradorRevogado.uuid,
      '2031-03-20',
      ['08:00', '09:00'],
    );

    // Condomínio A.
    const unidadeA = await knex('usuarios')
      .where({ uuid: fx.a.morador.uuid })
      .first('uuid_unidade');
    r.r9 = await inserirReservaE2E(knex, registro, {
      uuidCondominio: fx.condominioA.uuid,
      uuidEspaco: quadraA,
      uuidUnidade: unidadeA.uuid_unidade,
      uuidUsuario: fx.a.morador.uuid,
      data: '2031-03-11',
      horaInicio: '08:00',
      horaFim: '09:00',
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

  describe('GET /reservas/minhas', () => {
    it('as da unidade, de todos os status: futuras em ordem cronológica, depois as passadas da mais recente para a mais antiga', async () => {
      const res = await get(moradorU1, '/reservas/minhas').expect(200);
      const itens = res.body as Item[];

      expect(uuids(itens)).toEqual(
        ['r7', 'r5', 'r2', 'r1', 'r12', 'r6', 'r3', 'r4'].map((k) => r[k]),
      );
      for (const item of itens) {
        expect(Object.keys(item).sort()).toEqual(
          [...CAMPOS_RESERVA_MORADOR].sort(),
        );
      }
    });

    it('Reserva de outro morador da unidade: aparece, e quem chama não pode cancelá-la', async () => {
      const itens = (await get(moradorU1, '/reservas/minhas').expect(200))
        .body as Item[];
      const flags = (rotulo: string) => {
        const item = itens.find((i) => i.uuid === r[rotulo])!;
        return [item.minha, item.pode_cancelar];
      };

      expect(flags('r1')).toEqual([true, true]);
      expect(flags('r2')).toEqual([true, true]); // pendente
      expect(flags('r5')).toEqual([false, false]); // outro morador
      expect(flags('r7')).toEqual([true, false]); // já começou
      expect(flags('r6')).toEqual([true, false]); // já terminou
      expect(flags('r4')).toEqual([true, false]); // cancelada
      expect(flags('r12')).toEqual([false, false]); // morador revogado
    });

    it('cada reserva diz se já está encerrada, pelo relógio do condomínio (o app não depende do relógio do aparelho)', async () => {
      const itens = (await get(moradorU1, '/reservas/minhas').expect(200))
        .body as Item[];
      const encerrada = (rotulo: string) =>
        itens.find((i) => i.uuid === r[rotulo])!.encerrada;

      expect(
        ['r7', 'r5', 'r2', 'r1', 'r12', 'r6', 'r3', 'r4'].map((rotulo) => [
          rotulo,
          encerrada(rotulo),
        ]),
      ).toEqual([
        ['r7', false], // em andamento
        ['r5', false],
        ['r2', false],
        ['r1', false],
        ['r12', false],
        ['r6', true], // terminou agora, às 10:00
        ['r3', true],
        ['r4', true], // cancelada, no passado
      ]);
    });

    it('Histórico antigo: a encerrada há mais de 12 meses não aparece; a de exatamente 12 meses aparece, por último', async () => {
      const antiga = (data: string) =>
        inserirReservaE2E(knex, registro, {
          uuidCondominio: fx.condominioB.uuid,
          uuidEspaco: quadraB,
          uuidUnidade: fx.condominioB.unidade.uuid,
          uuidUsuario: fx.b.moradorAtivo.uuid,
          data,
          horaInicio: '08:00',
          horaFim: '09:00',
        });
      const maisDe12Meses = await antiga('2030-03-09');
      const exatos12Meses = await antiga('2030-03-10');

      try {
        const itens = (await get(moradorU1, '/reservas/minhas').expect(200))
          .body as Item[];

        expect(uuids(itens)).toEqual([
          ...['r7', 'r5', 'r2', 'r1', 'r12', 'r6', 'r3', 'r4'].map((k) => r[k]),
          exatos12Meses,
        ]);
        expect(itens.at(-1)).toMatchObject({ encerrada: true });

        // A agenda do admin não tem esse limite.
        const agenda = (
          await get(
            fx.tokens.adminB,
            '/reservas?de=2030-03-09&ate=2030-03-10',
          ).expect(200)
        ).body as Pagina;
        expect(agenda.data.map((item) => [item.uuid, item.encerrada])).toEqual([
          [maisDe12Meses, true],
          [exatos12Meses, true],
        ]);
      } finally {
        await knex('reservas')
          .whereIn('uuid', [maisDe12Meses, exatos12Meses])
          .del();
      }
    });

    it('a reserva cancelada traz o motivo, sem identificar quem cancelou', async () => {
      const itens = (await get(moradorU1, '/reservas/minhas').expect(200))
        .body as Array<Record<string, unknown>>;
      const cancelada = itens.find((i) => i.uuid === r.r4)!;

      expect(cancelada).toMatchObject({
        status: 'cancelada',
        motivo: 'Manutenção',
        data: '2031-03-01',
        hora_inicio: '08:00',
        hora_fim: '09:00',
        espaco: { uuid: quadraB, nome: 'Lista quadra', modo: 'horario' },
      });
      expect(JSON.stringify(cancelada)).not.toContain(fx.b.admin.uuid);
      expect(JSON.stringify(itens)).not.toContain(moradorU2.nome);
    });

    it('o outro condomínio vê só as dele', async () => {
      const itens = (await get(moradorA, '/reservas/minhas').expect(200))
        .body as Item[];
      expect(uuids(itens)).toContain(r.r9);
      expect(uuids(itens)).not.toEqual(expect.arrayContaining([r.r1]));
    });

    it.each<[string, () => string]>([
      ['admin', () => fx.tokens.adminB],
      ['portaria', () => fx.tokens.portariaB],
      ['super', () => fx.tokens.super],
    ])('%s: 403', async (_rotulo, token) => {
      await get(token(), '/reservas/minhas').expect(403);
    });
  });

  describe('GET /reservas (agenda)', () => {
    /** Todas as do condomínio B, na ordem da agenda. */
    const ORDEM_B = () => [
      r.r4,
      r.r3,
      r.r6,
      r.r7,
      r.r10, // dia inteiro: sem hora, antes dos blocos
      r.r5,
      ...porUuid('r8', 'r11'), // mesmo dia e hora: por uuid
      r.r2,
      r.r1,
      r.r12,
    ];

    it('Dois condomínios: o admin vê as do próprio, em ordem de data, hora e uuid, paginadas', async () => {
      const res = await get(fx.tokens.adminB, '/reservas').expect(200);
      const pagina = res.body as Pagina;

      expect(Object.keys(pagina).sort()).toEqual(
        ['data', 'limit', 'page', 'total', 'totalPages'].sort(),
      );
      expect(pagina).toMatchObject({
        total: 11,
        page: 1,
        limit: 20,
        totalPages: 1,
      });
      expect(uuids(pagina.data)).toEqual(ORDEM_B());
      expect(uuids(pagina.data)).not.toContain(r.r9);
    });

    it('as páginas, juntas, repetem a lista inteira, sem repetir nem pular', async () => {
      const paginas: string[] = [];
      for (let page = 1; page <= 4; page++) {
        const res = await get(
          fx.tokens.adminB,
          `/reservas?limit=3&page=${page}`,
        ).expect(200);
        const pagina = res.body as Pagina;
        expect(pagina).toMatchObject({ total: 11, limit: 3, totalPages: 4 });
        paginas.push(...uuids(pagina.data));
      }

      expect(paginas).toEqual(ORDEM_B());
    });

    it('item da agenda: espaço, unidade, quem reservou, status, motivo e quem cancelou', async () => {
      const res = await get(
        fx.tokens.adminB,
        '/reservas?status=cancelada',
      ).expect(200);
      const [item] = (res.body as Pagina).data as unknown as Array<
        Record<string, unknown>
      >;

      expect(Object.keys(item).sort()).toEqual(
        [...CAMPOS_RESERVA_AGENDA].sort(),
      );
      expect(item).toMatchObject({
        uuid: r.r4,
        status: 'cancelada',
        motivo: 'Manutenção',
        data: '2031-03-01',
        hora_inicio: '08:00',
        espaco: { uuid: quadraB, nome: 'Lista quadra', modo: 'horario' },
        unidade: {
          uuid: fx.condominioB.unidade.uuid,
          unidade: fx.condominioB.unidade.codigo,
        },
        reservado_por: {
          uuid: fx.b.moradorAtivo.uuid,
          nome: fx.b.moradorAtivo.nome,
          situacao: 'ativo',
        },
        cancelada_por: { uuid: fx.b.admin.uuid, nome: fx.b.admin.nome },
        decidida_por: null,
        encerrada: true,
      });
    });

    it('item da agenda diz se a reserva já está encerrada, pelo relógio do condomínio', async () => {
      const res = await get(
        fx.tokens.adminB,
        '/reservas?de=2031-03-10&ate=2031-03-11&uuid_espaco=' + quadraB,
      ).expect(200);

      expect(
        (res.body as Pagina).data.map((item) => [item.uuid, item.encerrada]),
      ).toEqual([
        [r.r7, false], // hoje, das 10:00 às 11:00: em andamento
        [r.r5, false],
        [r.r8, false],
      ]);
      const hoje = await get(
        fx.tokens.adminB,
        '/reservas?de=2031-03-10&ate=2031-03-10',
      ).expect(200);
      expect(
        (hoje.body as Pagina).data.map((item) => [item.uuid, item.encerrada]),
      ).toEqual([
        [r.r6, true], // das 09:00 às 10:00: terminou agora
        [r.r7, false],
      ]);
    });

    it('Morador revogado com reserva futura: a reserva continua na agenda, com o morador como revogado', async () => {
      const res = await get(
        fx.tokens.adminB,
        '/reservas?de=2031-03-20&ate=2031-03-20',
      ).expect(200);

      expect((res.body as Pagina).data).toEqual([
        expect.objectContaining({
          uuid: r.r12,
          status: 'confirmada',
          reservado_por: expect.objectContaining({ situacao: 'revogado' }),
        }),
      ]);
    });

    it.each<[string, string, () => string[]]>([
      [
        'Agenda filtrada por período',
        '?de=2031-03-11&ate=2031-03-11',
        () => [r.r10, r.r5, ...porUuid('r8', 'r11'), r.r2],
      ],
      ['Agenda filtrada por espaço', '', () => [r.r10]],
      ['por status', '?status=pendente', () => [r.r2]],
    ])('%s', async (_rotulo, query, esperado) => {
      const url =
        query === '' ? `/reservas?uuid_espaco=${salaoB}` : `/reservas${query}`;
      const res = await get(fx.tokens.adminB, url).expect(200);

      expect(uuids((res.body as Pagina).data)).toEqual(esperado());
    });

    it('o admin do outro condomínio não vê nenhuma do B', async () => {
      const res = await get(fx.tokens.adminA, '/reservas?limit=100').expect(
        200,
      );
      const vistos = uuids((res.body as Pagina).data);

      expect(vistos).toContain(r.r9);
      expect(vistos.filter((u) => ORDEM_B().includes(u))).toEqual([]);
    });

    it('super com uuid_condominio vê o condomínio informado; sem ele, 400', async () => {
      const res = await get(
        fx.tokens.super,
        `/reservas?uuid_condominio=${fx.condominioB.uuid}`,
      ).expect(200);
      expect(uuids((res.body as Pagina).data)).toEqual(ORDEM_B());

      const sem = await get(fx.tokens.super, '/reservas').expect(400);
      expect(sem.body.message).toBe('Informe o condomínio (uuid_condominio).');
    });

    it.each<[string, string, string]>([
      [
        'status inválido',
        '?status=aprovada',
        'O status deve ser pendente, confirmada, cancelada ou recusada.',
      ],
      [
        'data inválida',
        '?de=2031-02-30',
        'A data inicial (de) deve ser uma data válida (AAAA-MM-DD).',
      ],
      [
        'ate inválida',
        '?ate=31/03/2031',
        'A data final (ate) deve ser uma data válida (AAAA-MM-DD).',
      ],
      [
        'espaço inválido',
        '?uuid_espaco=abc',
        'O espaço deve ser um UUID válido.',
      ],
      [
        'período invertido',
        '?de=2031-03-12&ate=2031-03-11',
        'A data final (ate) não pode ser anterior à inicial (de).',
      ],
    ])('%s: 400', async (_rotulo, query, mensagem) => {
      const res = await get(fx.tokens.adminB, `/reservas${query}`).expect(400);
      expect([res.body.message].flat()).toEqual([mensagem]);
    });

    it.each(['?page=0', '?limit=101', '?limit=abc'])(
      'paginação inválida (%s): 400',
      async (query) => {
        await get(fx.tokens.adminB, `/reservas${query}`).expect(400);
      },
    );

    it.each<[string, () => string]>([
      ['morador', () => moradorU1],
      ['portaria', () => fx.tokens.portariaB],
    ])('%s: 403', async (_rotulo, token) => {
      await get(token(), '/reservas').expect(403);
    });
  });

  /**
   * Reserva feita pela administração em nome do morador (change
   * `reserva-pela-administracao`, tarefa 3.1, design D6, spec
   * `reservas-de-espacos`): a agenda mostra quem a registrou; o morador vê
   * só que foi feita pela administração. Num espaço próprio, criado aqui,
   * para não mudar as listas dos testes acima.
   */
  describe('reserva feita pela administração', () => {
    let quadraAdm: string;
    let superE2E: UsuarioDoBanco;
    const ra: Record<string, string> = {};

    interface ItemAgenda {
      uuid: string;
      reservado_por: { uuid: string; nome: string };
      registrada_por: { uuid: string; nome: string } | null;
    }

    const agendaDaQuadra = async (token: string, extra = '') =>
      (
        (
          await get(token, `/reservas?uuid_espaco=${quadraAdm}${extra}`).expect(
            200,
          )
        ).body as { data: ItemAgenda[] }
      ).data;

    beforeAll(async () => {
      superE2E = await garantirSuperE2E(knex);
      quadraAdm = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: 'Lista quadra da administração',
      });

      const doMoradorU1 = (data: string, registradaPor?: string) =>
        inserirReservaE2E(knex, registro, {
          uuidCondominio: fx.condominioB.uuid,
          uuidEspaco: quadraAdm,
          uuidUnidade: fx.condominioB.unidade.uuid,
          uuidUsuario: fx.b.moradorAtivo.uuid,
          data,
          horaInicio: '08:00',
          horaFim: '09:00',
          registradaPor,
        });

      ra.peloAdmin = await doMoradorU1('2031-03-21', fx.b.admin.uuid);
      ra.peloSuper = await doMoradorU1('2031-03-22', superE2E.uuid);
      ra.propria = await doMoradorU1('2031-03-23');
    });

    it('Reserva registrada pela administração na agenda: o morador como quem reservou e registrada_por com o nome do admin; null na reserva do próprio morador', async () => {
      const itens = await agendaDaQuadra(fx.tokens.adminB);
      const item = (uuid: string) => itens.find((i) => i.uuid === uuid)!;

      expect(item(ra.peloAdmin)).toMatchObject({
        reservado_por: {
          uuid: fx.b.moradorAtivo.uuid,
          nome: fx.b.moradorAtivo.nome,
        },
        registrada_por: { uuid: fx.b.admin.uuid, nome: fx.b.admin.nome },
      });
      expect(item(ra.propria).registrada_por).toBeNull();
    });

    it('Reserva registrada pelo super: registrada_por traz "Plataforma" para o admin, e o nome para o super', async () => {
      const doAdmin = await agendaDaQuadra(fx.tokens.adminB);
      const doSuper = await agendaDaQuadra(
        fx.tokens.super,
        `&uuid_condominio=${fx.condominioB.uuid}`,
      );
      const registradaPor = (itens: ItemAgenda[]) =>
        itens.find((i) => i.uuid === ra.peloSuper)!.registrada_por;

      expect(registradaPor(doAdmin)).toEqual({
        uuid: superE2E.uuid,
        nome: 'Plataforma',
      });
      expect(registradaPor(doSuper)).toEqual({
        uuid: superE2E.uuid,
        nome: superE2E.nome,
      });
    });

    it('Reserva feita pela administração em /reservas/minhas: dele (minha e pode_cancelar), com feita_pela_administracao, sem dados de quem a registrou; false nas próprias', async () => {
      const itens = (await get(moradorU1, '/reservas/minhas').expect(200))
        .body as Array<Record<string, unknown>>;
      const item = (uuid: string) => itens.find((i) => i.uuid === uuid)!;

      for (const uuid of [ra.peloAdmin, ra.peloSuper]) {
        expect(item(uuid)).toMatchObject({
          feita_pela_administracao: true,
          minha: true,
          pode_cancelar: true,
          reservado_por: {
            uuid: fx.b.moradorAtivo.uuid,
            nome: fx.b.moradorAtivo.nome,
          },
        });
        const json = JSON.stringify(item(uuid));
        for (const dado of [
          fx.b.admin.uuid,
          fx.b.admin.nome,
          fx.b.admin.email,
          superE2E.uuid,
          superE2E.nome,
          'Plataforma',
        ]) {
          expect(json).not.toContain(dado);
        }
      }
      expect(item(ra.propria)).toMatchObject({
        feita_pela_administracao: false,
        minha: true,
      });
      expect(item(r.r1)).toMatchObject({ feita_pela_administracao: false });
    });

    it('Morador cancela a reserva feita em seu nome: 200, e o bloco volta a ficar livre', async () => {
      const criada = await request(app.getHttpServer())
        .post('/reservas/em-nome-de-morador')
        .set('Authorization', `Bearer ${fx.tokens.adminB}`)
        .send({
          uuid_morador: fx.b.moradorAtivo.uuid,
          uuid_espaco: quadraAdm,
          data: '2031-03-24',
          hora_inicio: '10:00',
        })
        .expect(201);
      const uuid = (criada.body as { uuid: string }).uuid;

      const cancelada = await request(app.getHttpServer())
        .patch(`/reservas/${uuid}/cancelar`)
        .set('Authorization', `Bearer ${moradorU1}`)
        .expect(200);

      expect(cancelada.body).toMatchObject({
        uuid,
        status: 'cancelada',
        feita_pela_administracao: true,
        pode_cancelar: false,
      });
      const disponibilidade = (
        await get(
          moradorU1,
          `/reservas/espacos/${quadraAdm}/disponibilidade?data=2031-03-24`,
        ).expect(200)
      ).body as {
        blocos: Array<{ hora_inicio: string; situacao: string }>;
      };
      expect(
        disponibilidade.blocos.find((b) => b.hora_inicio === '10:00'),
      ).toMatchObject({ situacao: 'livre' });
    });
  });

  it('Módulo desligado: 403 MODULO_INATIVO nas duas listagens', async () => {
    await definirModuloReservas(knex, fx.condominioB.uuid, false);
    try {
      for (const [token, url] of [
        [moradorU1, '/reservas/minhas'],
        [fx.tokens.adminB, '/reservas'],
      ]) {
        const res = await get(token, url).expect(403);
        expect(res.body.codigo).toBe('MODULO_INATIVO');
      }
    } finally {
      await definirModuloReservas(knex, fx.condominioB.uuid, true);
    }
  });

  /**
   * Ciência da taxa na agenda (card #308, change `ciencia-da-taxa-na-reserva`,
   * tarefa 2.6, design D7, spec `reservas-de-espacos`, "Agenda do condomínio
   * para o admin", "Ciência na agenda"): o item da agenda traz `ciencia_em`
   * (ISO, ou nulo sem ciência); as reservas do morador não mudam.
   */
  describe('ciência da taxa na agenda', () => {
    let salaoComTaxa: string;
    const rc: Record<string, string> = {};

    beforeAll(async () => {
      salaoComTaxa = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: 'Lista salão com taxa',
        taxa_valor: 273,
        prazo_cancelamento_sem_taxa_dias: 21,
      });

      // Com ciência, pela API, como o app novo reserva.
      const res = await request(app.getHttpServer())
        .post('/reservas')
        .set('Authorization', `Bearer ${moradorU1}`)
        .send({
          uuid_espaco: salaoComTaxa,
          data: '2031-03-24',
          hora_inicio: '08:00',
          ciente_taxa: true,
        })
        .expect(201);
      rc.comCiencia = (res.body as { uuid: string }).uuid;
      registro.reservas.push(rc.comCiencia);

      // Sem ciência, como a gravada pelo app 1.5.0.
      rc.semCiencia = await inserirReservaE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        uuidEspaco: salaoComTaxa,
        uuidUnidade: fx.condominioB.outraUnidade.uuid,
        uuidUsuario: moradorU2.uuid,
        data: '2031-03-24',
        horaInicio: '09:00',
        horaFim: '10:00',
      });
    });

    it.each<[string, () => string, () => string]>([
      ['admin', () => fx.tokens.adminB, () => ''],
      [
        'super',
        () => fx.tokens.super,
        () => `&uuid_condominio=${fx.condominioB.uuid}`,
      ],
    ])(
      'Ciência na agenda (%s): a reserva com ciência traz ciencia_em com o instante, em ISO; a feita pelo app 1.5.0, nulo',
      async (_rotulo, token, extra) => {
        const res = await get(
          token(),
          `/reservas?uuid_espaco=${salaoComTaxa}${extra()}`,
        ).expect(200);
        const gravada = await knex('reservas')
          .where({ uuid: rc.comCiencia })
          .first<{ ciencia_em: Date }>('ciencia_em');

        expect(
          (res.body as { data: Array<Record<string, unknown>> }).data.map(
            (item) => [item.uuid, item.ciencia_em],
          ),
        ).toEqual([
          [rc.comCiencia, gravada.ciencia_em.toISOString()],
          [rc.semCiencia, null],
        ]);
      },
    );

    it('as reservas do morador (/reservas/minhas) não trazem a ciência', async () => {
      const itens = (await get(moradorU1, '/reservas/minhas').expect(200))
        .body as Array<Record<string, unknown>>;
      const item = itens.find((i) => i.uuid === rc.comCiencia);

      expect(item).toBeDefined();
      expect(Object.keys(item!).sort()).toEqual(
        [...CAMPOS_RESERVA_MORADOR].sort(),
      );
    });
  });
});
