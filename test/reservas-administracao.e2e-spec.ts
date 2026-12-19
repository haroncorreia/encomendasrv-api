import { randomUUID } from 'crypto';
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
import { PushService } from '../src/push/push.service';
import {
  criarFixtureDoisCondominios,
  FixtureDoisCondominios,
  inserirUnidadeFixture,
  inserirUsuarioFixture,
  removerFixtureDoisCondominios,
  tokenDoUsuarioFixture,
  UsuarioFixture,
} from './utils/e2e-dois-condominios';
import {
  definirModuloReservas,
  fotografarModuloReservas,
  FotoModuloReservas,
  inserirBloqueioE2E,
  inserirEspacoE2E,
  novoRegistroReservas,
  removerReservasE2E,
  restaurarModuloReservas,
} from './utils/e2e-reservas';
import { garantirSuperE2E, UsuarioDoBanco } from './utils/e2e-usuarios';

const URL_ADMINISTRACAO = '/reservas/em-nome-de-morador';

const MENSAGEM_403_PERFIL =
  'Recurso não permitido para o seu perfil de usuário.';

const MENSAGEM_403_ESPACO =
  'Seu perfil não possui permissão para usar espaços de outro condomínio.';

const MENSAGEM_403_MORADOR =
  'Seu perfil não possui permissão para reservar em nome de morador de outro condomínio.';

/** Campos da resposta da rota nova: a reserva como a agenda a mostra. */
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
  'registrada_por',
  // Change `ciencia-da-taxa-na-reserva` (card #308, design D7): sempre nulo
  // aqui, porque a reserva pela administração não leva ciência.
  'ciencia_em',
];

/** 10:00 de 10/03/2031 em Rio Branco (UTC-5). "Amanhã" é 11/03/2031. */
const AGORA = new Date('2031-03-10T15:00:00Z');

/**
 * `POST /reservas/em-nome-de-morador` (change `reserva-pela-administracao`,
 * card #281, tarefas 2.3 e 2.4, design D1 a D5, specs `reservas-de-espacos`
 * e `isolamento-multitenant-reservas`): o admin e o `super` reservam em nome
 * de um morador, com as regras do morador, e a reserva nasce confirmada. O
 * relógio fica em 10/03/2031 10:00 no fuso do condomínio, e o push é
 * simulado.
 */
describe('Reservas: reserva pela administração (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let fx: FixtureDoisCondominios;
  const registro = novoRegistroReservas();
  const fotos: FotoModuloReservas[] = [];
  const push = { sendToUser: jest.fn(), sendToUsers: jest.fn() };

  let superE2E: UsuarioDoBanco;
  /** Morador da unidade 1 do B (`fx.b.moradorAtivo`, proprietário). */
  let moradorU1: UsuarioFixture;
  let tokenMoradorU1: string;
  /** Morador da unidade 2 do B. */
  let tokenMoradorU2: string;
  /** Morador locatário, da unidade 3 do B. */
  let locatario: UsuarioFixture;
  let tokenLocatario: string;
  /** Morador aprovado do B sem unidade. */
  let semUnidade: UsuarioFixture;

  let quadraB: string;
  let areiaB: string;
  let churrasqueiraB: string;
  let inativoB: string;
  let quadraA: string;
  /** Quadra com aula seg/qua/sex das 08:00 às 10:00 (card #279). */
  let quadraAulasB: string;

  const http = () => request(app.getHttpServer());
  const reservarEmNome = (token: string, corpo: object) =>
    http()
      .post(URL_ADMINISTRACAO)
      .set('Authorization', `Bearer ${token}`)
      .send(corpo);
  const reservarComoMorador = (token: string, corpo: object) =>
    http()
      .post('/reservas')
      .set('Authorization', `Bearer ${token}`)
      .send(corpo);

  const reservasNoDia = (uuidEspaco: string, data: string) =>
    knex('reservas').where({ uuid_espaco: uuidEspaco, data });

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(Relogio)
      .useValue({ agora: () => AGORA })
      .overrideProvider(PushService)
      .useValue(push)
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
    superE2E = await garantirSuperE2E(knex);

    fotos.push(await fotografarModuloReservas(knex, fx.condominioA.uuid));
    await definirModuloReservas(knex, fx.condominioA.uuid, true);
    await definirModuloReservas(knex, fx.condominioB.uuid, true);

    const token = (usuario: UsuarioFixture) =>
      tokenDoUsuarioFixture(jwtService, configService, usuario);
    const novoMorador = (rotulo: string) =>
      inserirUsuarioFixture(knex, fx, {
        perfil: 'morador',
        condominio: fx.condominioB,
        aprovado: true,
        rotulo,
      });

    moradorU1 = fx.b.moradorAtivo;
    tokenMoradorU1 = token(moradorU1);

    const u2 = await novoMorador('admReservaU2');
    await knex('usuarios')
      .where({ uuid: u2.uuid })
      .update({ uuid_unidade: fx.condominioB.outraUnidade.uuid });
    tokenMoradorU2 = token(u2);

    const unidade3 = await inserirUnidadeFixture(knex, fx, {
      condominio: fx.condominioB,
      codigo: 'ADM3',
    });
    locatario = await novoMorador('admReservaLocatario');
    await knex('usuarios')
      .where({ uuid: locatario.uuid })
      .update({ uuid_unidade: unidade3.uuid, vinculo: 'locatario' });
    tokenLocatario = token(locatario);

    semUnidade = await novoMorador('admReservaSemUnidade');
    await knex('usuarios')
      .where({ uuid: semUnidade.uuid })
      .update({ uuid_unidade: null });

    const doB = { uuidCondominio: fx.condominioB.uuid };
    quadraB = await inserirEspacoE2E(knex, registro, {
      ...doB,
      nome: 'Adm quadra de tênis',
    });
    areiaB = await inserirEspacoE2E(knex, registro, {
      ...doB,
      nome: 'Adm quadra de areia',
    });
    churrasqueiraB = await inserirEspacoE2E(knex, registro, {
      ...doB,
      nome: 'Adm churrasqueira',
      requer_aprovacao: true,
      quem_pode_reservar: 'proprietario_e_locatario',
    });
    inativoB = await inserirEspacoE2E(knex, registro, {
      ...doB,
      nome: 'Adm espaço inativo',
      ativo: false,
    });
    quadraA = await inserirEspacoE2E(knex, registro, {
      uuidCondominio: fx.condominioA.uuid,
      nome: 'Adm quadra do A',
    });

    await inserirBloqueioE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      uuidEspaco: areiaB,
      dataInicio: '2031-03-20',
      motivo: 'Torneio',
    });

    // Change `bloqueios-recorrentes-por-horario` (card #279): faixa semanal.
    quadraAulasB = await inserirEspacoE2E(knex, registro, {
      ...doB,
      nome: 'Adm quadra das aulas',
    });
    await inserirBloqueioE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      uuidEspaco: quadraAulasB,
      dataInicio: '2031-03-10',
      dataFim: '9999-12-31',
      diasSemana: [1, 3, 5],
      horaInicio: '08:00',
      horaFim: '10:00',
      motivo: 'Aulas das crianças',
    });
  });

  beforeEach(() => {
    push.sendToUser.mockReset().mockResolvedValue(undefined);
    push.sendToUsers.mockReset().mockResolvedValue(undefined);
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

  describe('POST /reservas/em-nome-de-morador', () => {
    it('Admin reserva para um morador: 201 com a reserva da unidade do morador, das 08:00 às 09:00, o morador como quem reservou e o admin como quem registrou, confirmada; auditoria com o morador, a unidade, o status e o uuid', async () => {
      const res = await reservarEmNome(fx.tokens.adminB, {
        uuid_morador: moradorU1.uuid,
        uuid_espaco: quadraB,
        data: '2031-03-11',
        hora_inicio: '08:00',
      }).expect(201);

      expect(Object.keys(res.body as object).sort()).toEqual(
        [...CAMPOS_RESERVA_AGENDA].sort(),
      );
      expect(res.body).toMatchObject({
        uuid_condominio: fx.condominioB.uuid,
        uuid_espaco: quadraB,
        uuid_unidade: fx.condominioB.unidade.uuid,
        uuid_usuario: moradorU1.uuid,
        data: '2031-03-11',
        hora_inicio: '08:00',
        hora_fim: '09:00',
        status: 'confirmada',
        motivo: null,
        espaco: {
          uuid: quadraB,
          nome: 'Adm quadra de tênis',
          modo: 'horario',
        },
        unidade: {
          uuid: fx.condominioB.unidade.uuid,
          unidade: fx.condominioB.unidade.codigo,
        },
        reservado_por: {
          uuid: moradorU1.uuid,
          nome: moradorU1.nome,
          situacao: 'ativo',
        },
        cancelada_por: null,
        decidida_por: { uuid: fx.b.admin.uuid, nome: fx.b.admin.nome },
        registrada_por: { uuid: fx.b.admin.uuid, nome: fx.b.admin.nome },
        encerrada: false,
      });
      expect(res.body.decidida_em).not.toBeNull();

      const gravada = await knex('reservas')
        .where({ uuid: res.body.uuid })
        .first();
      expect(gravada).toMatchObject({
        uuid_condominio: fx.condominioB.uuid,
        uuid_unidade: fx.condominioB.unidade.uuid,
        uuid_usuario: moradorU1.uuid,
        hora_inicio: '08:00:00',
        hora_fim: '09:00:00',
        status: 'confirmada',
        registrada_por: fx.b.admin.uuid,
        decidida_por: fx.b.admin.uuid,
        created_by: fx.b.admin.email,
        updated_by: fx.b.admin.email,
      });
      expect(gravada.decidida_em).toBeInstanceOf(Date);

      expect(
        await knex('auditoria')
          .where('description', 'like', `%${res.body.uuid}%`)
          .select('method', 'user_mail', 'description'),
      ).toEqual([
        {
          method: 'POST',
          user_mail: fx.b.admin.email,
          description: `Reserva criada pela administração em nome de ${moradorU1.nome} (unidade ${fx.condominioB.unidade.codigo}) (confirmada). (uuid: ${res.body.uuid})`,
        },
      ]);
    });

    it('Espaço com aprovação: a reserva nasce confirmada, decidida pelo admin, sem passar por pendente', async () => {
      const res = await reservarEmNome(fx.tokens.adminB, {
        uuid_morador: locatario.uuid,
        uuid_espaco: churrasqueiraB,
        data: '2031-03-12',
        hora_inicio: '12:00',
      }).expect(201);

      expect(res.body).toMatchObject({
        status: 'confirmada',
        uuid_usuario: locatario.uuid,
        decidida_por: { uuid: fx.b.admin.uuid, nome: fx.b.admin.nome },
      });
      const gravada = await knex('reservas')
        .where({ uuid: res.body.uuid })
        .first();
      expect(gravada).toMatchObject({
        status: 'confirmada',
        registrada_por: fx.b.admin.uuid,
        decidida_por: fx.b.admin.uuid,
      });
      expect(gravada.decidida_em).toBeInstanceOf(Date);
    });

    it.each<[string, () => string]>([
      [
        'Portaria tenta reservar em nome de um morador',
        () => fx.tokens.portariaB,
      ],
      ['Morador tenta reservar em nome de outro', () => tokenMoradorU2],
    ])('%s: 403 sem gravar nada', async (_rotulo, token) => {
      const res = await reservarEmNome(token(), {
        uuid_morador: moradorU1.uuid,
        uuid_espaco: areiaB,
        data: '2031-03-21',
        hora_inicio: '06:00',
      }).expect(403);

      expect(res.body.message).toBe(MENSAGEM_403_PERFIL);
      expect(await reservasNoDia(areiaB, '2031-03-21')).toEqual([]);
    });

    // O status vem logo depois do rótulo: o `%i` do título consome o segundo
    // argumento.
    it.each<[string, number, () => string, string]>([
      [
        'Morador inexistente',
        404,
        () => randomUUID(),
        'Morador não encontrado.',
      ],
      [
        'morador excluído',
        404,
        () => fx.b.excluido.uuid,
        'Morador não encontrado.',
      ],
      [
        'Usuário que não é morador (porteiro)',
        400,
        () => fx.b.portaria.uuid,
        'O usuário escolhido não é morador.',
      ],
      [
        'usuário que não é morador (o próprio admin)',
        400,
        () => fx.b.admin.uuid,
        'O usuário escolhido não é morador.',
      ],
      [
        'morador pendente',
        400,
        () => fx.b.moradorPendente.uuid,
        'O morador não está com o acesso aprovado.',
      ],
      [
        'Morador revogado',
        400,
        () => fx.b.moradorRevogado.uuid,
        'O morador não está com o acesso aprovado.',
      ],
      [
        'Morador sem unidade',
        400,
        () => semUnidade.uuid,
        'O morador não tem unidade vinculada.',
      ],
    ])('%s: %i sem gravar nada', async (_rotulo, status, uuid, mensagem) => {
      const res = await reservarEmNome(fx.tokens.adminB, {
        uuid_morador: uuid(),
        uuid_espaco: areiaB,
        data: '2031-03-22',
        hora_inicio: '06:00',
      }).expect(status);

      expect(res.body.message).toBe(mensagem);
      expect(await reservasNoDia(areiaB, '2031-03-22')).toEqual([]);
    });

    /**
     * As recusas de regra comparadas com as do próprio morador: mesmo status,
     * `codigo` e mensagem, sem gravar nada (spec, "Regras do morador valem na
     * reserva pela administração").
     */
    it.each<
      [
        string,
        () => { token: string; uuid: string },
        () => object,
        number,
        string | undefined,
      ]
    >([
      [
        'Vínculo do morador: locatário numa quadra só de proprietários',
        () => ({ token: tokenLocatario, uuid: locatario.uuid }),
        () => ({
          uuid_espaco: quadraB,
          data: '2031-03-13',
          hora_inicio: '08:00',
        }),
        403,
        'VINCULO_NAO_PERMITIDO',
      ],
      [
        'antecedência: além de 30 dias',
        () => ({ token: tokenMoradorU1, uuid: moradorU1.uuid }),
        () => ({
          uuid_espaco: areiaB,
          data: '2031-04-10',
          hora_inicio: '08:00',
        }),
        400,
        'FORA_DA_ANTECEDENCIA',
      ],
      [
        'antecedência: hoje, com mínimo de 1 dia',
        () => ({ token: tokenMoradorU1, uuid: moradorU1.uuid }),
        () => ({
          uuid_espaco: areiaB,
          data: '2031-03-10',
          hora_inicio: '15:00',
        }),
        400,
        'FORA_DA_ANTECEDENCIA',
      ],
      [
        'data bloqueada',
        () => ({ token: tokenMoradorU1, uuid: moradorU1.uuid }),
        () => ({
          uuid_espaco: areiaB,
          data: '2031-03-20',
          hora_inicio: '08:00',
        }),
        400,
        'DATA_BLOQUEADA',
      ],
      [
        'faixa de horário bloqueada (aula na quadra, card #279)',
        () => ({ token: tokenMoradorU1, uuid: moradorU1.uuid }),
        () => ({
          uuid_espaco: quadraAulasB,
          data: '2031-03-17',
          hora_inicio: '09:00',
        }),
        400,
        'DATA_BLOQUEADA',
      ],
      [
        'hora fora dos blocos',
        () => ({ token: tokenMoradorU1, uuid: moradorU1.uuid }),
        () => ({
          uuid_espaco: areiaB,
          data: '2031-03-13',
          hora_inicio: '08:30',
        }),
        400,
        undefined,
      ],
      [
        'espaço desativado',
        () => ({ token: tokenMoradorU1, uuid: moradorU1.uuid }),
        () => ({
          uuid_espaco: inativoB,
          data: '2031-03-13',
          hora_inicio: '08:00',
        }),
        400,
        undefined,
      ],
    ])(
      '%s: mesmo status, codigo e mensagem da reserva do morador',
      async (_rotulo, morador, pedido, status, codigo) => {
        const { token, uuid } = morador();
        const corpo = pedido() as { uuid_espaco: string; data: string };

        const doMorador = await reservarComoMorador(token, corpo).expect(
          status,
        );
        const daAdministracao = await reservarEmNome(fx.tokens.adminB, {
          ...corpo,
          uuid_morador: uuid,
        }).expect(status);

        expect(daAdministracao.body).toEqual(doMorador.body);
        expect(daAdministracao.body.codigo).toBe(codigo);
        expect(await reservasNoDia(corpo.uuid_espaco, corpo.data)).toEqual([]);
      },
    );

    it('Quadra no horário da aula: a reserva pela administração na faixa dá 400 DATA_BLOQUEADA com o horário e o motivo, sem gravar; o bloco vizinho é aceito (card #279)', async () => {
      const naFaixa = await reservarEmNome(fx.tokens.adminB, {
        uuid_morador: moradorU1.uuid,
        uuid_espaco: quadraAulasB,
        data: '2031-03-17',
        hora_inicio: '08:00',
      }).expect(400);

      expect(naFaixa.body).toEqual({
        statusCode: 400,
        error: 'Bad Request',
        codigo: 'DATA_BLOQUEADA',
        message:
          'O espaço "Adm quadra das aulas" não aceita reservas das 08:00 às 10:00 em 17/03/2031. Motivo: Aulas das crianças',
      });
      expect(await reservasNoDia(quadraAulasB, '2031-03-17')).toEqual([]);

      await reservarEmNome(fx.tokens.adminB, {
        uuid_morador: moradorU1.uuid,
        uuid_espaco: quadraAulasB,
        data: '2031-03-17',
        hora_inicio: '10:00',
      }).expect(201);
      expect(await reservasNoDia(quadraAulasB, '2031-03-17')).toHaveLength(1);
    });

    it('Limite da unidade do morador: a segunda hora no mesmo dia dá o mesmo 409 LIMITE_RESERVAS_UNIDADE da reserva do morador', async () => {
      await reservarEmNome(fx.tokens.adminB, {
        uuid_morador: moradorU1.uuid,
        uuid_espaco: quadraB,
        data: '2031-03-15',
        hora_inicio: '08:00',
      }).expect(201);
      const corpo = {
        uuid_espaco: quadraB,
        data: '2031-03-15',
        hora_inicio: '10:00',
      };

      const doMorador = await reservarComoMorador(tokenMoradorU1, corpo).expect(
        409,
      );
      const daAdministracao = await reservarEmNome(fx.tokens.adminB, {
        ...corpo,
        uuid_morador: moradorU1.uuid,
      }).expect(409);

      expect(daAdministracao.body).toEqual(doMorador.body);
      expect(daAdministracao.body).toMatchObject({
        codigo: 'LIMITE_RESERVAS_UNIDADE',
        message:
          'A unidade já atingiu o limite de 1 hora por dia em "Adm quadra de tênis".',
      });
      expect(await reservasNoDia(quadraB, '2031-03-15')).toHaveLength(1);
    });

    it('Horário já ocupado: 409 HORARIO_OCUPADO sem gravar nada', async () => {
      await reservarComoMorador(tokenMoradorU2, {
        uuid_espaco: quadraB,
        data: '2031-03-14',
        hora_inicio: '09:00',
      }).expect(201);

      const res = await reservarEmNome(fx.tokens.adminB, {
        uuid_morador: moradorU1.uuid,
        uuid_espaco: quadraB,
        data: '2031-03-14',
        hora_inicio: '09:00',
      }).expect(409);

      expect(res.body).toMatchObject({
        statusCode: 409,
        error: 'Conflict',
        codigo: 'HORARIO_OCUPADO',
        message:
          'O horário das 09:00 às 10:00 de 14/03/2031 já está reservado.',
      });
      expect(await reservasNoDia(quadraB, '2031-03-14')).toHaveLength(1);
    });

    it('espaço inexistente: 404', async () => {
      await reservarEmNome(fx.tokens.adminB, {
        uuid_morador: moradorU1.uuid,
        uuid_espaco: randomUUID(),
        data: '2031-03-13',
        hora_inicio: '08:00',
      }).expect(404);
    });

    it.each<[string, object, string]>([
      [
        'sem uuid_morador',
        { uuid_morador: undefined },
        'Informe o morador (uuid_morador) da reserva.',
      ],
      [
        'uuid_morador inválido',
        { uuid_morador: 'abc' },
        'Informe o morador (uuid_morador) da reserva.',
      ],
      [
        'campo desconhecido',
        { uuid_unidade: randomUUID() },
        'property uuid_unidade should not exist',
      ],
    ])('%s: 400', async (_rotulo, mudanca, mensagem) => {
      const res = await reservarEmNome(fx.tokens.adminB, {
        uuid_morador: moradorU1.uuid,
        uuid_espaco: areiaB,
        data: '2031-03-23',
        hora_inicio: '08:00',
        ...mudanca,
      }).expect(400);

      expect([res.body.message].flat()).toEqual([mensagem]);
      expect(await reservasNoDia(areiaB, '2031-03-23')).toEqual([]);
    });

    it('Admin tenta reservar pelo POST /reservas: continua 403', async () => {
      const res = await reservarComoMorador(fx.tokens.adminB, {
        uuid_espaco: areiaB,
        data: '2031-03-24',
        hora_inicio: '06:00',
      }).expect(403);

      expect(res.body.message).toBe(MENSAGEM_403_PERFIL);
      expect(await reservasNoDia(areiaB, '2031-03-24')).toEqual([]);
    });

    it('Módulo desligado: 403 MODULO_INATIVO', async () => {
      await definirModuloReservas(knex, fx.condominioB.uuid, false);
      try {
        const res = await reservarEmNome(fx.tokens.adminB, {
          uuid_morador: moradorU1.uuid,
          uuid_espaco: areiaB,
          data: '2031-03-25',
          hora_inicio: '06:00',
        }).expect(403);
        expect(res.body).toMatchObject({
          codigo: 'MODULO_INATIVO',
          modulo: 'reservas',
        });
      } finally {
        await definirModuloReservas(knex, fx.condominioB.uuid, true);
      }
    });
  });

  /**
   * Isolamento (tarefa 2.4, spec `isolamento-multitenant-reservas`, "Reserva
   * pela administração no condomínio do espaço"): o condomínio da reserva é o
   * do espaço, e o morador tem de ser dele.
   */
  describe('dois condomínios', () => {
    it('Espaço de outro condomínio: o admin do A, em nome de um morador do A, reserva um espaço do B: 403 sem gravar', async () => {
      const res = await reservarEmNome(fx.tokens.adminA, {
        uuid_morador: fx.a.morador.uuid,
        uuid_espaco: areiaB,
        data: '2031-03-26',
        hora_inicio: '08:00',
      }).expect(403);

      expect(res.body.message).toBe(MENSAGEM_403_ESPACO);
      expect(await reservasNoDia(areiaB, '2031-03-26')).toEqual([]);
    });

    it.each<[string, () => string]>([
      ['Morador de outro condomínio', () => moradorU1.uuid],
      // O estado de quem é de outro condomínio não é revelado: 403, e não o
      // 400 de pendente, de não morador ou de sem unidade.
      ['morador pendente de outro condomínio', () => fx.b.moradorPendente.uuid],
      ['porteiro de outro condomínio', () => fx.b.portaria.uuid],
      ['morador sem unidade de outro condomínio', () => semUnidade.uuid],
    ])(
      '%s: o admin do A reserva um espaço do A em nome dele: 403 sem gravar',
      async (_rotulo, uuid) => {
        const res = await reservarEmNome(fx.tokens.adminA, {
          uuid_morador: uuid(),
          uuid_espaco: quadraA,
          data: '2031-03-26',
          hora_inicio: '08:00',
        }).expect(403);

        expect(res.body.message).toBe(MENSAGEM_403_MORADOR);
        expect(await reservasNoDia(quadraA, '2031-03-26')).toEqual([]);
      },
    );

    it('Super reserva em outro condomínio: espaço e morador do B: 201 com a reserva no condomínio B, registrada e decidida pelo super', async () => {
      const res = await reservarEmNome(fx.tokens.super, {
        uuid_morador: moradorU1.uuid,
        uuid_espaco: areiaB,
        data: '2031-03-27',
        hora_inicio: '08:00',
      }).expect(201);

      expect(res.body).toMatchObject({
        uuid_condominio: fx.condominioB.uuid,
        uuid_unidade: fx.condominioB.unidade.uuid,
        uuid_usuario: moradorU1.uuid,
        status: 'confirmada',
        decidida_por: { uuid: superE2E.uuid, nome: superE2E.nome },
        registrada_por: { uuid: superE2E.uuid, nome: superE2E.nome },
      });
      expect(
        await knex('reservas')
          .where({ uuid: res.body.uuid })
          .first('uuid_condominio', 'registrada_por', 'decidida_por'),
      ).toEqual({
        uuid_condominio: fx.condominioB.uuid,
        registrada_por: superE2E.uuid,
        decidida_por: superE2E.uuid,
      });
    });

    /**
     * O `ModuloAtivoGuard` deixa o `super` passar em toda rota de módulo (para
     * configurar o condomínio antes de ligá-lo). Na reserva em nome de um
     * morador, vale o módulo `reservas` no condomínio do espaço, também para
     * ele: conferido depois das checagens do espaço e antes das do morador,
     * com a mesma recusa do guard. Com o módulo ligado, o `super` reserva (201,
     * teste anterior).
     */
    it.each<[string, () => string]>([
      ['espaço e morador do B', () => moradorU1.uuid],
      ['morador inexistente, antes do 404 dele', () => randomUUID()],
    ])(
      'Super com Reservas desligado no condomínio do espaço (%s): 403 MODULO_INATIVO com o corpo do guard, sem gravar reserva, aviso nem auditoria',
      async (_rotulo, uuidMorador) => {
        const corpo = {
          uuid_morador: uuidMorador(),
          uuid_espaco: areiaB,
          data: '2031-03-29',
          hora_inicio: '08:00',
        };
        const notificacoesDoMorador = () =>
          knex('notificacoes')
            .where({ uuid_usuario: moradorU1.uuid })
            .orderBy('uuid')
            .pluck('uuid');
        const auditoriaDoSuper = () =>
          knex('auditoria')
            .where({ user_mail: superE2E.email })
            .orderBy('uuid')
            .pluck('uuid');
        const notificacoesAntes = await notificacoesDoMorador();
        const auditoriaAntes = await auditoriaDoSuper();

        await definirModuloReservas(knex, fx.condominioB.uuid, false);
        try {
          const doGuard = await reservarEmNome(fx.tokens.adminB, corpo).expect(
            403,
          );
          const res = await reservarEmNome(fx.tokens.super, corpo).expect(403);

          expect(res.body).toEqual(doGuard.body);
          expect(res.body).toEqual({
            statusCode: 403,
            error: 'Forbidden',
            message: 'O módulo Reservas não está ativo para o seu condomínio.',
            codigo: 'MODULO_INATIVO',
            modulo: 'reservas',
          });
        } finally {
          await definirModuloReservas(knex, fx.condominioB.uuid, true);
        }

        expect(await reservasNoDia(areiaB, '2031-03-29')).toEqual([]);
        expect(await notificacoesDoMorador()).toEqual(notificacoesAntes);
        expect(await auditoriaDoSuper()).toEqual(auditoriaAntes);
        expect(push.sendToUser).not.toHaveBeenCalled();
      },
    );

    it('Super mistura condomínios: espaço do B em nome de um morador do A: 403 sem gravar', async () => {
      const res = await reservarEmNome(fx.tokens.super, {
        uuid_morador: fx.a.morador.uuid,
        uuid_espaco: areiaB,
        data: '2031-03-28',
        hora_inicio: '08:00',
      }).expect(403);

      expect(res.body.message).toBe(MENSAGEM_403_MORADOR);
      expect(await reservasNoDia(areiaB, '2031-03-28')).toEqual([]);
    });
  });

  /**
   * Ciência da taxa (card #308, change `ciencia-da-taxa-na-reserva`, tarefa
   * 2.4, design D5, spec `reservas-de-espacos`, "Reservas sem ciência"): a
   * reserva pela administração não exige nem aceita a ciência, e grava a
   * ciência nula, mesmo no espaço com taxa.
   */
  describe('ciência da taxa', () => {
    let salaoComTaxaB: string;

    beforeAll(async () => {
      salaoComTaxaB = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: 'Adm salão com taxa',
        taxa_valor: 273,
        prazo_cancelamento_sem_taxa_dias: 21,
      });
    });

    it('Reserva pela administração: o admin reserva o salão com taxa em nome do morador, sem ciência: 201, com a ciência nula e nada gravado no histórico', async () => {
      const res = await reservarEmNome(fx.tokens.adminB, {
        uuid_morador: moradorU1.uuid,
        uuid_espaco: salaoComTaxaB,
        data: '2031-03-11',
        hora_inicio: '08:00',
      }).expect(201);

      expect(res.body).toMatchObject({ ciencia_em: null });
      expect(
        await knex('reservas')
          .where({ uuid: res.body.uuid })
          .first('ciencia_em', 'uuid_historico_espaco'),
      ).toEqual({ ciencia_em: null, uuid_historico_espaco: null });
      expect(
        await knex('espaco_historico_informacoes').where({
          uuid_espaco: salaoComTaxaB,
        }),
      ).toEqual([]);
    });

    it.each([true, false])(
      'administração enviando ciente_taxa %s: 400 (o campo não existe nesta rota), sem gravar',
      async (valor) => {
        const res = await reservarEmNome(fx.tokens.adminB, {
          uuid_morador: moradorU1.uuid,
          uuid_espaco: salaoComTaxaB,
          data: '2031-03-12',
          hora_inicio: '08:00',
          ciente_taxa: valor,
        }).expect(400);

        expect(res.body.message).toEqual([
          'property ciente_taxa should not exist',
        ]);
        expect(await reservasNoDia(salaoComTaxaB, '2031-03-12')).toEqual([]);
      },
    );
  });
});
