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
import { OpcoesEnvioPush } from '../src/push/interfaces/push-payload.interface';
import { PushService } from '../src/push/push.service';
import {
  criarFixtureDoisCondominios,
  FixtureDoisCondominios,
  removerFixtureDoisCondominios,
  tokenDoUsuarioFixture,
} from './utils/e2e-dois-condominios';
import {
  definirModuloReservas,
  inserirEspacoE2E,
  inserirReservaE2E,
  novoRegistroReservas,
  removerReservasE2E,
} from './utils/e2e-reservas';

/** 10:00 de 10/03/2031 em Rio Branco (UTC-5). */
const AGORA = new Date('2031-03-10T15:00:00Z');

const DEEP_LINK = '/app/reservas/minhas';

interface Notificacao {
  uuid: string;
  tipo: string;
  titulo: string;
  mensagem: string;
  uuid_encomenda: string | null;
}

/**
 * Aviso ao morador nas decisões do admin (change `reservas-de-espacos`,
 * tarefa 4.3, design D6, spec `reservas-de-espacos`, "Aviso ao morador nas
 * decisões do admin" e "Link do aviso só para apps que conhecem Reservas"):
 * a notificação `ALERTA_SISTEMA` é gravada na transação e o push vai depois
 * do commit. O `PushService` é simulado: o `data` por versão é conferido
 * pela função recebida, e a falha do push, por uma rejeição.
 */
describe('Reservas: aviso ao morador (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let fx: FixtureDoisCondominios;
  const registro = novoRegistroReservas();
  const push = { sendToUser: jest.fn(), sendToUsers: jest.fn() };

  let moradorU1: string;
  let quadraB: string;
  let salaoB: string;
  let churrasqueiraB: string;
  const criadasAntes = new Set<string>();

  const http = () => request(app.getHttpServer());
  const patch = (token: string, url: string, corpo?: object) => {
    const req = http().patch(url).set('Authorization', `Bearer ${token}`);
    return corpo ? req.send(corpo) : req;
  };

  /** Notificações do morador criadas por este teste, pela rota do app. */
  const notificacoesNovas = async (): Promise<Notificacao[]> => {
    const res = await http()
      .get('/notificacoes?limit=100')
      .set('Authorization', `Bearer ${moradorU1}`)
      .expect(200);
    return (res.body as Notificacao[]).filter((n) => !criadasAntes.has(n.uuid));
  };

  const inserir = (
    data: string,
    horas: [string, string] | null,
    extra: { espaco?: string; status?: string } = {},
  ) =>
    inserirReservaE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      uuidEspaco: extra.espaco ?? quadraB,
      uuidUnidade: fx.condominioB.unidade.uuid,
      uuidUsuario: fx.b.moradorAtivo.uuid,
      data,
      horaInicio: horas?.[0] ?? null,
      horaFim: horas?.[1] ?? null,
      status: extra.status,
    });

  /** O único push enviado: usuário, payload e o `data` por versão. */
  const unicoPush = () => {
    expect(push.sendToUser).toHaveBeenCalledTimes(1);
    const [uuid, payload, opcoes] = push.sendToUser.mock.calls[0] as [
      string,
      { title: string; body: string; data?: Record<string, string> },
      OpcoesEnvioPush,
    ];
    return { uuid, payload, dataPorVersao: opcoes.dataPorVersao! };
  };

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
    await definirModuloReservas(knex, fx.condominioB.uuid, true);

    moradorU1 = tokenDoUsuarioFixture(
      jwtService,
      configService,
      fx.b.moradorAtivo,
    );

    quadraB = await inserirEspacoE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      nome: 'Avisos quadra',
      limite_valor: 24,
    });
    churrasqueiraB = await inserirEspacoE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      nome: 'Avisos churrasqueira',
      requer_aprovacao: true,
      limite_valor: 24,
    });
    salaoB = await inserirEspacoE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      nome: 'Avisos salão',
      modo: 'dia_inteiro',
      hora_abertura: null,
      hora_fechamento: null,
      duracao_bloco_minutos: null,
      antecedencia_min_dias: 2,
      antecedencia_max_dias: 150,
      limite_tipo: 'reservas_ativas',
      quem_pode_reservar: 'proprietario_e_locatario',
    });
  });

  beforeEach(async () => {
    push.sendToUser.mockReset().mockResolvedValue(undefined);
    push.sendToUsers.mockReset().mockResolvedValue(undefined);
    const existentes = await knex('notificacoes')
      .where({ uuid_usuario: fx.b.moradorAtivo.uuid })
      .pluck('uuid');
    existentes.forEach((uuid: string) => criadasAntes.add(uuid));
  });

  afterAll(async () => {
    if (fx) {
      await knex('notificacoes')
        .where({ uuid_usuario: fx.b.moradorAtivo.uuid })
        .del();
      await removerReservasE2E(knex, registro);
      await removerFixtureDoisCondominios(knex, fx);
    }
    await app.close();
    await knex.destroy();
  });

  it('Aviso de cancelamento: notificação "Reserva cancelada" com espaço, data, horário e motivo, e push com o mesmo texto', async () => {
    const uuid = await inserir('2031-03-12', ['08:00', '09:00']);

    await patch(fx.tokens.adminB, `/reservas/${uuid}/cancelar`, {
      motivo: 'Manutenção',
    }).expect(200);

    const mensagem =
      'Sua reserva de Avisos quadra em 12/03/2031, das 08:00 às 09:00, foi cancelada pela administração. Motivo: Manutenção';
    expect(await notificacoesNovas()).toEqual([
      expect.objectContaining({
        tipo: 'ALERTA_SISTEMA',
        titulo: 'Reserva cancelada',
        mensagem,
        uuid_encomenda: null,
      }),
    ]);

    const enviado = unicoPush();
    expect(enviado.uuid).toBe(fx.b.moradorAtivo.uuid);
    expect(enviado.payload).toEqual({
      title: 'Reserva cancelada',
      body: mensagem,
      data: { tipo: 'ALERTA_SISTEMA' },
    });
  });

  it('Link do aviso só para apps que conhecem Reservas: 1.3.0 e sem versão sem deep_link; 1.5.0 ou acima com deep_link', async () => {
    const uuid = await inserir('2031-03-13', ['08:00', '09:00']);

    await patch(fx.tokens.adminB, `/reservas/${uuid}/cancelar`, {
      motivo: 'Chuva',
    }).expect(200);

    const { dataPorVersao } = unicoPush();
    expect(dataPorVersao('1.3.0')).toEqual({ tipo: 'ALERTA_SISTEMA' });
    expect(dataPorVersao('1.4.8')).toEqual({ tipo: 'ALERTA_SISTEMA' });
    expect(dataPorVersao(null)).toEqual({ tipo: 'ALERTA_SISTEMA' });
    expect(dataPorVersao('1.5.0')).toEqual({
      tipo: 'ALERTA_SISTEMA',
      deep_link: DEEP_LINK,
    });
    expect(dataPorVersao('1.10.0')).toEqual({
      tipo: 'ALERTA_SISTEMA',
      deep_link: DEEP_LINK,
    });
  });

  it('Push indisponível: o cancelamento continua gravado e a notificação in-app existe', async () => {
    push.sendToUser.mockRejectedValue(new Error('FCM fora do ar'));
    const uuid = await inserir('2031-03-14', ['08:00', '09:00']);

    await patch(fx.tokens.adminB, `/reservas/${uuid}/cancelar`, {
      motivo: 'Evento do condomínio',
    }).expect(200);

    expect(await knex('reservas').where({ uuid }).first('status')).toEqual({
      status: 'cancelada',
    });
    expect(await notificacoesNovas()).toHaveLength(1);
    expect(push.sendToUser).toHaveBeenCalledTimes(1);
  });

  it('dia inteiro: a mensagem diz "dia inteiro" no lugar do horário', async () => {
    const uuid = await inserir('2031-04-05', null, { espaco: salaoB });

    await patch(fx.tokens.adminB, `/reservas/${uuid}/cancelar`, {
      motivo: 'Reforma',
    }).expect(200);

    expect((await notificacoesNovas())[0].mensagem).toBe(
      'Sua reserva de Avisos salão em 05/04/2031 (dia inteiro) foi cancelada pela administração. Motivo: Reforma',
    );
  });

  it('Reserva pendente aprovada: o morador que reservou é avisado', async () => {
    const uuid = await inserir('2031-03-15', ['12:00', '13:00'], {
      espaco: churrasqueiraB,
      status: 'pendente',
    });

    await patch(fx.tokens.adminB, `/reservas/${uuid}/aprovar`).expect(200);

    const mensagem =
      'Sua reserva de Avisos churrasqueira em 15/03/2031, das 12:00 às 13:00, foi aprovada.';
    expect(await notificacoesNovas()).toEqual([
      expect.objectContaining({ titulo: 'Reserva aprovada', mensagem }),
    ]);
    expect(unicoPush().payload).toMatchObject({
      title: 'Reserva aprovada',
      body: mensagem,
    });
  });

  it('recusa: o morador é avisado, com o motivo', async () => {
    const uuid = await inserir('2031-03-16', ['12:00', '13:00'], {
      espaco: churrasqueiraB,
      status: 'pendente',
    });

    await patch(fx.tokens.super, `/reservas/${uuid}/recusar`, {
      motivo: 'Lotação',
    }).expect(200);

    const mensagem =
      'Sua reserva de Avisos churrasqueira em 16/03/2031, das 12:00 às 13:00, foi recusada. Motivo: Lotação';
    expect(await notificacoesNovas()).toEqual([
      expect.objectContaining({ titulo: 'Reserva recusada', mensagem }),
    ]);
    expect(unicoPush().payload.body).toBe(mensagem);
  });

  it.each<[string, string, object | undefined]>([
    ['aprovar', '2031-03-09', undefined],
    ['recusar', '2031-03-09', { motivo: 'Fora do prazo' }],
    // Das 09:00 às 10:00 de hoje: terminou agora (10:00).
    ['aprovar', '2031-03-10', undefined],
  ])(
    'Pendente que já passou: %s a de %s responde 400, sem alterar a reserva nem avisar o morador',
    async (acao, data, corpo) => {
      const uuid = await inserir(data, ['09:00', '10:00'], {
        espaco: churrasqueiraB,
        status: 'pendente',
      });

      const res = await patch(
        fx.tokens.adminB,
        `/reservas/${uuid}/${acao}`,
        corpo,
      ).expect(400);

      expect(res.body).toEqual({
        statusCode: 400,
        error: 'Bad Request',
        message:
          'A reserva já terminou e não pode mais ser aprovada ou recusada.',
      });
      expect(
        await knex('reservas')
          .where({ uuid })
          .first('status', 'motivo', 'decidida_por', 'decidida_em'),
      ).toEqual({
        status: 'pendente',
        motivo: null,
        decidida_por: null,
        decidida_em: null,
      });
      expect(await notificacoesNovas()).toEqual([]);
      expect(push.sendToUser).not.toHaveBeenCalled();
    },
  );

  it('o morador que cancela a própria reserva não recebe aviso', async () => {
    const uuid = await inserir('2031-03-17', ['08:00', '09:00']);

    await patch(moradorU1, `/reservas/${uuid}/cancelar`).expect(200);

    expect(await notificacoesNovas()).toEqual([]);
    expect(push.sendToUser).not.toHaveBeenCalled();
  });

  /**
   * Reserva feita pela administração em nome do morador (change
   * `reserva-pela-administracao`, tarefa 3.2, design D7, spec
   * `reservas-de-espacos`, "Aviso ao morador da reserva feita em seu
   * nome"): mesmo canal das decisões, com o título próprio e sem o nome de
   * quem a registrou.
   */
  describe('reserva feita pela administração', () => {
    const reservarEmNome = (data: string, horaInicio: string) =>
      http()
        .post('/reservas/em-nome-de-morador')
        .set('Authorization', `Bearer ${fx.tokens.adminB}`)
        .send({
          uuid_morador: fx.b.moradorAtivo.uuid,
          uuid_espaco: quadraB,
          data,
          hora_inicio: horaInicio,
        });

    it('Aviso da reserva feita em seu nome: notificação "Reserva feita pela administração" com espaço, data e horário, e push com o mesmo texto, sem o nome de quem registrou', async () => {
      await reservarEmNome('2031-03-19', '08:00').expect(201);

      const mensagem =
        'Sua reserva de Avisos quadra em 19/03/2031, das 08:00 às 09:00, foi feita pela administração.';
      expect(await notificacoesNovas()).toEqual([
        expect.objectContaining({
          tipo: 'ALERTA_SISTEMA',
          titulo: 'Reserva feita pela administração',
          mensagem,
          uuid_encomenda: null,
        }),
      ]);
      expect(mensagem).not.toContain(fx.b.admin.nome);

      const enviado = unicoPush();
      expect(enviado.uuid).toBe(fx.b.moradorAtivo.uuid);
      expect(enviado.payload).toEqual({
        title: 'Reserva feita pela administração',
        body: mensagem,
        data: { tipo: 'ALERTA_SISTEMA' },
      });
      expect(enviado.dataPorVersao('1.5.0')).toEqual({
        tipo: 'ALERTA_SISTEMA',
        deep_link: DEEP_LINK,
      });
      expect(enviado.dataPorVersao('1.3.0')).toEqual({
        tipo: 'ALERTA_SISTEMA',
      });
    });

    it('Push indisponível na reserva pela administração: a reserva continua gravada e a notificação in-app existe', async () => {
      push.sendToUser.mockRejectedValue(new Error('FCM fora do ar'));

      const res = await reservarEmNome('2031-03-19', '10:00').expect(201);

      expect(
        await knex('reservas')
          .where({ uuid: (res.body as { uuid: string }).uuid })
          .first('status', 'registrada_por'),
      ).toEqual({ status: 'confirmada', registrada_por: fx.b.admin.uuid });
      expect(await notificacoesNovas()).toHaveLength(1);
      expect(push.sendToUser).toHaveBeenCalledTimes(1);
    });

    it('reserva pela administração recusada (409, bloco ocupado) não avisa ninguém', async () => {
      // O bloco ocupado é deste teste, que não depende dos anteriores.
      await inserir('2031-03-20', ['08:00', '09:00']);

      const res = await reservarEmNome('2031-03-20', '08:00').expect(409);

      expect(res.body).toMatchObject({ codigo: 'HORARIO_OCUPADO' });
      expect(await notificacoesNovas()).toEqual([]);
      expect(push.sendToUser).not.toHaveBeenCalled();
    });
  });

  it('decisão recusada (400) não avisa ninguém', async () => {
    const uuid = await inserir('2031-03-18', ['08:00', '09:00'], {
      status: 'cancelada',
    });

    await patch(fx.tokens.adminB, `/reservas/${uuid}/cancelar`, {
      motivo: 'De novo',
    }).expect(400);

    expect(await notificacoesNovas()).toEqual([]);
    expect(push.sendToUser).not.toHaveBeenCalled();
  });
});
