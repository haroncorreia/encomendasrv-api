import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { Knex } from 'knex';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import type { JwtPayload } from '../src/auth/interfaces/jwt-payload.interface';
import { Relogio } from '../src/common/tempo/relogio';
import { KNEX_CONNECTION } from '../src/database/database.constants';
import { BloqueiosService } from '../src/reservas/bloqueios.service';
import { CreateBloqueioDto } from '../src/reservas/dto/create-bloqueio.dto';
import { Perfil } from '../src/usuarios/enums/perfil.enum';
import {
  criarFixtureDoisCondominios,
  FixtureDoisCondominios,
  inserirUnidadeFixture,
  inserirUsuarioFixture,
  removerFixtureDoisCondominios,
  tokenDoUsuarioFixture,
  UnidadeFixture,
} from './utils/e2e-dois-condominios';
import {
  definirModuloReservas,
  inserirEspacoE2E,
  novoRegistroReservas,
  removerReservasE2E,
} from './utils/e2e-reservas';

/** 10:00 de 10/03/2031 em Rio Branco (UTC-5). */
const AGORA = new Date('2031-03-10T15:00:00Z');

const UNIDADES = 10;

/**
 * Concorrência na criação de reservas (change `reservas-de-espacos`, tarefa
 * 3.4, design D4, spec `reservas-de-espacos`, "Pedidos simultâneos"): a trava
 * na linha do espaço serializa as reservas do mesmo espaço, o que cobre a
 * sobreposição e o limite da unidade, e deixa espaços diferentes em paralelo.
 * Roda no MariaDB de teste (`.env.test`).
 */
describe('Reservas: concorrência (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let fx: FixtureDoisCondominios;
  const registro = novoRegistroReservas();

  /** Um morador por unidade, nas unidades `unidades[i]`. */
  const tokens: string[] = [];
  /** Uuid do morador de `tokens[i]`. */
  const moradores: string[] = [];
  const unidades: UnidadeFixture[] = [];
  /** Segundo morador da primeira unidade. */
  let mesmaUnidade: string;
  let quadra1: string;
  let quadra2: string;

  const reservar = (token: string, corpo: object) =>
    request(app.getHttpServer())
      .post('/reservas')
      .set('Authorization', `Bearer ${token}`)
      .send(corpo);

  /** Reserva pela administração (change `reserva-pela-administracao`). */
  const reservarEmNome = (token: string, corpo: object) =>
    request(app.getHttpServer())
      .post('/reservas/em-nome-de-morador')
      .set('Authorization', `Bearer ${token}`)
      .send(corpo);

  const ativas = (filtro: Record<string, string>) =>
    knex('reservas')
      .where(filtro)
      .whereIn('status', ['pendente', 'confirmada'])
      .pluck('uuid');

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
    await definirModuloReservas(knex, fx.condominioB.uuid, true);

    const novoMorador = async (rotulo: string, unidade: UnidadeFixture) => {
      const usuario = await inserirUsuarioFixture(knex, fx, {
        perfil: 'morador',
        condominio: fx.condominioB,
        aprovado: true,
        rotulo,
      });
      await knex('usuarios')
        .where({ uuid: usuario.uuid })
        .update({ uuid_unidade: unidade.uuid });
      return {
        uuid: usuario.uuid,
        token: tokenDoUsuarioFixture(jwtService, configService, usuario),
      };
    };

    for (let i = 1; i <= UNIDADES; i++) {
      const codigo = `RC${String(i).padStart(2, '0')}`;
      const unidade = await inserirUnidadeFixture(knex, fx, {
        condominio: fx.condominioB,
        codigo,
      });
      unidades.push(unidade);
      const morador = await novoMorador(`concorrencia${codigo}`, unidade);
      tokens.push(morador.token);
      moradores.push(morador.uuid);
    }
    mesmaUnidade = (await novoMorador('concorrenciaRC01b', unidades[0])).token;

    quadra1 = await inserirEspacoE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      nome: 'Concorrência quadra 1',
    });
    quadra2 = await inserirEspacoE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      nome: 'Concorrência quadra 2',
    });
  });

  afterAll(async () => {
    if (fx) {
      await removerReservasE2E(knex, registro);
      await removerFixtureDoisCondominios(knex, fx);
    }
    await app.close();
    await knex.destroy();
  });

  it.each(['2031-03-11', '2031-03-12', '2031-03-13'])(
    'Pedidos simultâneos (%s): 10 POST pelo mesmo bloco, de unidades diferentes, dão exatamente 1 com 201 e 9 com 409 HORARIO_OCUPADO',
    async (data) => {
      const respostas = await Promise.all(
        tokens.map((token) =>
          reservar(token, { uuid_espaco: quadra1, data, hora_inicio: '08:00' }),
        ),
      );

      expect(respostas.map((r) => r.status).sort()).toEqual([
        201,
        ...Array<number>(UNIDADES - 1).fill(409),
      ]);
      expect(
        respostas
          .filter((r) => r.status === 409)
          .map((r) => (r.body as { codigo: string }).codigo),
      ).toEqual(Array<string>(UNIDADES - 1).fill('HORARIO_OCUPADO'));
      expect(await ativas({ uuid_espaco: quadra1, data })).toHaveLength(1);
    },
  );

  /**
   * Reserva pela administração (change `reserva-pela-administracao`, tarefa
   * 2.5, design D3, spec `reservas-de-espacos`, "Pedido simultâneo do
   * morador e da administração"): as duas rotas passam pela mesma trava do
   * espaço.
   */
  it.each(['2031-03-16', '2031-03-17', '2031-03-18'])(
    'Pedido simultâneo do morador e da administração (%s): o morador pelo POST /reservas e o admin em nome do morador de outra unidade, no mesmo bloco: exatamente 1 com 201 e 1 com 409 HORARIO_OCUPADO',
    async (data) => {
      const corpo = { uuid_espaco: quadra1, data, hora_inicio: '08:00' };

      const respostas = await Promise.all([
        reservar(tokens[2], corpo),
        reservarEmNome(fx.tokens.adminB, {
          ...corpo,
          uuid_morador: moradores[3],
        }),
      ]);

      expect(respostas.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(
        (respostas.find((r) => r.status === 409)!.body as { codigo: string })
          .codigo,
      ).toBe('HORARIO_OCUPADO');
      expect(await ativas({ uuid_espaco: quadra1, data })).toHaveLength(1);
    },
  );

  it('10 pedidos simultâneos pelo mesmo bloco, 5 de moradores e 5 da administração em nome de moradores de outras unidades: exatamente 1 com 201 e 9 com 409 HORARIO_OCUPADO', async () => {
    const data = '2031-03-19';
    const corpo = { uuid_espaco: quadra1, data, hora_inicio: '08:00' };

    const respostas = await Promise.all(
      tokens.map((token, i) =>
        i < UNIDADES / 2
          ? reservar(token, corpo)
          : reservarEmNome(fx.tokens.adminB, {
              ...corpo,
              uuid_morador: moradores[i],
            }),
      ),
    );

    expect(respostas.map((r) => r.status).sort()).toEqual([
      201,
      ...Array<number>(UNIDADES - 1).fill(409),
    ]);
    expect(
      respostas
        .filter((r) => r.status === 409)
        .map((r) => (r.body as { codigo: string }).codigo),
    ).toEqual(Array<string>(UNIDADES - 1).fill('HORARIO_OCUPADO'));
    expect(await ativas({ uuid_espaco: quadra1, data })).toHaveLength(1);
  });

  it('2 POST simultâneos da mesma unidade, em blocos diferentes da mesma quadra (limite 1h): 1 aceito e 1 com 409 LIMITE_RESERVAS_UNIDADE', async () => {
    const data = '2031-03-14';

    const respostas = await Promise.all([
      reservar(tokens[0], { uuid_espaco: quadra1, data, hora_inicio: '08:00' }),
      reservar(mesmaUnidade, {
        uuid_espaco: quadra1,
        data,
        hora_inicio: '10:00',
      }),
    ]);

    expect(respostas.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(
      (respostas.find((r) => r.status === 409)!.body as { codigo: string })
        .codigo,
    ).toBe('LIMITE_RESERVAS_UNIDADE');
    expect(
      await ativas({
        uuid_espaco: quadra1,
        uuid_unidade: unidades[0].uuid,
        data,
      }),
    ).toHaveLength(1);
  });

  /**
   * Ciência da taxa (card #308, change `ciencia-da-taxa-na-reserva`, design
   * D6): os pedidos com ciência passam pela mesma trava do espaço. Num espaço
   * sem registro no histórico, o primeiro grava o registro de conferência, e
   * os seguintes, que só leem o histórico depois de ganhar a trava, o
   * reutilizam, sem duplicar.
   */
  it('Pedidos simultâneos com ciência num espaço com taxa e sem histórico: 5 POST de unidades diferentes, em blocos diferentes, todos aceitos, com um único registro de conferência, referenciado pelas 5 reservas', async () => {
    const espaco = await inserirEspacoE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      nome: 'Concorrência ciência da taxa',
      taxa_valor: 273,
    });
    const data = '2031-03-20';

    const respostas = await Promise.all(
      tokens.slice(0, 5).map((token, i) =>
        reservar(token, {
          uuid_espaco: espaco,
          data,
          hora_inicio: `${String(8 + i).padStart(2, '0')}:00`,
          ciente_taxa: true,
        }),
      ),
    );

    expect(respostas.map((r) => r.status)).toEqual(Array<number>(5).fill(201));
    const registros: string[] = await knex('espaco_historico_informacoes')
      .where({ uuid_espaco: espaco })
      .pluck('uuid');
    expect(registros).toHaveLength(1);
    const referencias: string[] = await knex('reservas')
      .where({ uuid_espaco: espaco, data })
      .pluck('uuid_historico_espaco');
    expect(referencias).toEqual(Array<string>(5).fill(registros[0]));
  });

  it('2 POST simultâneos da mesma unidade em quadras diferentes: os dois aceitos', async () => {
    const data = '2031-03-15';

    const respostas = await Promise.all([
      reservar(tokens[1], { uuid_espaco: quadra1, data, hora_inicio: '08:00' }),
      reservar(tokens[1], { uuid_espaco: quadra2, data, hora_inicio: '08:00' }),
    ]);

    expect(respostas.map((r) => r.status)).toEqual([201, 201]);
    expect(await ativas({ uuid_unidade: unidades[1].uuid, data })).toHaveLength(
      2,
    );
  });

  it('Bloqueio geral em andamento trava os espaços pela chave primária: o cadastro de outro espaço no mesmo condomínio não espera por ele', async () => {
    const bloqueios = app.get(BloqueiosService);
    const adminB: JwtPayload = {
      sub: fx.b.admin.uuid,
      nome: fx.b.admin.nome,
      email: fx.b.admin.email,
      perfil: Perfil.ADMIN,
    };

    let soltar!: () => void;
    const segurar = new Promise<void>((resolve) => {
      soltar = resolve;
    });
    let avisarTravou!: () => void;
    const travou = new Promise<void>((resolve) => {
      avisarTravou = resolve;
    });

    // O bloqueio geral fica com a transação aberta (e as travas) até o
    // fim do teste, e é desfeito.
    const DESFAZER = new Error('desfaz o bloqueio do teste');
    const emAndamento = knex
      .transaction(async (trx) => {
        await bloqueios.criar(
          {
            data_inicio: '2031-04-01',
            motivo: 'Teste de trava',
          },
          adminB,
          trx,
        );
        avisarTravou();
        await segurar;
        throw DESFAZER;
      })
      .catch((erro: unknown) => {
        if (erro !== DESFAZER) {
          throw erro;
        }
      });

    await travou;
    const nome = 'Concorrência espaço novo durante bloqueio';
    const cadastro = request(app.getHttpServer())
      .post('/reservas/espacos')
      .set('Authorization', `Bearer ${fx.tokens.adminB}`)
      .send({ nome, modo: 'livre' })
      .then((res) => res.status);

    const resultado = await Promise.race([
      cadastro.then((status) => `respondeu ${status}`),
      new Promise<string>((resolve) =>
        setTimeout(() => resolve('esperando a trava do bloqueio'), 3000),
      ),
    ]);
    soltar();
    await emAndamento;
    const statusFinal = await cadastro;
    // O cadastro grava o histórico das informações do espaço (change
    // `ciencia-da-taxa-na-reserva`), com FK RESTRICT: ele sai antes.
    const criado = knex('espacos').where({
      uuid_condominio: fx.condominioB.uuid,
      nome,
    });
    await knex('espaco_historico_informacoes')
      .whereIn('uuid_espaco', criado.clone().select('uuid'))
      .del();
    await criado.del();

    expect(resultado).toBe('respondeu 201');
    expect(statusFinal).toBe(201);
    expect(
      await knex('espaco_bloqueios')
        .where({ uuid_condominio: fx.condominioB.uuid })
        .pluck('uuid'),
    ).toEqual([]);
  }, 30000);
});
