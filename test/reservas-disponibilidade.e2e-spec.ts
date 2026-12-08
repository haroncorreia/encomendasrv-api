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
];

interface Bloco {
  hora_inicio: string | null;
  hora_fim: string | null;
  situacao: 'livre' | 'ocupado' | 'passado';
  da_minha_unidade: boolean;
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
    });
    expect(blocoDas(blocos, '08:00')).toEqual({
      hora_inicio: '08:00',
      hora_fim: '09:00',
      situacao: 'ocupado',
      da_minha_unidade: false,
    });
    expect(blocoDas(blocos, '09:00')).toMatchObject({
      situacao: 'ocupado',
      da_minha_unidade: true,
    });
    // A reserva cancelada não ocupa o bloco.
    expect(blocoDas(blocos, '10:00')?.situacao).toBe('livre');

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
    });
  });

  it('espaço de outro condomínio: 403', async () => {
    const res = await consultar(moradorU1, quadraA, '?data=2031-03-11').expect(
      403,
    );
    expect(res.body.message).toBe(
      'Seu perfil não possui permissão para acessar espaços de outro condomínio.',
    );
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
});
