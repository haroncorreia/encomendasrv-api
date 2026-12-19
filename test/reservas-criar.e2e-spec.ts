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
  inserirUnidadeFixture,
  inserirUsuarioFixture,
  removerFixtureDoisCondominios,
  tokenDoUsuarioFixture,
  UnidadeFixture,
  UsuarioFixture,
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

const BASE_URL = '/reservas';

const MENSAGEM_403_PERFIL =
  'Recurso não permitido para o seu perfil de usuário.';

/** Campos da reserva na resposta ao morador. */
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
  // Change `reserva-pela-administracao` (design D6): sempre false aqui.
  'feita_pela_administracao',
];

/** 10:00 de 10/03/2031 em Rio Branco (UTC-5). */
const AGORA_PADRAO = new Date('2031-03-10T15:00:00Z');

/**
 * `POST /reservas` (change `reservas-de-espacos`, tarefa 3.3, spec
 * `reservas-de-espacos`), com o relógio fixo em 10/03/2031 10:00 no fuso do
 * condomínio (`America/Rio_Branco`, o padrão). "Amanhã" é 11/03/2031.
 */
describe('Reservas: criar (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let jwtService: JwtService;
  let configService: ConfigService;
  let fx: FixtureDoisCondominios;
  const registro = novoRegistroReservas();
  const fotos: FotoModuloReservas[] = [];
  let agora = AGORA_PADRAO;

  /** Morador da unidade 1 (`fx.b.moradorAtivo`, sem vínculo: proprietário). */
  let moradorU1: string;
  /** Outro morador da unidade 1. */
  let moradorU1b: string;
  /** Morador da unidade 2. */
  let moradorU2: string;
  /** Morador locatário, da unidade 3. */
  let locatario: string;
  let usuarioLocatario: UsuarioFixture;
  /** Morador sem unidade. */
  let semUnidade: string;
  let unidade3: UnidadeFixture;

  let quadraB: string;
  let areiaB: string;
  let salaoB: string;
  let churrasqueiraB: string;
  let mesmoDiaB: string;
  let inativoB: string;
  let academiaB: string;
  let quadraA: string;

  const http = () => request(app.getHttpServer());
  const reservar = (token: string, corpo: object) =>
    http().post(BASE_URL).set('Authorization', `Bearer ${token}`).send(corpo);

  const reservasDoEspaco = (uuidEspaco: string) =>
    knex('reservas').where({ uuid_espaco: uuidEspaco });

  const novoMorador = async (rotulo: string) =>
    inserirUsuarioFixture(knex, fx, {
      perfil: 'morador',
      condominio: fx.condominioB,
      aprovado: true,
      rotulo,
    });

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(Relogio)
      .useValue({ agora: () => agora })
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
    jwtService = app.get(JwtService);
    configService = app.get(ConfigService);
    fx = await criarFixtureDoisCondominios(knex, jwtService, configService);

    fotos.push(await fotografarModuloReservas(knex, fx.condominioA.uuid));
    await definirModuloReservas(knex, fx.condominioA.uuid, true);
    await definirModuloReservas(knex, fx.condominioB.uuid, true);

    const token = (usuario: UsuarioFixture) =>
      tokenDoUsuarioFixture(jwtService, configService, usuario);

    moradorU1 = token(fx.b.moradorAtivo);
    moradorU1b = token(await novoMorador('reservaU1b'));

    const u2 = await novoMorador('reservaU2');
    await knex('usuarios')
      .where({ uuid: u2.uuid })
      .update({ uuid_unidade: fx.condominioB.outraUnidade.uuid });
    moradorU2 = token(u2);

    unidade3 = await inserirUnidadeFixture(knex, fx, {
      condominio: fx.condominioB,
      codigo: 'RSV3',
    });
    usuarioLocatario = await novoMorador('reservaLocatario');
    await knex('usuarios')
      .where({ uuid: usuarioLocatario.uuid })
      .update({ uuid_unidade: unidade3.uuid, vinculo: 'locatario' });
    locatario = token(usuarioLocatario);

    const sem = await novoMorador('reservaSemUnidade');
    await knex('usuarios')
      .where({ uuid: sem.uuid })
      .update({ uuid_unidade: null });
    semUnidade = token(sem);

    const doB = { uuidCondominio: fx.condominioB.uuid };
    const diaInteiro = {
      modo: 'dia_inteiro',
      hora_abertura: null,
      hora_fechamento: null,
      duracao_bloco_minutos: null,
      antecedencia_min_dias: 2,
      antecedencia_max_dias: 150,
      limite_tipo: 'reservas_ativas',
      limite_valor: 1,
      quem_pode_reservar: 'proprietario_e_locatario',
    };

    quadraB = await inserirEspacoE2E(knex, registro, {
      ...doB,
      nome: 'Criar quadra de tênis',
    });
    areiaB = await inserirEspacoE2E(knex, registro, {
      ...doB,
      nome: 'Criar quadra de areia',
    });
    salaoB = await inserirEspacoE2E(knex, registro, {
      ...doB,
      nome: 'Criar salão',
      ...diaInteiro,
    });
    churrasqueiraB = await inserirEspacoE2E(knex, registro, {
      ...doB,
      nome: 'Criar churrasqueira',
      requer_aprovacao: true,
      quem_pode_reservar: 'proprietario_e_locatario',
    });
    mesmoDiaB = await inserirEspacoE2E(knex, registro, {
      ...doB,
      nome: 'Criar quadra do mesmo dia',
      antecedencia_min_dias: 0,
    });
    inativoB = await inserirEspacoE2E(knex, registro, {
      ...doB,
      nome: 'Criar espaço inativo',
      ativo: false,
    });
    academiaB = await inserirEspacoE2E(knex, registro, {
      ...doB,
      nome: 'Criar academia',
      modo: 'livre',
      hora_abertura: null,
      hora_fechamento: null,
      duracao_bloco_minutos: null,
      antecedencia_min_dias: null,
      antecedencia_max_dias: null,
      limite_tipo: null,
      limite_valor: null,
      quem_pode_reservar: null,
    });
    quadraA = await inserirEspacoE2E(knex, registro, {
      uuidCondominio: fx.condominioA.uuid,
      nome: 'Criar quadra do A',
    });

    await inserirBloqueioE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      uuidEspaco: salaoB,
      dataInicio: '2030-12-25',
      recorrenteAnual: true,
      motivo: 'Natal',
    });
  });

  afterEach(() => {
    agora = AGORA_PADRAO;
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

  it('Morador reserva um horário livre: 201 confirmada, da unidade dele, das 08:00 às 09:00, com auditoria', async () => {
    const res = await reservar(moradorU1, {
      uuid_espaco: quadraB,
      data: '2031-03-11',
      hora_inicio: '08:00',
    }).expect(201);

    expect(Object.keys(res.body as object).sort()).toEqual(
      [...CAMPOS_RESERVA_MORADOR].sort(),
    );
    expect(res.body).toMatchObject({
      uuid_espaco: quadraB,
      uuid_unidade: fx.condominioB.unidade.uuid,
      data: '2031-03-11',
      hora_inicio: '08:00',
      hora_fim: '09:00',
      status: 'confirmada',
      motivo: null,
      espaco: { uuid: quadraB, nome: 'Criar quadra de tênis', modo: 'horario' },
      reservado_por: {
        uuid: fx.b.moradorAtivo.uuid,
        nome: fx.b.moradorAtivo.nome,
      },
      minha: true,
      pode_cancelar: true,
      encerrada: false,
      feita_pela_administracao: false,
    });

    const gravada = await knex('reservas')
      .where({ uuid: res.body.uuid })
      .first();
    expect(gravada).toMatchObject({
      uuid_condominio: fx.condominioB.uuid,
      uuid_unidade: fx.condominioB.unidade.uuid,
      uuid_usuario: fx.b.moradorAtivo.uuid,
      hora_inicio: '08:00:00',
      hora_fim: '09:00:00',
      status: 'confirmada',
      registrada_por: null,
      decidida_por: null,
      created_by: fx.b.moradorAtivo.email,
    });
    expect(
      await knex('auditoria')
        .where('description', 'like', `%${res.body.uuid}%`)
        .select('method', 'user_mail'),
    ).toEqual([{ method: 'POST', user_mail: fx.b.moradorAtivo.email }]);
  });

  it.each<[string, () => string]>([
    ['Admin tenta reservar', () => fx.tokens.adminB],
    ['portaria', () => fx.tokens.portariaB],
    ['super', () => fx.tokens.super],
  ])('%s: 403 sem gravar nada', async (_rotulo, token) => {
    const res = await reservar(token(), {
      uuid_espaco: areiaB,
      data: '2031-03-20',
      hora_inicio: '06:00',
    }).expect(403);

    expect(res.body.message).toBe(MENSAGEM_403_PERFIL);
    expect(
      await reservasDoEspaco(areiaB).where({ data: '2031-03-20' }),
    ).toEqual([]);
  });

  it('Morador sem unidade: 400 sem gravar nada', async () => {
    const res = await reservar(semUnidade, {
      uuid_espaco: areiaB,
      data: '2031-03-21',
      hora_inicio: '06:00',
    }).expect(400);

    expect(res.body.message).toBe(
      'Seu cadastro não tem unidade vinculada. Procure a administração do condomínio.',
    );
    expect(
      await reservasDoEspaco(areiaB).where({ data: '2031-03-21' }),
    ).toEqual([]);
  });

  it.each<[string, () => string, string]>([
    [
      'Espaço desativado',
      () => inativoB,
      'O espaço "Criar espaço inativo" não está disponível para reservas.',
    ],
    [
      'espaço de uso livre',
      () => academiaB,
      'O espaço "Criar academia" é de uso livre e não aceita reservas.',
    ],
  ])('%s: 400', async (_rotulo, espaco, mensagem) => {
    const res = await reservar(moradorU1, {
      uuid_espaco: espaco(),
      data: '2031-03-12',
      hora_inicio: '08:00',
    }).expect(400);

    expect(res.body.message).toBe(mensagem);
    expect(res.body.codigo).toBeUndefined();
    expect(await reservasDoEspaco(espaco())).toEqual([]);
  });

  it('Hora quebrada: 400 com os inícios permitidos', async () => {
    const res = await reservar(moradorU1, {
      uuid_espaco: areiaB,
      data: '2031-03-12',
      hora_inicio: '08:30',
    }).expect(400);

    expect(res.body.message).toBe(
      'Escolha um horário de início entre 06:00 e 21:00, a cada 60 minutos.',
    );
  });

  it('Quadra além de 30 dias: 400 FORA_DA_ANTECEDENCIA', async () => {
    const res = await reservar(moradorU1, {
      uuid_espaco: areiaB,
      data: '2031-04-10',
      hora_inicio: '08:00',
    }).expect(400);

    expect(res.body).toMatchObject({
      statusCode: 400,
      error: 'Bad Request',
      codigo: 'FORA_DA_ANTECEDENCIA',
      message:
        'O espaço "Criar quadra de areia" exige de 1 a 30 dias de antecedência.',
    });
  });

  it('Salão com menos de 2 dias: 400 informando que exige de 2 a 150 dias', async () => {
    const res = await reservar(locatario, {
      uuid_espaco: salaoB,
      data: '2031-03-11',
    }).expect(400);

    expect(res.body).toMatchObject({
      codigo: 'FORA_DA_ANTECEDENCIA',
      message: 'O espaço "Criar salão" exige de 2 a 150 dias de antecedência.',
    });
  });

  it('Fim de noite em Rio Branco: às 22:30 locais (03:30 UTC do dia seguinte), amanhã ainda é o dia seguinte local', async () => {
    agora = new Date('2031-03-16T03:30:00Z'); // 22:30 de 15/03 em Rio Branco

    const res = await reservar(moradorU2, {
      uuid_espaco: areiaB,
      data: '2031-03-16',
      hora_inicio: '06:00',
    }).expect(201);

    expect(res.body.data).toBe('2031-03-16');
  });

  it('bloco que já começou: 400 FORA_DA_ANTECEDENCIA; o que ainda não começou: 201', async () => {
    const comecado = await reservar(moradorU1, {
      uuid_espaco: mesmoDiaB,
      data: '2031-03-10',
      hora_inicio: '10:00',
    }).expect(400);
    expect(comecado.body).toMatchObject({
      codigo: 'FORA_DA_ANTECEDENCIA',
      message: 'Esse horário já começou. Escolha um horário futuro.',
    });

    await reservar(moradorU1, {
      uuid_espaco: mesmoDiaB,
      data: '2031-03-10',
      hora_inicio: '11:00',
    }).expect(201);
  });

  it('Salão no Natal: 400 DATA_BLOQUEADA com o motivo', async () => {
    // Em 01/11, o Natal está dentro dos 150 dias de antecedência do salão.
    agora = new Date('2031-11-01T15:00:00Z');

    const res = await reservar(locatario, {
      uuid_espaco: salaoB,
      data: '2031-12-25',
    }).expect(400);

    expect(res.body).toMatchObject({
      codigo: 'DATA_BLOQUEADA',
      message:
        'O espaço "Criar salão" não aceita reservas em 25/12/2031. Motivo: Natal',
    });
  });

  /**
   * Bloqueio semanal e por faixa de horário (change
   * `bloqueios-recorrentes-por-horario`, card #279, tarefa 3.2, design D4,
   * spec `reservas-de-espacos`, "Datas bloqueadas"). Hoje (relógio padrão) é
   * segunda, 10/03/2031.
   */
  describe('bloqueio semanal e por faixa de horário (card #279)', () => {
    let quadraAulas: string;
    let salaoSemanal: string;

    beforeAll(async () => {
      quadraAulas = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: 'Criar quadra das aulas',
      });
      salaoSemanal = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: 'Criar salão semanal',
        modo: 'dia_inteiro',
        hora_abertura: null,
        hora_fechamento: null,
        duracao_bloco_minutos: null,
        antecedencia_min_dias: 2,
        antecedencia_max_dias: 150,
        limite_tipo: 'reservas_ativas',
        limite_valor: 1,
        quem_pode_reservar: 'proprietario_e_locatario',
      });

      await inserirBloqueioE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        uuidEspaco: quadraAulas,
        dataInicio: '2031-03-10',
        dataFim: '9999-12-31',
        diasSemana: [1, 3, 5],
        horaInicio: '08:00',
        horaFim: '10:00',
        motivo: 'Aulas das crianças',
      });
      await inserirBloqueioE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        uuidEspaco: salaoSemanal,
        dataInicio: '2031-03-11',
        dataFim: '9999-12-31',
        diasSemana: [2, 4],
        motivo: 'Manutenção semanal',
      });
    });

    it.each(['08:00', '09:00'])(
      'Quadra no horário da aula: a segunda às %s dá 400 DATA_BLOQUEADA com a faixa e o motivo, sem gravar',
      async (hora) => {
        const res = await reservar(moradorU1, {
          uuid_espaco: quadraAulas,
          data: '2031-03-17',
          hora_inicio: hora,
        }).expect(400);

        expect(res.body).toEqual({
          statusCode: 400,
          error: 'Bad Request',
          codigo: 'DATA_BLOQUEADA',
          message:
            'O espaço "Criar quadra das aulas" não aceita reservas das 08:00 às 10:00 em 17/03/2031. Motivo: Aulas das crianças',
        });
        expect(
          await reservasDoEspaco(quadraAulas).where({ data: '2031-03-17' }),
        ).toEqual([]);
      },
    );

    it('o bloco vizinho da faixa (10:00) é aceito: 201', async () => {
      const res = await reservar(moradorU1, {
        uuid_espaco: quadraAulas,
        data: '2031-03-17',
        hora_inicio: '10:00',
      }).expect(201);

      expect(res.body).toMatchObject({
        data: '2031-03-17',
        hora_inicio: '10:00',
        hora_fim: '11:00',
        status: 'confirmada',
      });
    });

    it('a mesma hora num dia sem aula (terça) é aceita: 201', async () => {
      await reservar(moradorU2, {
        uuid_espaco: quadraAulas,
        data: '2031-03-18',
        hora_inicio: '08:00',
      }).expect(201);
    });

    it('Salão numa terça (semanal de dia inteiro): 400 DATA_BLOQUEADA com o motivo; numa quarta, 201', async () => {
      const res = await reservar(moradorU1, {
        uuid_espaco: salaoSemanal,
        data: '2031-03-18',
      }).expect(400);

      expect(res.body).toMatchObject({
        codigo: 'DATA_BLOQUEADA',
        message:
          'O espaço "Criar salão semanal" não aceita reservas em 18/03/2031. Motivo: Manutenção semanal',
      });
      expect(
        await reservasDoEspaco(salaoSemanal).where({ data: '2031-03-18' }),
      ).toEqual([]);

      await reservar(moradorU1, {
        uuid_espaco: salaoSemanal,
        data: '2031-03-19',
      }).expect(201);
    });
  });

  it('Horário já ocupado por outra unidade: 409 HORARIO_OCUPADO', async () => {
    await reservar(moradorU2, {
      uuid_espaco: quadraB,
      data: '2031-03-12',
      hora_inicio: '09:00',
    }).expect(201);

    const res = await reservar(moradorU1, {
      uuid_espaco: quadraB,
      data: '2031-03-12',
      hora_inicio: '09:00',
    }).expect(409);

    expect(res.body).toMatchObject({
      statusCode: 409,
      error: 'Conflict',
      codigo: 'HORARIO_OCUPADO',
      message: 'O horário das 09:00 às 10:00 de 12/03/2031 já está reservado.',
    });
    expect(
      await reservasDoEspaco(quadraB).where({ data: '2031-03-12' }),
    ).toHaveLength(1);
  });

  it('Segunda hora na mesma quadra no mesmo dia, por outro morador da unidade: 409 LIMITE_RESERVAS_UNIDADE', async () => {
    // A unidade 1 já tem 08:00 de 11/03 na quadra de tênis (primeiro teste).
    const res = await reservar(moradorU1b, {
      uuid_espaco: quadraB,
      data: '2031-03-11',
      hora_inicio: '10:00',
    }).expect(409);

    expect(res.body).toMatchObject({
      codigo: 'LIMITE_RESERVAS_UNIDADE',
      message:
        'A unidade já atingiu o limite de 1 hora por dia em "Criar quadra de tênis".',
    });
  });

  it('Quadras diferentes no mesmo dia: a quadra de areia é aceita', async () => {
    await reservar(moradorU1, {
      uuid_espaco: areiaB,
      data: '2031-03-11',
      hora_inicio: '10:00',
    }).expect(201);
  });

  it('Locatário tenta reservar a quadra: 403 VINCULO_NAO_PERMITIDO', async () => {
    const res = await reservar(locatario, {
      uuid_espaco: quadraB,
      data: '2031-03-13',
      hora_inicio: '08:00',
    }).expect(403);

    expect(res.body).toMatchObject({
      statusCode: 403,
      error: 'Forbidden',
      codigo: 'VINCULO_NAO_PERMITIDO',
      message:
        'O espaço "Criar quadra de tênis" só pode ser reservado por proprietários.',
    });
  });

  it('Locatário reserva o salão; a segunda reserva ativa da unidade dá 409 LIMITE_RESERVAS_UNIDADE', async () => {
    const res = await reservar(locatario, {
      uuid_espaco: salaoB,
      data: '2031-04-05',
      hora_inicio: '08:00',
    }).expect(201);

    expect(res.body).toMatchObject({
      status: 'confirmada',
      hora_inicio: null,
      hora_fim: null,
      uuid_unidade: unidade3.uuid,
      espaco: { modo: 'dia_inteiro' },
    });

    const segunda = await reservar(locatario, {
      uuid_espaco: salaoB,
      data: '2031-05-10',
    }).expect(409);
    expect(segunda.body).toMatchObject({
      codigo: 'LIMITE_RESERVAS_UNIDADE',
      message:
        'A unidade já atingiu o limite de 1 reserva ativa em "Criar salão".',
    });
  });

  it('dia inteiro já reservado por outra unidade: 409 HORARIO_OCUPADO', async () => {
    const res = await reservar(moradorU2, {
      uuid_espaco: salaoB,
      data: '2031-04-05',
    }).expect(409);

    expect(res.body).toMatchObject({
      codigo: 'HORARIO_OCUPADO',
      message: 'O espaço "Criar salão" já está reservado em 05/04/2031.',
    });
  });

  it('espaço com aprovação: a reserva nasce pendente e já ocupa o bloco', async () => {
    const res = await reservar(locatario, {
      uuid_espaco: churrasqueiraB,
      data: '2031-03-14',
      hora_inicio: '12:00',
    }).expect(201);
    expect(res.body.status).toBe('pendente');

    const outra = await reservar(moradorU2, {
      uuid_espaco: churrasqueiraB,
      data: '2031-03-14',
      hora_inicio: '12:00',
    }).expect(409);
    expect(outra.body.codigo).toBe('HORARIO_OCUPADO');
  });

  it('espaço de outro condomínio: 403 sem gravar', async () => {
    const res = await reservar(moradorU1, {
      uuid_espaco: quadraA,
      data: '2031-03-12',
      hora_inicio: '08:00',
    }).expect(403);

    expect(res.body.message).toBe(
      'Seu perfil não possui permissão para usar espaços de outro condomínio.',
    );
    expect(await reservasDoEspaco(quadraA)).toEqual([]);
  });

  it('espaço inexistente: 404', async () => {
    await reservar(moradorU1, {
      uuid_espaco: '00000000-0000-4000-8000-000000000000',
      data: '2031-03-12',
      hora_inicio: '08:00',
    }).expect(404);
  });

  it.each<[string, object, string]>([
    [
      'sem espaço',
      { uuid_espaco: undefined },
      'Informe o espaço (uuid_espaco) da reserva.',
    ],
    [
      'data inexistente',
      { data: '2031-02-30' },
      'A data deve ser uma data válida (AAAA-MM-DD).',
    ],
    [
      'hora fora do formato',
      { hora_inicio: '8h' },
      'A hora de início deve estar no formato HH:MM.',
    ],
  ])('%s: 400', async (_rotulo, mudanca, mensagem) => {
    const res = await reservar(moradorU1, {
      uuid_espaco: areiaB,
      data: '2031-03-12',
      hora_inicio: '08:00',
      ...mudanca,
    }).expect(400);

    expect([res.body.message].flat()).toEqual([mensagem]);
  });

  it('campo desconhecido: 400 (forbidNonWhitelisted)', async () => {
    await reservar(moradorU1, {
      uuid_espaco: areiaB,
      data: '2031-03-12',
      hora_inicio: '08:00',
      uuid_unidade: fx.condominioB.outraUnidade.uuid,
    }).expect(400);
  });

  it('Módulo desligado: 403 MODULO_INATIVO', async () => {
    await definirModuloReservas(knex, fx.condominioB.uuid, false);
    try {
      const res = await reservar(moradorU1, {
        uuid_espaco: areiaB,
        data: '2031-03-12',
        hora_inicio: '08:00',
      }).expect(403);
      expect(res.body).toMatchObject({
        codigo: 'MODULO_INATIVO',
        modulo: 'reservas',
      });
    } finally {
      await definirModuloReservas(knex, fx.condominioB.uuid, true);
    }
  });

  /**
   * Ciência da taxa na reserva do morador (card #308, change
   * `ciencia-da-taxa-na-reserva`, tarefa 2.4, design D5 e D6, spec
   * `reservas-de-espacos`, "Ciência da taxa na reserva" e "Reservas sem
   * ciência"): no espaço com taxa maior que zero, `ciente_taxa: true` grava o
   * instante da ciência e o registro do histórico vigente; `false` dá 400; o
   * corpo do app 1.5.0, sem o campo, continua 201 com a ciência nula. A
   * resposta do `POST /reservas` não muda. Cada teste usa uma data, por causa
   * do limite de uma hora por dia da unidade.
   */
  describe('Ciência da taxa', () => {
    const TABELA_HISTORICO = 'espaco_historico_informacoes';
    const MENSAGEM_400_CIENCIA =
      'Para reservar este espaço, é preciso declarar ciência da taxa de uso.';
    const AUTORIA_CONFERENCIA = 'sistema (conferência na reserva)';
    const SEM_CIENCIA = { ciencia_em: null, uuid_historico_espaco: null };

    let salaoComTaxa: string;

    /** Espaço de blocos de uma hora, com taxa, prazo e termos. */
    const comTaxa = (nome: string, extra: object = {}) => ({
      nome,
      modo: 'horario',
      hora_abertura: '06:00',
      hora_fechamento: '22:00',
      duracao_bloco_minutos: 60,
      antecedencia_min_dias: 1,
      antecedencia_max_dias: 30,
      limite_tipo: 'horas_por_dia',
      limite_valor: 1,
      quem_pode_reservar: 'proprietario_e_locatario',
      taxa_valor: 273,
      prazo_cancelamento_sem_taxa_dias: 21,
      termos_uso: '<p>Termos do <b>salão</b></p>',
      ...extra,
    });

    /** Criado pela API: nasce com o registro do histórico. */
    const criarEspaco = async (corpo: object) => {
      const res = await http()
        .post('/reservas/espacos')
        .set('Authorization', `Bearer ${fx.tokens.adminB}`)
        .send(corpo)
        .expect(201);
      const uuid = (res.body as { uuid: string }).uuid;
      registro.espacos.push(uuid);
      return uuid;
    };

    const historicoDe = (uuidEspaco: string) =>
      knex(TABELA_HISTORICO)
        .where({ uuid_espaco: uuidEspaco })
        .orderBy('id', 'asc')
        .select<
          Array<{
            uuid: string;
            uuid_condominio: string;
            taxa_valor: string | null;
            prazo_cancelamento_sem_taxa_dias: number | null;
            termos_uso: string | null;
            created_by: string;
          }>
        >('uuid', 'uuid_condominio', 'taxa_valor', 'prazo_cancelamento_sem_taxa_dias', 'termos_uso', 'created_by');

    const gravada = (uuid: string) =>
      knex('reservas').where({ uuid }).first<{
        ciencia_em: Date | null;
        uuid_historico_espaco: string | null;
        created_at: Date;
      }>('ciencia_em', 'uuid_historico_espaco', 'created_at');

    beforeAll(async () => {
      salaoComTaxa = await criarEspaco(comTaxa('Ciência salão com taxa'));
    });

    it('Morador declara ciência: no salão com taxa de R$ 273,00, ciente_taxa: true dá 201; a reserva guarda o instante da ciência e o último registro do histórico do salão, e a resposta não muda', async () => {
      const [ultimo] = await historicoDe(salaoComTaxa);

      const res = await reservar(moradorU1, {
        uuid_espaco: salaoComTaxa,
        data: '2031-03-11',
        hora_inicio: '08:00',
        ciente_taxa: true,
      }).expect(201);

      expect(Object.keys(res.body as object).sort()).toEqual(
        [...CAMPOS_RESERVA_MORADOR].sort(),
      );
      const reserva = await gravada(res.body.uuid as string);
      expect(reserva.uuid_historico_espaco).toBe(ultimo.uuid);
      expect(reserva.ciencia_em).toBeInstanceOf(Date);
      // O instante do mesmo INSERT da reserva.
      expect(reserva.ciencia_em!.getTime()).toBe(reserva.created_at.getTime());
      // O registro vigente já era igual ao salão: nenhum registro novo.
      expect(await historicoDe(salaoComTaxa)).toHaveLength(1);
    });

    it('Ciência recusada: ciente_taxa: false dá 400 com a mensagem, sem gravar nada', async () => {
      const res = await reservar(moradorU1, {
        uuid_espaco: salaoComTaxa,
        data: '2031-03-12',
        hora_inicio: '08:00',
        ciente_taxa: false,
      }).expect(400);

      expect(res.body).toMatchObject({
        statusCode: 400,
        message: MENSAGEM_400_CIENCIA,
      });
      expect(
        await reservasDoEspaco(salaoComTaxa).where({ data: '2031-03-12' }),
      ).toEqual([]);
      expect(await historicoDe(salaoComTaxa)).toHaveLength(1);
    });

    it('App antigo sem o campo: o corpo do app 1.5.0 dá 201, com a ciência nula', async () => {
      const res = await reservar(moradorU1, {
        uuid_espaco: salaoComTaxa,
        data: '2031-03-13',
        hora_inicio: '08:00',
      }).expect(201);

      expect(Object.keys(res.body as object).sort()).toEqual(
        [...CAMPOS_RESERVA_MORADOR].sort(),
      );
      expect(await gravada(res.body.uuid as string)).toMatchObject(SEM_CIENCIA);
    });

    it.each<[string, object, boolean]>([
      [
        'sem taxa, com ciente_taxa: true',
        { taxa_valor: null, prazo_cancelamento_sem_taxa_dias: null },
        true,
      ],
      [
        'com taxa zero, com ciente_taxa: true',
        { taxa_valor: 0, prazo_cancelamento_sem_taxa_dias: null },
        true,
      ],
      [
        'sem taxa, com ciente_taxa: false',
        { taxa_valor: null, prazo_cancelamento_sem_taxa_dias: null },
        false,
      ],
    ])(
      'Espaço %s: o campo é ignorado, 201 com a ciência nula e nada no histórico além do registro da criação',
      async (rotulo, taxa, ciente) => {
        const espaco = await criarEspaco(
          comTaxa(`Ciência ignorada ${rotulo}`, {
            ...taxa,
            termos_uso: null,
          }),
        );

        const res = await reservar(moradorU1, {
          uuid_espaco: espaco,
          data: '2031-03-16',
          hora_inicio: '08:00',
          ciente_taxa: ciente,
        }).expect(201);

        expect(await gravada(res.body.uuid as string)).toMatchObject(
          SEM_CIENCIA,
        );
        expect(await historicoDe(espaco)).toHaveLength(1);
      },
    );

    it('Taxa alterada depois da reserva: a reserva continua apontando para o registro do histórico com a taxa que o morador viu', async () => {
      const espaco = await criarEspaco(comTaxa('Ciência taxa alterada'));
      const res = await reservar(moradorU1, {
        uuid_espaco: espaco,
        data: '2031-03-14',
        hora_inicio: '08:00',
        ciente_taxa: true,
      }).expect(201);
      const vista = (await gravada(res.body.uuid as string))
        .uuid_historico_espaco;

      await http()
        .patch(`/reservas/espacos/${espaco}`)
        .set('Authorization', `Bearer ${fx.tokens.adminB}`)
        .send({ taxa_valor: 300 })
        .expect(200);

      expect(
        (await gravada(res.body.uuid as string)).uuid_historico_espaco,
      ).toBe(vista);
      const registros = await historicoDe(espaco);
      expect(registros.map((r) => r.taxa_valor)).toEqual(['273.00', '300.00']);
      expect(registros.find((r) => r.uuid === vista)).toMatchObject({
        taxa_valor: '273.00',
        prazo_cancelamento_sem_taxa_dias: 21,
        termos_uso: '<p>Termos do <b>salão</b></p>',
      });
    });

    it('Espaço sem registro no histórico (gravado pela API 1.5.0 na janela do deploy): a reserva com ciência grava um registro de conferência com os valores do espaço e o referencia', async () => {
      const espaco = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: 'Ciência espaço sem histórico',
        quem_pode_reservar: 'proprietario_e_locatario',
        taxa_valor: 150,
        prazo_cancelamento_sem_taxa_dias: 7,
        termos_uso: '<p>Termos antigos</p>',
      });
      expect(await historicoDe(espaco)).toEqual([]);

      const res = await reservar(moradorU1, {
        uuid_espaco: espaco,
        data: '2031-03-15',
        hora_inicio: '08:00',
        ciente_taxa: true,
      }).expect(201);

      const registros = await historicoDe(espaco);
      expect(registros).toEqual([
        {
          uuid: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
          uuid_condominio: fx.condominioB.uuid,
          taxa_valor: '150.00',
          prazo_cancelamento_sem_taxa_dias: 7,
          termos_uso: '<p>Termos antigos</p>',
          created_by: AUTORIA_CONFERENCIA,
        },
      ]);
      expect(
        (await gravada(res.body.uuid as string)).uuid_historico_espaco,
      ).toBe(registros[0].uuid);
    });

    it('Espaço alterado direto no banco depois do último registro (como pela API 1.5.0): a reserva com ciência grava um registro de conferência com os valores atuais e o referencia', async () => {
      const espaco = await criarEspaco(comTaxa('Ciência alterado no banco'));
      await knex('espacos').where({ uuid: espaco }).update({ taxa_valor: 320 });

      const res = await reservar(moradorU1, {
        uuid_espaco: espaco,
        data: '2031-03-17',
        hora_inicio: '08:00',
        ciente_taxa: true,
      }).expect(201);

      const registros = await historicoDe(espaco);
      expect(registros.map((r) => [r.taxa_valor, r.created_by])).toEqual([
        ['273.00', fx.b.admin.email],
        ['320.00', AUTORIA_CONFERENCIA],
      ]);
      expect(
        (await gravada(res.body.uuid as string)).uuid_historico_espaco,
      ).toBe(registros[1].uuid);
    });

    it('recusa de regra depois da ciência (horário ocupado): 409 sem gravar a reserva nem o registro de conferência', async () => {
      const espaco = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: 'Ciência espaço ocupado',
        quem_pode_reservar: 'proprietario_e_locatario',
        taxa_valor: 150,
      });
      await inserirReservaE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        uuidEspaco: espaco,
        uuidUnidade: fx.condominioB.outraUnidade.uuid,
        uuidUsuario: fx.b.moradorAtivo.uuid,
        data: '2031-03-18',
        horaInicio: '08:00',
        horaFim: '09:00',
      });

      const res = await reservar(moradorU1, {
        uuid_espaco: espaco,
        data: '2031-03-18',
        hora_inicio: '08:00',
        ciente_taxa: true,
      }).expect(409);

      expect(res.body).toMatchObject({ codigo: 'HORARIO_OCUPADO' });
      expect(await reservasDoEspaco(espaco)).toHaveLength(1);
      expect(await historicoDe(espaco)).toEqual([]);
    });
  });
});
