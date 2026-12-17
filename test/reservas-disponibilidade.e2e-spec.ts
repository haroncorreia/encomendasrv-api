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
  inserirReservaE2E,
  novoRegistroReservas,
  removerReservasE2E,
  restaurarModuloReservas,
} from './utils/e2e-reservas';

/** 10:00 de 10/03/2031 em Rio Branco (UTC-5). */
const AGORA_PADRAO = new Date('2031-03-10T15:00:00Z');

const CAMPOS_DISPONIBILIDADE = [
  'hoje',
  'data',
  'uuid_espaco',
  'modo',
  'reservavel',
  'codigo',
  'motivo',
  'blocos',
];

const CAMPOS_BLOCO = [
  'hora_inicio',
  'hora_fim',
  'situacao',
  'da_minha_unidade',
  // Change `exibir-quem-reservou-por-espaco` (card #280).
  'reservado_por',
  // Change `bloqueios-recorrentes-por-horario` (card #279, design D5).
  'bloqueado',
  'motivo_bloqueio',
];

/** Bloco fora de faixa bloqueada (card #279, design D5). */
const SEM_BLOQUEIO = { bloqueado: false, motivo_bloqueio: null };

const MENSAGEM_403_OUTRO_CONDOMINIO =
  'Seu perfil não possui permissão para acessar espaços de outro condomínio.';

interface UnidadeDoBloco {
  unidade: string;
  quadra: string | null;
  lote: string | null;
}

interface ReservadoPor {
  nome: string | null;
  unidade: UnidadeDoBloco;
  aguardando_aprovacao: boolean;
}

interface Bloco {
  hora_inicio: string | null;
  hora_fim: string | null;
  situacao: 'livre' | 'ocupado' | 'passado';
  da_minha_unidade: boolean;
  reservado_por: ReservadoPor | null;
  bloqueado: boolean;
  motivo_bloqueio: string | null;
}

/**
 * `GET /reservas/espacos/:id/disponibilidade?data=` (change
 * `reservas-de-espacos`, tarefa 3.5, spec `reservas-de-espacos`,
 * "Disponibilidade de um espaço por dia"), com o relógio fixo.
 */
describe('Reservas: disponibilidade (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let fx: FixtureDoisCondominios;
  const registro = novoRegistroReservas();
  const fotos: FotoModuloReservas[] = [];
  /** A reserva pela administração avisa o morador; o push é simulado. */
  const push = { sendToUser: jest.fn(), sendToUsers: jest.fn() };
  let agora = AGORA_PADRAO;

  let moradorU1: string;
  let moradorU2: UsuarioFixture;
  let locatario: string;
  let quadraB: string;
  let salaoB: string;
  let academiaB: string;
  let quadraA: string;

  const consultar = (token: string, uuidEspaco: string, query: string) =>
    request(app.getHttpServer())
      .get(`/reservas/espacos/${uuidEspaco}/disponibilidade${query}`)
      .set('Authorization', `Bearer ${token}`);

  const blocoDas = (blocos: Bloco[], hora: string) =>
    blocos.find((b) => b.hora_inicio === hora);

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(Relogio)
      .useValue({ agora: () => agora })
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

    fotos.push(await fotografarModuloReservas(knex, fx.condominioA.uuid));
    await definirModuloReservas(knex, fx.condominioA.uuid, true);
    await definirModuloReservas(knex, fx.condominioB.uuid, true);

    moradorU1 = tokenDoUsuarioFixture(
      jwtService,
      configService,
      fx.b.moradorAtivo,
    );

    moradorU2 = await inserirUsuarioFixture(knex, fx, {
      perfil: 'morador',
      condominio: fx.condominioB,
      aprovado: true,
      rotulo: 'dispU2',
    });
    await knex('usuarios')
      .where({ uuid: moradorU2.uuid })
      .update({ uuid_unidade: fx.condominioB.outraUnidade.uuid });

    const usuarioLocatario = await inserirUsuarioFixture(knex, fx, {
      perfil: 'morador',
      condominio: fx.condominioB,
      aprovado: true,
      rotulo: 'dispLocatario',
    });
    await knex('usuarios')
      .where({ uuid: usuarioLocatario.uuid })
      .update({ vinculo: 'locatario' });
    locatario = tokenDoUsuarioFixture(
      jwtService,
      configService,
      usuarioLocatario,
    );

    quadraB = await inserirEspacoE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      nome: 'Disp quadra',
    });
    salaoB = await inserirEspacoE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      nome: 'Disp salão',
      modo: 'dia_inteiro',
      hora_abertura: null,
      hora_fechamento: null,
      duracao_bloco_minutos: null,
      antecedencia_min_dias: 2,
      antecedencia_max_dias: 150,
      limite_tipo: 'reservas_ativas',
      quem_pode_reservar: 'proprietario_e_locatario',
    });
    academiaB = await inserirEspacoE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      nome: 'Disp academia',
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
      nome: 'Disp quadra do A',
    });

    // 08:00 de amanhã pela unidade 2; 09:00 pela unidade 1 (a de quem chama).
    await inserirReservaE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      uuidEspaco: quadraB,
      uuidUnidade: fx.condominioB.outraUnidade.uuid,
      uuidUsuario: moradorU2.uuid,
      data: '2031-03-11',
      horaInicio: '08:00:00',
      horaFim: '09:00:00',
    });
    await inserirReservaE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      uuidEspaco: quadraB,
      uuidUnidade: fx.condominioB.unidade.uuid,
      uuidUsuario: fx.b.moradorAtivo.uuid,
      data: '2031-03-11',
      horaInicio: '09:00:00',
      horaFim: '10:00:00',
    });
    // Cancelada não ocupa.
    await inserirReservaE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      uuidEspaco: quadraB,
      uuidUnidade: fx.condominioB.outraUnidade.uuid,
      uuidUsuario: moradorU2.uuid,
      data: '2031-03-11',
      horaInicio: '10:00:00',
      horaFim: '11:00:00',
      status: 'cancelada',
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

  it('Morador consulta a quadra: o bloco de outra unidade aparece ocupado, sem unidade nem nome', async () => {
    const res = await consultar(moradorU1, quadraB, '?data=2031-03-11').expect(
      200,
    );

    expect(Object.keys(res.body as object).sort()).toEqual(
      [...CAMPOS_DISPONIBILIDADE].sort(),
    );
    expect(res.body).toMatchObject({
      hoje: '2031-03-10',
      data: '2031-03-11',
      uuid_espaco: quadraB,
      modo: 'horario',
      reservavel: true,
      codigo: null,
      motivo: null,
    });

    const blocos = res.body.blocos as Bloco[];
    expect(blocos).toHaveLength(16);
    for (const bloco of blocos) {
      expect(Object.keys(bloco).sort()).toEqual([...CAMPOS_BLOCO].sort());
    }
    expect(blocoDas(blocos, '06:00')).toEqual({
      hora_inicio: '06:00',
      hora_fim: '07:00',
      situacao: 'livre',
      da_minha_unidade: false,
      reservado_por: null,
      ...SEM_BLOQUEIO,
    });
    expect(blocoDas(blocos, '08:00')).toEqual({
      hora_inicio: '08:00',
      hora_fim: '09:00',
      situacao: 'ocupado',
      da_minha_unidade: false,
      reservado_por: null,
      ...SEM_BLOQUEIO,
    });
    expect(blocoDas(blocos, '09:00')).toMatchObject({
      situacao: 'ocupado',
      da_minha_unidade: true,
    });
    // A reserva cancelada não ocupa o bloco.
    expect(blocoDas(blocos, '10:00')?.situacao).toBe('livre');
    // Com `exibir_quem_reservou` desligado, nenhum bloco diz quem reservou,
    // nem o da própria unidade (opção desligada, spec "Opção desligada").
    expect(blocos.map((b) => b.reservado_por)).toEqual(blocos.map(() => null));

    const texto = JSON.stringify(res.body);
    expect(texto).not.toContain(fx.condominioB.outraUnidade.uuid);
    expect(texto).not.toContain(fx.condominioB.outraUnidade.codigo);
    expect(texto).not.toContain(moradorU2.nome);
    expect(texto).not.toContain(moradorU2.uuid);
  });

  it('hoje, com antecedência mínima de 1 dia: não reservável, e os blocos já começados ficam como passados', async () => {
    const res = await consultar(moradorU1, quadraB, '?data=2031-03-10').expect(
      200,
    );

    expect(res.body).toMatchObject({
      hoje: '2031-03-10',
      reservavel: false,
      codigo: 'FORA_DA_ANTECEDENCIA',
      motivo: 'O espaço "Disp quadra" exige de 1 a 30 dias de antecedência.',
    });
    const blocos = res.body.blocos as Bloco[];
    expect(blocoDas(blocos, '09:00')?.situacao).toBe('passado');
    expect(blocoDas(blocos, '10:00')?.situacao).toBe('passado');
    expect(blocoDas(blocos, '11:00')?.situacao).toBe('livre');
  });

  it('Dia bloqueado: o salão em 25/12 não é reservável e traz o motivo do bloqueio', async () => {
    agora = new Date('2031-11-01T15:00:00Z');

    const res = await consultar(moradorU1, salaoB, '?data=2031-12-25').expect(
      200,
    );

    expect(res.body).toMatchObject({
      hoje: '2031-11-01',
      modo: 'dia_inteiro',
      reservavel: false,
      codigo: 'DATA_BLOQUEADA',
      motivo:
        'O espaço "Disp salão" não aceita reservas em 25/12/2031. Motivo: Natal',
      blocos: [
        {
          hora_inicio: null,
          hora_fim: null,
          situacao: 'livre',
          da_minha_unidade: false,
        },
      ],
    });
  });

  it('salão além da antecedência máxima: FORA_DA_ANTECEDENCIA', async () => {
    const res = await consultar(moradorU1, salaoB, '?data=2031-09-01').expect(
      200,
    );

    expect(res.body).toMatchObject({
      reservavel: false,
      codigo: 'FORA_DA_ANTECEDENCIA',
      motivo: 'O espaço "Disp salão" exige de 2 a 150 dias de antecedência.',
    });
  });

  it('salão já reservado no dia: o dia aparece ocupado', async () => {
    await inserirReservaE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      uuidEspaco: salaoB,
      uuidUnidade: fx.condominioB.outraUnidade.uuid,
      uuidUsuario: moradorU2.uuid,
      data: '2031-04-05',
    });

    const res = await consultar(moradorU1, salaoB, '?data=2031-04-05').expect(
      200,
    );

    expect(res.body).toMatchObject({
      reservavel: true,
      blocos: [{ situacao: 'ocupado', da_minha_unidade: false }],
    });
  });

  it('locatário numa quadra só de proprietários: não reservável, VINCULO_NAO_PERMITIDO', async () => {
    const res = await consultar(locatario, quadraB, '?data=2031-03-11').expect(
      200,
    );

    expect(res.body).toMatchObject({
      reservavel: false,
      codigo: 'VINCULO_NAO_PERMITIDO',
      motivo: 'O espaço "Disp quadra" só pode ser reservado por proprietários.',
    });
  });

  it('espaço de uso livre: não reservável, sem blocos', async () => {
    const res = await consultar(
      moradorU1,
      academiaB,
      '?data=2031-03-11',
    ).expect(200);

    expect(res.body).toMatchObject({
      modo: 'livre',
      reservavel: false,
      codigo: null,
      motivo: 'O espaço "Disp academia" é de uso livre e não aceita reservas.',
      blocos: [],
    });
  });

  it('admin do condomínio consulta: 200, com o mesmo formato', async () => {
    const res = await consultar(
      fx.tokens.adminB,
      quadraB,
      '?data=2031-03-11',
    ).expect(200);

    expect(Object.keys(res.body as object).sort()).toEqual(
      [...CAMPOS_DISPONIBILIDADE].sort(),
    );
    expect(blocoDas(res.body.blocos as Bloco[], '08:00')).toMatchObject({
      situacao: 'ocupado',
      da_minha_unidade: false,
      // Opção desligada: nem o admin recebe quem reservou aqui (a agenda
      // dele já mostra).
      reservado_por: null,
    });
  });

  it('espaço de outro condomínio: 403', async () => {
    const res = await consultar(moradorU1, quadraA, '?data=2031-03-11').expect(
      403,
    );
    expect(res.body.message).toBe(MENSAGEM_403_OUTRO_CONDOMINIO);
  });

  it('portaria: 403', async () => {
    await consultar(fx.tokens.portariaB, quadraB, '?data=2031-03-11').expect(
      403,
    );
  });

  it.each([
    ['sem data', ''],
    ['data inválida', '?data=2031-02-30'],
  ])('%s: 400', async (_rotulo, query) => {
    const res = await consultar(moradorU1, quadraB, query).expect(400);
    expect([res.body.message].flat()).toEqual(['Informe a data (AAAA-MM-DD).']);
  });

  it('Módulo desligado: 403 MODULO_INATIVO', async () => {
    await definirModuloReservas(knex, fx.condominioB.uuid, false);
    try {
      const res = await consultar(
        moradorU1,
        quadraB,
        '?data=2031-03-11',
      ).expect(403);
      expect(res.body.codigo).toBe('MODULO_INATIVO');
    } finally {
      await definirModuloReservas(knex, fx.condominioB.uuid, true);
    }
  });

  /**
   * Quem reservou (change `exibir-quem-reservou-por-espaco`, card #280,
   * tarefas 2.2 e 2.3, design D2 e D3, specs `reservas-de-espacos` e
   * `isolamento-multitenant-reservas`): no espaço com `exibir_quem_reservou`
   * ligado, o bloco ocupado traz o nome e a unidade de quem reservou, para
   * morador, admin e super do condomínio do espaço, e nada além disso.
   */
  describe('espaço com exibir_quem_reservou ligado', () => {
    let quadraVisivel: string;
    let quadraAprovacao: string;
    let salaoVisivel: string;
    let unidadeU1: UnidadeDoBloco;
    let unidadeU2: UnidadeDoBloco;
    /** Documento e contato de quem reservou, que nunca saem na resposta. */
    let documentoU2: { cpf_cnpj: string; celular: string };
    let mudouDeUnidade: UsuarioFixture;
    /** Morador de uma terceira unidade, sem reserva nos blocos do teste. */
    let moradorU3: string;

    const unidadeDoBanco = (uuid: string): Promise<UnidadeDoBloco> =>
      knex('unidades')
        .where({ uuid })
        .first<UnidadeDoBloco>('unidade', 'quadra', 'lote');

    /** `reservado_por` da unidade 2 (`moradorU2`, ativo). */
    const doU2 = (aguardandoAprovacao = false): ReservadoPor => ({
      nome: moradorU2.nome,
      unidade: unidadeU2,
      aguardando_aprovacao: aguardandoAprovacao,
    });

    /** Reserva do condomínio B gravada direto no banco (`confirmada` sem status). */
    type ReservaDoTeste = [
      espaco: string,
      unidade: string,
      quem: { uuid: string },
      data: string,
      inicio: string | null,
      fim: string | null,
      status?: string,
      uuid?: string,
    ];

    beforeAll(async () => {
      const u1 = fx.condominioB.unidade.uuid;
      const u2 = fx.condominioB.outraUnidade.uuid;
      unidadeU1 = await unidadeDoBanco(u1);
      unidadeU2 = await unidadeDoBanco(u2);
      documentoU2 = await knex('usuarios')
        .where({ uuid: moradorU2.uuid })
        .first('cpf_cnpj', 'celular');

      quadraVisivel = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: 'Disp quadra visível',
        exibir_quem_reservou: true,
      });
      quadraAprovacao = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: 'Disp quadra visível com aprovação',
        requer_aprovacao: true,
        exibir_quem_reservou: true,
      });
      salaoVisivel = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: 'Disp salão visível',
        modo: 'dia_inteiro',
        hora_abertura: null,
        hora_fechamento: null,
        duracao_bloco_minutos: null,
        antecedencia_min_dias: 2,
        antecedencia_max_dias: 150,
        limite_tipo: 'reservas_ativas',
        quem_pode_reservar: 'proprietario_e_locatario',
        exibir_quem_reservou: true,
      });

      // Hoje é da unidade 1; reservou quando era da unidade 2.
      mudouDeUnidade = await inserirUsuarioFixture(knex, fx, {
        perfil: 'morador',
        condominio: fx.condominioB,
        aprovado: true,
        rotulo: 'dispMudou',
      });

      const unidade3 = await inserirUnidadeFixture(knex, fx, {
        condominio: fx.condominioB,
        codigo: 'MTB3',
      });
      const usuarioU3 = await inserirUsuarioFixture(knex, fx, {
        perfil: 'morador',
        condominio: fx.condominioB,
        aprovado: true,
        rotulo: 'dispU3',
      });
      await knex('usuarios')
        .where({ uuid: usuarioU3.uuid })
        .update({ uuid_unidade: unidade3.uuid });
      moradorU3 = tokenDoUsuarioFixture(
        app.get(JwtService),
        app.get(ConfigService),
        usuarioU3,
      );

      const amanha = '2031-03-11';
      const hoje = '2031-03-10';
      // Uuids novos a cada execução (sem chave repetida se o banco não for
      // recriado), ordenados: o menor vai para a reserva que começa depois.
      const [uuidMenor, uuidMaior] = [randomUUID(), randomUUID()].sort();
      const reservas: ReservaDoTeste[] = [
        // Amanhã: 08:00 da unidade 2; 09:00 da unidade 1 (a de quem
        // consulta); 10:00 cancelada; 11:00 do revogado; 12:00 de quem mudou
        // de unidade; 13:00 do excluído.
        [quadraVisivel, u2, moradorU2, amanha, '08:00', '09:00'],
        [quadraVisivel, u1, fx.b.moradorAtivo, amanha, '09:00', '10:00'],
        [quadraVisivel, u2, moradorU2, amanha, '10:00', '11:00', 'cancelada'],
        [quadraVisivel, u1, fx.b.moradorRevogado, amanha, '11:00', '12:00'],
        [quadraVisivel, u2, mudouDeUnidade, amanha, '12:00', '13:00'],
        [quadraVisivel, u1, fx.b.excluido, amanha, '13:00', '14:00'],
        // Duas de 30 minutos no bloco das 14:00 (de quando o bloco era
        // menor), gravadas fora de ordem e com o uuid ao contrário da hora:
        // para admin, super e morador de outra unidade, vale a que começa
        // antes, não a de menor uuid; para o morador da unidade 1, a dela.
        [
          quadraVisivel,
          u1,
          fx.b.moradorAtivo,
          amanha,
          '14:30',
          '15:00',
          'confirmada',
          uuidMenor,
        ],
        [
          quadraVisivel,
          u2,
          moradorU2,
          amanha,
          '14:00',
          '14:30',
          'confirmada',
          uuidMaior,
        ],
        // Hoje (10:00 no condomínio): 08:00, já passado, e 11:00.
        [quadraVisivel, u2, moradorU2, hoje, '08:00', '09:00'],
        [quadraVisivel, u2, moradorU2, hoje, '11:00', '12:00'],
        [quadraAprovacao, u2, moradorU2, amanha, '08:00', '09:00', 'pendente'],
        [salaoVisivel, u2, moradorU2, '2031-04-05', null, null],
      ];

      for (const linha of reservas) {
        const [espaco, unidade, quem, data, inicio, fim, status, uuid] = linha;
        await inserirReservaE2E(knex, registro, {
          uuidCondominio: fx.condominioB.uuid,
          uuidEspaco: espaco,
          uuidUnidade: unidade,
          uuidUsuario: quem.uuid,
          data,
          horaInicio: inicio,
          horaFim: fim,
          status,
          uuid,
        });
      }
    });

    it('Quadra com a opção ligada: o morador de outra unidade recebe o nome e a unidade de quem reservou, sem aguardar aprovação', async () => {
      const res = await consultar(
        moradorU1,
        quadraVisivel,
        '?data=2031-03-11',
      ).expect(200);

      expect(Object.keys(res.body as object).sort()).toEqual(
        [...CAMPOS_DISPONIBILIDADE].sort(),
      );
      const blocos = res.body.blocos as Bloco[];
      for (const bloco of blocos) {
        expect(Object.keys(bloco).sort()).toEqual([...CAMPOS_BLOCO].sort());
      }
      expect(blocoDas(blocos, '08:00')).toEqual({
        hora_inicio: '08:00',
        hora_fim: '09:00',
        situacao: 'ocupado',
        da_minha_unidade: false,
        reservado_por: doU2(),
        ...SEM_BLOQUEIO,
      });
      // O da própria unidade também diz quem reservou.
      expect(blocoDas(blocos, '09:00')).toEqual({
        hora_inicio: '09:00',
        hora_fim: '10:00',
        situacao: 'ocupado',
        da_minha_unidade: true,
        reservado_por: {
          nome: fx.b.moradorAtivo.nome,
          unidade: unidadeU1,
          aguardando_aprovacao: false,
        },
        ...SEM_BLOQUEIO,
      });
      // A cancelada não ocupa, e o bloco livre não diz nada.
      expect(blocoDas(blocos, '10:00')).toMatchObject({
        situacao: 'livre',
        reservado_por: null,
      });
      expect(blocoDas(blocos, '06:00')).toMatchObject({
        situacao: 'livre',
        reservado_por: null,
      });
    });

    it('o texto da resposta não traz e-mail, celular, CPF, uuid de quem reservou, uuid da unidade nem autoria', async () => {
      const res = await consultar(
        moradorU1,
        quadraVisivel,
        '?data=2031-03-11',
      ).expect(200);

      const texto = JSON.stringify(res.body);
      expect(texto).toContain(moradorU2.nome);
      for (const dado of [
        moradorU2.uuid,
        moradorU2.email,
        documentoU2.cpf_cnpj,
        documentoU2.celular,
        fx.condominioB.outraUnidade.uuid,
        // `created_by` das reservas gravadas pelos testes.
        'e2e-reservas',
      ]) {
        expect(texto).not.toContain(dado);
      }
    });

    it('Bloco já passado: reservado_por nulo; o ocupado de mais tarde no mesmo dia diz quem reservou', async () => {
      const res = await consultar(
        moradorU1,
        quadraVisivel,
        '?data=2031-03-10',
      ).expect(200);
      const blocos = res.body.blocos as Bloco[];

      expect(blocoDas(blocos, '08:00')).toMatchObject({
        situacao: 'passado',
        reservado_por: null,
      });
      expect(blocoDas(blocos, '11:00')).toMatchObject({ situacao: 'ocupado' });
      expect(blocoDas(blocos, '11:00')?.reservado_por).toEqual(doU2());
      expect(blocoDas(blocos, '12:00')).toMatchObject({
        situacao: 'livre',
        reservado_por: null,
      });
    });

    it('Reserva aguardando aprovação: a pendente traz o nome e a unidade de quem pediu, com aguardando_aprovacao verdadeiro', async () => {
      const res = await consultar(
        moradorU1,
        quadraAprovacao,
        '?data=2031-03-11',
      ).expect(200);
      const bloco = blocoDas(res.body.blocos as Bloco[], '08:00');

      expect(bloco?.situacao).toBe('ocupado');
      expect(bloco?.reservado_por).toEqual(doU2(true));
    });

    it.each<[string, string, () => UnidadeDoBloco, () => string]>([
      [
        'foi revogado',
        '11:00',
        () => unidadeU1,
        () => fx.b.moradorRevogado.nome,
      ],
      ['mudou de unidade', '12:00', () => unidadeU2, () => mudouDeUnidade.nome],
      ['foi excluído', '13:00', () => unidadeU1, () => fx.b.excluido.nome],
    ])(
      'Quem reservou %s: reservado_por traz só a unidade da reserva, com nome nulo',
      async (_rotulo, hora, unidade, nome) => {
        const res = await consultar(
          moradorU1,
          quadraVisivel,
          '?data=2031-03-11',
        ).expect(200);
        const bloco = blocoDas(res.body.blocos as Bloco[], hora);

        expect(bloco?.situacao).toBe('ocupado');
        expect(bloco?.reservado_por).toEqual({
          nome: null,
          unidade: unidade(),
          aguardando_aprovacao: false,
        });
        expect(JSON.stringify(res.body)).not.toContain(nome());
      },
    );

    it('Reserva feita pela administração: mostra o morador em nome de quem foi feita, sem o nome nem o contato do admin', async () => {
      await request(app.getHttpServer())
        .post('/reservas/em-nome-de-morador')
        .set('Authorization', `Bearer ${fx.tokens.adminB}`)
        .send({
          uuid_morador: moradorU2.uuid,
          uuid_espaco: quadraVisivel,
          data: '2031-03-12',
          hora_inicio: '08:00',
        })
        .expect(201);

      const res = await consultar(
        moradorU1,
        quadraVisivel,
        '?data=2031-03-12',
      ).expect(200);

      expect(blocoDas(res.body.blocos as Bloco[], '08:00')).toMatchObject({
        situacao: 'ocupado',
      });
      expect(
        blocoDas(res.body.blocos as Bloco[], '08:00')?.reservado_por,
      ).toEqual(doU2());
      const texto = JSON.stringify(res.body);
      for (const dado of [fx.b.admin.nome, fx.b.admin.email, fx.b.admin.uuid]) {
        expect(texto).not.toContain(dado);
      }
    });

    it('modo dia_inteiro com a opção ligada: o bloco único traz quem reservou', async () => {
      const res = await consultar(
        moradorU1,
        salaoVisivel,
        '?data=2031-04-05',
      ).expect(200);

      expect(res.body.blocos).toEqual([
        {
          hora_inicio: null,
          hora_fim: null,
          situacao: 'ocupado',
          da_minha_unidade: false,
          reservado_por: doU2(),
          ...SEM_BLOQUEIO,
        },
      ]);
    });

    it.each<[string, () => string]>([
      ['admin', () => fx.tokens.adminB],
      ['super', () => fx.tokens.super],
    ])('%s recebe o mesmo reservado_por', async (_rotulo, token) => {
      const res = await consultar(
        token(),
        quadraVisivel,
        '?data=2031-03-11',
      ).expect(200);
      const blocos = res.body.blocos as Bloco[];

      expect(blocoDas(blocos, '08:00')).toEqual({
        hora_inicio: '08:00',
        hora_fim: '09:00',
        situacao: 'ocupado',
        da_minha_unidade: false,
        reservado_por: doU2(),
        ...SEM_BLOQUEIO,
      });
      // Duas reservas no bloco das 14:00: vale a primeira, por hora de
      // início (design D2).
      expect(blocoDas(blocos, '14:00')?.reservado_por).toEqual(doU2());
    });

    it('Duas reservas no mesmo bloco: o morador da unidade de uma delas vê a da própria unidade, a mesma de da_minha_unidade', async () => {
      const res = await consultar(
        moradorU1,
        quadraVisivel,
        '?data=2031-03-11',
      ).expect(200);

      // A da unidade 2 começa antes (14:00), mas a da unidade de quem
      // consulta (14:30) é a que o bloco mostra.
      expect(blocoDas(res.body.blocos as Bloco[], '14:00')).toEqual({
        hora_inicio: '14:00',
        hora_fim: '15:00',
        situacao: 'ocupado',
        da_minha_unidade: true,
        reservado_por: {
          nome: fx.b.moradorAtivo.nome,
          unidade: unidadeU1,
          aguardando_aprovacao: false,
        },
        ...SEM_BLOQUEIO,
      });
    });

    it('Duas reservas no mesmo bloco: o morador de uma unidade sem reserva nele vê a que começa antes', async () => {
      const res = await consultar(
        moradorU3,
        quadraVisivel,
        '?data=2031-03-11',
      ).expect(200);

      expect(blocoDas(res.body.blocos as Bloco[], '14:00')).toEqual({
        hora_inicio: '14:00',
        hora_fim: '15:00',
        situacao: 'ocupado',
        da_minha_unidade: false,
        reservado_por: doU2(),
        ...SEM_BLOQUEIO,
      });
    });

    it.each<[string, () => string]>([
      ['morador do condomínio A', () => fx.tokens.moradorA],
      ['admin do condomínio A', () => fx.tokens.adminA],
    ])(
      'Espaço de outro condomínio: o %s recebe a mesma recusa de hoje, sem nenhum dado de quem reservou',
      async (_rotulo, token) => {
        const res = await consultar(
          token(),
          quadraVisivel,
          '?data=2031-03-11',
        ).expect(403);

        expect(res.body.message).toBe(MENSAGEM_403_OUTRO_CONDOMINIO);
        const texto = JSON.stringify(res.body);
        for (const dado of [
          moradorU2.nome,
          fx.b.moradorAtivo.nome,
          unidadeU1.unidade,
          unidadeU2.unidade,
          'reservado_por',
        ]) {
          expect(texto).not.toContain(dado);
        }
      },
    );
  });

  /**
   * Bloqueio semanal e por faixa de horário (change
   * `bloqueios-recorrentes-por-horario`, card #279, tarefa 3.1, design D3 e
   * D5, spec `reservas-de-espacos`): o semanal de dia inteiro fecha o dia,
   * como hoje; a faixa deixa o dia reservável e marca só os blocos dela, como
   * `ocupado` (o valor que o app 1.5.0 já entende), com `bloqueado` e o
   * motivo. Hoje (relógio padrão) é segunda, 10/03/2031.
   */
  describe('bloqueio semanal e por faixa de horário (card #279)', () => {
    let salaoSemanal: string;
    let quadraAulas: string;
    let salaoQueMudou: string;

    const SITUACOES_DO_APP_150 = ['livre', 'ocupado', 'passado'];

    const AULA = {
      situacao: 'ocupado',
      da_minha_unidade: false,
      reservado_por: null,
      bloqueado: true,
      motivo_bloqueio: 'Aulas das crianças',
    };

    const salao = {
      modo: 'dia_inteiro',
      hora_abertura: null,
      hora_fechamento: null,
      duracao_bloco_minutos: null,
      antecedencia_min_dias: 2,
      antecedencia_max_dias: 150,
      limite_tipo: 'reservas_ativas',
      quem_pode_reservar: 'proprietario_e_locatario',
    };

    beforeAll(async () => {
      const doB = { uuidCondominio: fx.condominioB.uuid };

      salaoSemanal = await inserirEspacoE2E(knex, registro, {
        ...doB,
        nome: 'Disp salão semanal',
        ...salao,
      });
      // Com quem reservou à mostra: o bloco bloqueado não o mostra.
      quadraAulas = await inserirEspacoE2E(knex, registro, {
        ...doB,
        nome: 'Disp quadra das aulas',
        exibir_quem_reservou: true,
      });
      salaoQueMudou = await inserirEspacoE2E(knex, registro, {
        ...doB,
        nome: 'Disp salão que era quadra',
        ...salao,
      });

      // Exemplo 1: o salão toda terça e quinta, sem término.
      await inserirBloqueioE2E(knex, registro, {
        ...doB,
        uuidEspaco: salaoSemanal,
        dataInicio: '2031-03-11',
        dataFim: '9999-12-31',
        diasSemana: [2, 4],
        motivo: 'Manutenção semanal',
      });
      // Exemplo 2: a quadra seg/qua/sex das 08:00 às 10:00, sem término.
      await inserirBloqueioE2E(knex, registro, {
        ...doB,
        uuidEspaco: quadraAulas,
        dataInicio: '2031-03-10',
        dataFim: '9999-12-31',
        diasSemana: [1, 3, 5],
        horaInicio: '08:00',
        horaFim: '10:00',
        motivo: 'Aulas das crianças',
      });
      // Faixa de quando o espaço era de horário (design D3).
      await inserirBloqueioE2E(knex, registro, {
        ...doB,
        uuidEspaco: salaoQueMudou,
        dataInicio: '2031-03-10',
        dataFim: '9999-12-31',
        diasSemana: [1],
        horaInicio: '08:00',
        horaFim: '10:00',
        motivo: 'Aulas de quando era quadra',
      });

      // Reserva da unidade de quem consulta, feita antes do bloqueio.
      await inserirReservaE2E(knex, registro, {
        ...doB,
        uuidEspaco: quadraAulas,
        uuidUnidade: fx.condominioB.unidade.uuid,
        uuidUsuario: fx.b.moradorAtivo.uuid,
        data: '2031-03-17',
        horaInicio: '09:00:00',
        horaFim: '10:00:00',
      });
    });

    it('Salão numa terça (semanal de dia inteiro): não reservável, DATA_BLOQUEADA e o motivo, como os bloqueios de hoje', async () => {
      const res = await consultar(
        moradorU1,
        salaoSemanal,
        '?data=2031-03-18',
      ).expect(200);

      expect(res.body).toMatchObject({
        reservavel: false,
        codigo: 'DATA_BLOQUEADA',
        motivo:
          'O espaço "Disp salão semanal" não aceita reservas em 18/03/2031. Motivo: Manutenção semanal',
      });
      expect(res.body.blocos).toEqual([
        {
          hora_inicio: null,
          hora_fim: null,
          situacao: 'livre',
          da_minha_unidade: false,
          reservado_por: null,
          ...SEM_BLOQUEIO,
        },
      ]);
    });

    it('Salão numa quarta: reservável e livre', async () => {
      const res = await consultar(
        moradorU1,
        salaoSemanal,
        '?data=2031-03-19',
      ).expect(200);

      expect(res.body).toMatchObject({
        reservavel: true,
        codigo: null,
        motivo: null,
        blocos: [{ situacao: 'livre', ...SEM_BLOQUEIO }],
      });
    });

    it('Morador consulta a quadra numa segunda: o dia é reservável; os blocos das 08:00 e das 09:00 saem ocupados e bloqueados, com o motivo, sem quem reservou; os demais com bloqueado falso', async () => {
      const res = await consultar(
        moradorU1,
        quadraAulas,
        '?data=2031-03-17',
      ).expect(200);

      expect(res.body).toMatchObject({
        reservavel: true,
        codigo: null,
        motivo: null,
      });
      const blocos = res.body.blocos as Bloco[];
      expect(blocos).toHaveLength(16);
      for (const bloco of blocos) {
        expect(Object.keys(bloco).sort()).toEqual([...CAMPOS_BLOCO].sort());
        expect(SITUACOES_DO_APP_150).toContain(bloco.situacao);
      }
      expect(blocoDas(blocos, '08:00')).toEqual({
        hora_inicio: '08:00',
        hora_fim: '09:00',
        ...AULA,
      });
      // A reserva da própria unidade, de antes do bloqueio, não aparece: a
      // faixa prevalece (design D5).
      expect(blocoDas(blocos, '09:00')).toEqual({
        hora_inicio: '09:00',
        hora_fim: '10:00',
        ...AULA,
      });
      // Os blocos que encostam na faixa seguem livres.
      for (const hora of ['07:00', '10:00']) {
        expect(blocoDas(blocos, hora)).toMatchObject({
          situacao: 'livre',
          ...SEM_BLOQUEIO,
        });
      }
      expect(
        blocos.filter((b) => b.bloqueado).map((b) => b.hora_inicio),
      ).toEqual(['08:00', '09:00']);
    });

    it('a quadra numa terça (dia sem aula): nenhum bloco bloqueado', async () => {
      const res = await consultar(
        moradorU1,
        quadraAulas,
        '?data=2031-03-18',
      ).expect(200);

      expect(res.body.reservavel).toBe(true);
      expect(
        (res.body.blocos as Bloco[]).every(
          (b) => b.bloqueado === false && b.motivo_bloqueio === null,
        ),
      ).toBe(true);
    });

    it('Bloco passado continua passado: na segunda às 08:30, o bloco das 08:00 é passado, e o das 09:00, bloqueado', async () => {
      agora = new Date('2031-03-17T13:30:00Z');

      const res = await consultar(
        moradorU1,
        quadraAulas,
        '?data=2031-03-17',
      ).expect(200);
      const blocos = res.body.blocos as Bloco[];

      expect(blocoDas(blocos, '08:00')).toEqual({
        hora_inicio: '08:00',
        hora_fim: '09:00',
        situacao: 'passado',
        da_minha_unidade: false,
        reservado_por: null,
        ...SEM_BLOQUEIO,
      });
      expect(blocoDas(blocos, '09:00')).toMatchObject(AULA);
    });

    it.each<[string, () => string]>([
      ['admin', () => fx.tokens.adminB],
      ['super', () => fx.tokens.super],
    ])(
      '%s recebe o mesmo bloco bloqueado, sem quem reservou',
      async (_rotulo, token) => {
        const res = await consultar(
          token(),
          quadraAulas,
          '?data=2031-03-17',
        ).expect(200);
        const blocos = res.body.blocos as Bloco[];

        expect(blocoDas(blocos, '09:00')).toEqual({
          hora_inicio: '09:00',
          hora_fim: '10:00',
          ...AULA,
        });
        expect(JSON.stringify(res.body)).not.toContain(fx.b.moradorAtivo.nome);
      },
    );

    it('Faixa num espaço que mudou para dia inteiro: o dia todo fica bloqueado nos dias dela (design D3)', async () => {
      const naSegunda = await consultar(
        moradorU1,
        salaoQueMudou,
        '?data=2031-03-17',
      ).expect(200);

      expect(naSegunda.body).toMatchObject({
        reservavel: false,
        codigo: 'DATA_BLOQUEADA',
        motivo:
          'O espaço "Disp salão que era quadra" não aceita reservas em 17/03/2031. Motivo: Aulas de quando era quadra',
        blocos: [{ situacao: 'livre', ...SEM_BLOQUEIO }],
      });

      const naTerca = await consultar(
        moradorU1,
        salaoQueMudou,
        '?data=2031-03-18',
      ).expect(200);
      expect(naTerca.body.reservavel).toBe(true);
    });

    /**
     * Isolamento entre condomínios na leitura dos bloqueios (spec
     * `isolamento-multitenant-reservas`, revisão do card #279): o bloqueio
     * geral (sem espaço) vale para todos os espaços do condomínio dele, e só
     * dele. A regra pura aplica o bloqueio sem espaço a qualquer espaço: quem
     * separa os condomínios é o filtro por condomínio de `bloqueiosDoEspaco`.
     */
    describe('dois condomínios', () => {
      /** Segunda e terça de uma semana dentro da antecedência de 30 dias. */
      const SEGUNDA = '2031-03-24';
      const TERCA = '2031-03-25';
      const FIM_DA_SEMANA = '2031-03-30';

      /** Quadra do B só destes testes, sem reservas nem bloqueios do B. */
      let quadraIsolamentoB: string;

      const reservarComoMoradorB = (data: string) =>
        request(app.getHttpServer())
          .post('/reservas')
          .set('Authorization', `Bearer ${moradorU1}`)
          .send({ uuid_espaco: quadraIsolamentoB, data, hora_inicio: '08:00' });

      beforeAll(async () => {
        quadraIsolamentoB = await inserirEspacoE2E(knex, registro, {
          uuidCondominio: fx.condominioB.uuid,
          nome: 'Disp quadra do isolamento',
        });

        // Semanal geral do A, o dia inteiro, na segunda daquela semana.
        await inserirBloqueioE2E(knex, registro, {
          uuidCondominio: fx.condominioA.uuid,
          uuidEspaco: null,
          dataInicio: SEGUNDA,
          dataFim: FIM_DA_SEMANA,
          diasSemana: [1],
          motivo: 'Dedetização geral do A',
        });
        // Faixa geral do A na terça, gravada direto no banco: a API só aceita
        // a faixa no bloqueio de um espaço, mas é a faixa sem espaço que a
        // regra pura aplicaria a um espaço de outro condomínio.
        await inserirBloqueioE2E(knex, registro, {
          uuidCondominio: fx.condominioA.uuid,
          uuidEspaco: null,
          dataInicio: SEGUNDA,
          dataFim: FIM_DA_SEMANA,
          diasSemana: [2],
          horaInicio: '08:00',
          horaFim: '10:00',
          motivo: 'Faixa geral do A',
        });
      });

      it('no próprio A, os dois valem: a segunda fechada e, na terça, os blocos da faixa bloqueados', async () => {
        const segunda = await consultar(
          fx.tokens.adminA,
          quadraA,
          `?data=${SEGUNDA}`,
        ).expect(200);
        expect(segunda.body).toMatchObject({
          reservavel: false,
          codigo: 'DATA_BLOQUEADA',
          motivo:
            'O espaço "Disp quadra do A" não aceita reservas em 24/03/2031. Motivo: Dedetização geral do A',
        });

        const terca = await consultar(
          fx.tokens.adminA,
          quadraA,
          `?data=${TERCA}`,
        ).expect(200);
        expect(terca.body.reservavel).toBe(true);
        expect(
          (terca.body.blocos as Bloco[])
            .filter((b) => b.bloqueado)
            .map((b) => [b.hora_inicio, b.motivo_bloqueio]),
        ).toEqual([
          ['08:00', 'Faixa geral do A'],
          ['09:00', 'Faixa geral do A'],
        ]);
      });

      it.each([
        ['na segunda (semanal geral do A, o dia inteiro)', SEGUNDA],
        ['na terça (faixa geral do A)', TERCA],
      ])(
        'Semanal geral do A não fecha o espaço do B %s: o dia é reservável e nenhum bloco é bloqueado',
        async (_rotulo, data) => {
          const res = await consultar(
            moradorU1,
            quadraIsolamentoB,
            `?data=${data}`,
          ).expect(200);

          expect(res.body).toMatchObject({
            reservavel: true,
            codigo: null,
            motivo: null,
          });
          const blocos = res.body.blocos as Bloco[];
          expect(blocos).toHaveLength(16);
          expect(blocos.filter((b) => b.bloqueado)).toEqual([]);
          expect(JSON.stringify(res.body)).not.toContain('geral do A');
        },
      );

      it.each([
        ['na segunda (semanal geral do A, o dia inteiro)', SEGUNDA],
        ['na terça às 08:00 (faixa geral do A)', TERCA],
      ])(
        'Morador do B reserva o espaço do B %s: 201, sem DATA_BLOQUEADA',
        async (_rotulo, data) => {
          const res = await reservarComoMoradorB(data);

          expect({ status: res.status, codigo: res.body.codigo }).toEqual({
            status: 201,
            codigo: undefined,
          });
          expect(res.body).toMatchObject({
            uuid_espaco: quadraIsolamentoB,
            uuid_unidade: fx.condominioB.unidade.uuid,
            data,
            hora_inicio: '08:00',
            hora_fim: '09:00',
            status: 'confirmada',
          });
        },
      );
    });
  });
});
