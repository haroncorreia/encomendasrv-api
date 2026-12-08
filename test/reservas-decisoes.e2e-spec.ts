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

/** 10:00 de 10/03/2031 em Rio Branco (UTC-5). */
const AGORA = new Date('2031-03-10T15:00:00Z');

const MENSAGEM_403_PERFIL =
  'Recurso não permitido para o seu perfil de usuário.';
const MENSAGEM_403_OUTRO_CONDOMINIO =
  'Seu perfil não possui permissão para acessar reservas de outro condomínio.';
const MENSAGEM_403_SO_O_AUTOR = 'Só quem fez a reserva pode cancelá-la.';
const MENSAGEM_400_MOTIVO_CANCELAMENTO = 'Informe o motivo do cancelamento.';
const MENSAGEM_400_MOTIVO_RECUSA = 'Informe o motivo da recusa.';

/**
 * Cancelar, aprovar e recusar reservas (change `reservas-de-espacos`, tarefa
 * 3.7, specs `reservas-de-espacos` e `isolamento-multitenant-reservas`), com
 * o relógio fixo em 10/03/2031 10:00 no fuso do condomínio.
 */
describe('Reservas: cancelar, aprovar e recusar (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let fx: FixtureDoisCondominios;
  const registro = novoRegistroReservas();
  const fotos: FotoModuloReservas[] = [];

  let moradorU1: string;
  let moradorU1b: string;
  let moradorU2: string;
  let usuarioU2: UsuarioFixture;
  let quadraB: string;
  let churrasqueiraB: string;
  let quadraA: string;

  const http = () => request(app.getHttpServer());
  const patch = (token: string, url: string, corpo?: object) => {
    const req = http().patch(url).set('Authorization', `Bearer ${token}`);
    return corpo ? req.send(corpo) : req;
  };
  const cancelar = (token: string, uuid: string, corpo?: object) =>
    patch(token, `/reservas/${uuid}/cancelar`, corpo);
  const aprovar = (token: string, uuid: string) =>
    patch(token, `/reservas/${uuid}/aprovar`);
  const recusar = (token: string, uuid: string, corpo?: object) =>
    patch(token, `/reservas/${uuid}/recusar`, corpo);
  const reservar = (token: string, corpo: object) =>
    http()
      .post('/reservas')
      .set('Authorization', `Bearer ${token}`)
      .send(corpo);

  const linha = (uuid: string) => knex('reservas').where({ uuid }).first();

  /** Reserva inserida direto no banco, na unidade 1 por padrão. */
  const inserir = (
    data: string,
    horas: [string, string] | null,
    extra: {
      espaco?: string;
      unidade?: string;
      usuario?: string;
      status?: string;
    } = {},
  ) =>
    inserirReservaE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      uuidEspaco: extra.espaco ?? quadraB,
      uuidUnidade: extra.unidade ?? fx.condominioB.unidade.uuid,
      uuidUsuario: extra.usuario ?? fx.b.moradorAtivo.uuid,
      data,
      horaInicio: horas?.[0] ?? null,
      horaFim: horas?.[1] ?? null,
      status: extra.status,
    });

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

    const token = (usuario: UsuarioFixture) =>
      tokenDoUsuarioFixture(jwtService, configService, usuario);
    moradorU1 = token(fx.b.moradorAtivo);
    moradorU1b = token(
      await inserirUsuarioFixture(knex, fx, {
        perfil: 'morador',
        condominio: fx.condominioB,
        aprovado: true,
        rotulo: 'decisaoU1b',
      }),
    );
    usuarioU2 = await inserirUsuarioFixture(knex, fx, {
      perfil: 'morador',
      condominio: fx.condominioB,
      aprovado: true,
      rotulo: 'decisaoU2',
    });
    await knex('usuarios')
      .where({ uuid: usuarioU2.uuid })
      .update({ uuid_unidade: fx.condominioB.outraUnidade.uuid });
    moradorU2 = token(usuarioU2);

    quadraB = await inserirEspacoE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      nome: 'Decisão quadra',
      limite_valor: 24,
    });
    churrasqueiraB = await inserirEspacoE2E(knex, registro, {
      uuidCondominio: fx.condominioB.uuid,
      nome: 'Decisão churrasqueira',
      requer_aprovacao: true,
      limite_valor: 24,
    });
    quadraA = await inserirEspacoE2E(knex, registro, {
      uuidCondominio: fx.condominioA.uuid,
      nome: 'Decisão quadra do A',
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

  describe('PATCH /reservas/:id/cancelar pelo morador', () => {
    it('Morador cancela a própria reserva: cancelada, com auditoria, e o bloco volta a ficar livre', async () => {
      const criada = await reservar(moradorU1, {
        uuid_espaco: quadraB,
        data: '2031-03-11',
        hora_inicio: '08:00',
      }).expect(201);
      const uuid = criada.body.uuid as string;

      const res = await cancelar(moradorU1, uuid).expect(200);

      expect(res.body).toMatchObject({
        uuid,
        status: 'cancelada',
        motivo: null,
        minha: true,
        pode_cancelar: false,
      });
      expect(res.body.cancelada_em).toEqual(expect.any(String));
      expect(await linha(uuid)).toMatchObject({
        status: 'cancelada',
        cancelada_por: fx.b.moradorAtivo.uuid,
        updated_by: fx.b.moradorAtivo.email,
      });
      expect(
        await knex('auditoria')
          .where('description', 'like', `%${uuid}%`)
          .where('method', 'PATCH')
          .pluck('user_mail'),
      ).toEqual([fx.b.moradorAtivo.email]);

      await reservar(moradorU2, {
        uuid_espaco: quadraB,
        data: '2031-03-11',
        hora_inicio: '08:00',
      }).expect(201);
    });

    it('o morador pode informar um motivo', async () => {
      const uuid = await inserir('2031-03-11', ['12:00', '13:00']);

      const res = await cancelar(moradorU1, uuid, {
        motivo: ' Viagem ',
      }).expect(200);
      expect(res.body.motivo).toBe('Viagem');
    });

    it('Outro morador da mesma unidade: 403 sem alterar nada', async () => {
      const uuid = await inserir('2031-03-12', ['08:00', '09:00']);

      const res = await cancelar(moradorU1b, uuid).expect(403);

      expect(res.body.message).toBe(MENSAGEM_403_SO_O_AUTOR);
      expect(await linha(uuid)).toMatchObject({ status: 'confirmada' });
    });

    it('Reserva que já começou: 400 sem alterar nada', async () => {
      const uuid = await inserir('2031-03-10', ['10:00', '11:00']);

      const res = await cancelar(moradorU1, uuid).expect(400);

      expect(res.body.message).toBe(
        'A reserva já começou e não pode mais ser cancelada pelo morador.',
      );
      expect(await linha(uuid)).toMatchObject({ status: 'confirmada' });
    });

    it('reserva já cancelada: 400', async () => {
      const uuid = await inserir('2031-03-12', ['10:00', '11:00'], {
        status: 'cancelada',
      });

      const res = await cancelar(moradorU1, uuid).expect(400);
      expect(res.body.message).toBe(
        'Só reservas pendentes ou confirmadas podem ser canceladas.',
      );
    });

    it('morador que mudou de unidade não cancela a reserva da unidade antiga: 403', async () => {
      const uuid = await inserir('2031-03-13', ['08:00', '09:00'], {
        unidade: fx.condominioB.outraUnidade.uuid,
      });

      const res = await cancelar(moradorU1, uuid).expect(403);
      expect(res.body.message).toBe(
        'A reserva é da sua unidade anterior. Peça o cancelamento à administração.',
      );
    });

    it('morador de outro condomínio: 403', async () => {
      const uuid = await inserir('2031-03-14', ['08:00', '09:00']);

      const res = await cancelar(fx.tokens.moradorA, uuid).expect(403);
      expect(res.body.message).toBe(MENSAGEM_403_OUTRO_CONDOMINIO);
    });
  });

  describe('PATCH /reservas/:id/cancelar pelo admin e pelo super', () => {
    it('Admin cancela por evento do condomínio: cancelada, com o admin e o motivo registrados', async () => {
      const uuid = await inserir('2031-03-15', ['08:00', '09:00'], {
        unidade: fx.condominioB.outraUnidade.uuid,
        usuario: usuarioU2.uuid,
      });

      const res = await cancelar(fx.tokens.adminB, uuid, {
        motivo: 'Evento do condomínio',
      }).expect(200);

      expect(res.body).toMatchObject({
        uuid,
        status: 'cancelada',
        motivo: 'Evento do condomínio',
        cancelada_por: { uuid: fx.b.admin.uuid, nome: fx.b.admin.nome },
        reservado_por: { uuid: usuarioU2.uuid, situacao: 'ativo' },
      });
      expect(await linha(uuid)).toMatchObject({
        status: 'cancelada',
        motivo: 'Evento do condomínio',
        cancelada_por: fx.b.admin.uuid,
      });
      expect(
        await knex('auditoria')
          .where('description', 'like', `%${uuid}%`)
          .pluck('description'),
      ).toEqual([
        `Reserva cancelada: motivo "Evento do condomínio". (uuid: ${uuid})`,
      ]);
    });

    it.each([
      ['sem corpo', undefined],
      ['motivo vazio', { motivo: '   ' }],
    ])(
      'Admin sem motivo (%s): 400 sem alterar nada',
      async (_rotulo, corpo) => {
        const uuid = await inserir('2031-03-16', ['08:00', '09:00']);

        const res = await cancelar(fx.tokens.adminB, uuid, corpo).expect(400);

        expect([res.body.message].flat()).toEqual([
          MENSAGEM_400_MOTIVO_CANCELAMENTO,
        ]);
        expect(await linha(uuid)).toMatchObject({ status: 'confirmada' });
      },
    );

    it('motivo longo: 400', async () => {
      const uuid = await inserir('2031-03-16', ['10:00', '11:00']);

      const res = await cancelar(fx.tokens.adminB, uuid, {
        motivo: 'x'.repeat(256),
      }).expect(400);
      expect([res.body.message].flat()).toEqual([
        'O motivo deve ter até 255 caracteres.',
      ]);
    });

    it('o admin cancela a reserva em andamento, mas não a que já terminou', async () => {
      const emAndamento = await inserir('2031-03-10', ['09:30', '10:30']);
      const terminada = await inserir('2031-03-10', ['08:00', '09:00']);

      await cancelar(fx.tokens.adminB, emAndamento, {
        motivo: 'Chuva',
      }).expect(200);
      const res = await cancelar(fx.tokens.adminB, terminada, {
        motivo: 'Chuva',
      }).expect(400);

      expect(res.body.message).toBe(
        'A reserva já terminou e não pode mais ser cancelada.',
      );
      expect(await linha(terminada)).toMatchObject({ status: 'confirmada' });
    });

    it('admin de outro condomínio: 403 sem alterar nada', async () => {
      const uuid = await inserir('2031-03-17', ['08:00', '09:00']);

      const res = await cancelar(fx.tokens.adminA, uuid, {
        motivo: 'Outro condomínio',
      }).expect(403);

      expect(res.body.message).toBe(MENSAGEM_403_OUTRO_CONDOMINIO);
      expect(await linha(uuid)).toMatchObject({ status: 'confirmada' });
    });

    it('super cancela com motivo; para o admin, quem cancelou aparece como Plataforma', async () => {
      const uuid = await inserir('2031-03-18', ['08:00', '09:00']);

      const res = await cancelar(fx.tokens.super, uuid, {
        motivo: 'Pela plataforma',
      }).expect(200);
      expect(res.body.status).toBe('cancelada');

      const agenda = await http()
        .get('/reservas?de=2031-03-18&ate=2031-03-18')
        .set('Authorization', `Bearer ${fx.tokens.adminB}`)
        .expect(200);
      const item = (
        agenda.body.data as Array<{
          uuid: string;
          cancelada_por: { nome: string };
        }>
      ).find((i) => i.uuid === uuid)!;
      expect(item.cancelada_por.nome).toBe('Plataforma');
    });

    it('Morador revogado com reserva futura: continua confirmada; outro morador da unidade não cancela, o admin cancela', async () => {
      const uuid = await inserir('2031-03-30', ['08:00', '09:00'], {
        usuario: fx.b.moradorRevogado.uuid,
      });

      await cancelar(moradorU1, uuid).expect(403);
      expect(await linha(uuid)).toMatchObject({ status: 'confirmada' });

      const res = await cancelar(fx.tokens.adminB, uuid, {
        motivo: 'Morador revogado',
      }).expect(200);
      expect(res.body.reservado_por).toMatchObject({ situacao: 'revogado' });
    });

    it('portaria: 403', async () => {
      const uuid = await inserir('2031-03-19', ['08:00', '09:00']);

      const res = await cancelar(fx.tokens.portariaB, uuid, {
        motivo: 'Portaria',
      }).expect(403);
      expect(res.body.message).toBe(MENSAGEM_403_PERFIL);
    });

    it('reserva inexistente: 404', async () => {
      await cancelar(fx.tokens.adminB, '00000000-0000-4000-8000-000000000000', {
        motivo: 'Inexistente',
      }).expect(404);
    });
  });

  describe('PATCH /reservas/:id/aprovar e /recusar', () => {
    it('Reserva pendente aprovada: passa a confirmada, com quem decidiu', async () => {
      const criada = await reservar(moradorU1, {
        uuid_espaco: churrasqueiraB,
        data: '2031-03-12',
        hora_inicio: '12:00',
      }).expect(201);
      const uuid = criada.body.uuid as string;
      expect(criada.body.status).toBe('pendente');

      const res = await aprovar(fx.tokens.adminB, uuid).expect(200);

      expect(res.body).toMatchObject({
        uuid,
        status: 'confirmada',
        decidida_por: { uuid: fx.b.admin.uuid, nome: fx.b.admin.nome },
      });
      expect(res.body.decidida_em).toEqual(expect.any(String));
      expect(await linha(uuid)).toMatchObject({
        status: 'confirmada',
        decidida_por: fx.b.admin.uuid,
      });
      expect(
        await knex('auditoria')
          .where('description', 'like', `%${uuid}%`)
          .where('method', 'PATCH')
          .pluck('description'),
      ).toEqual([`Reserva aprovada. (uuid: ${uuid})`]);

      const denovo = await aprovar(fx.tokens.adminB, uuid).expect(400);
      expect(denovo.body.message).toBe(
        'Só reservas pendentes podem ser aprovadas ou recusadas.',
      );
    });

    it('Recusar sem motivo: 400 sem alterar a reserva', async () => {
      const uuid = await inserir('2031-03-13', ['12:00', '13:00'], {
        espaco: churrasqueiraB,
        status: 'pendente',
      });

      const res = await recusar(fx.tokens.adminB, uuid).expect(400);

      expect([res.body.message].flat()).toEqual([MENSAGEM_400_MOTIVO_RECUSA]);
      expect(await linha(uuid)).toMatchObject({ status: 'pendente' });
    });

    it('recusar libera o bloco', async () => {
      const pedido = {
        uuid_espaco: churrasqueiraB,
        data: '2031-03-14',
        hora_inicio: '12:00',
      };
      const criada = await reservar(moradorU2, pedido).expect(201);
      const uuid = criada.body.uuid as string;
      await reservar(moradorU1, pedido).expect(409);

      const res = await recusar(fx.tokens.adminB, uuid, {
        motivo: 'Manutenção da churrasqueira',
      }).expect(200);

      expect(res.body).toMatchObject({
        status: 'recusada',
        motivo: 'Manutenção da churrasqueira',
        decidida_por: { uuid: fx.b.admin.uuid },
      });
      expect(
        await knex('auditoria')
          .where('description', 'like', `%${uuid}%`)
          .where('method', 'PATCH')
          .pluck('description'),
      ).toEqual([
        `Reserva recusada: motivo "Manutenção da churrasqueira". (uuid: ${uuid})`,
      ]);
      await reservar(moradorU1, pedido).expect(201);
    });

    it('confirmada não se aprova nem se recusa: 400', async () => {
      const uuid = await inserir('2031-03-15', ['12:00', '13:00'], {
        espaco: churrasqueiraB,
      });

      await aprovar(fx.tokens.adminB, uuid).expect(400);
      await recusar(fx.tokens.adminB, uuid, { motivo: 'Não' }).expect(400);
    });

    it('admin de outro condomínio: 403 sem alterar nada', async () => {
      const uuid = await inserir('2031-03-16', ['12:00', '13:00'], {
        espaco: churrasqueiraB,
        status: 'pendente',
      });

      await aprovar(fx.tokens.adminA, uuid).expect(403);
      await recusar(fx.tokens.adminA, uuid, { motivo: 'Outro' }).expect(403);
      expect(await linha(uuid)).toMatchObject({ status: 'pendente' });
    });

    it('super aprova', async () => {
      const uuid = await inserir('2031-03-17', ['12:00', '13:00'], {
        espaco: churrasqueiraB,
        status: 'pendente',
      });

      const res = await aprovar(fx.tokens.super, uuid).expect(200);
      expect(res.body.status).toBe('confirmada');
    });

    it.each<[string, () => string]>([
      ['morador', () => moradorU1],
      ['portaria', () => fx.tokens.portariaB],
    ])('%s: 403', async (_rotulo, token) => {
      const uuid = await inserir('2031-03-18', ['12:00', '13:00'], {
        espaco: churrasqueiraB,
        status: 'pendente',
      });

      await aprovar(token(), uuid).expect(403);
      await recusar(token(), uuid, { motivo: 'Perfil' }).expect(403);
    });
  });

  it('espaço do outro condomínio não interfere: reserva do A é invisível ao admin do B', async () => {
    const unidadeA = await knex('usuarios')
      .where({ uuid: fx.a.morador.uuid })
      .first('uuid_unidade');
    const uuid = await inserirReservaE2E(knex, registro, {
      uuidCondominio: fx.condominioA.uuid,
      uuidEspaco: quadraA,
      uuidUnidade: unidadeA.uuid_unidade,
      uuidUsuario: fx.a.morador.uuid,
      data: '2031-03-20',
      horaInicio: '08:00',
      horaFim: '09:00',
    });

    await cancelar(fx.tokens.adminB, uuid, { motivo: 'Outro' }).expect(403);
  });

  it('Módulo desligado: 403 MODULO_INATIVO', async () => {
    const uuid = await inserir('2031-03-21', ['08:00', '09:00']);
    await definirModuloReservas(knex, fx.condominioB.uuid, false);
    try {
      const res = await cancelar(moradorU1, uuid).expect(403);
      expect(res.body.codigo).toBe('MODULO_INATIVO');
    } finally {
      await definirModuloReservas(knex, fx.condominioB.uuid, true);
    }
  });

  it('limpeza da fixture: saem as reservas canceladas ou decididas por usuário criado pela fixture, mesmo feitas por quem não é dela e fora do B', async () => {
    const outra = await criarFixtureDoisCondominios(
      knex,
      app.get(JwtService),
      app.get(ConfigService),
    );
    const adminDaOutra = await inserirUsuarioFixture(knex, outra, {
      perfil: 'admin',
      condominio: outra.condominioA,
      aprovado: true,
      rotulo: 'limpezaAdmA',
    });
    const { uuid_unidade: unidadeA } = await knex('usuarios')
      .where({ uuid: fx.a.morador.uuid })
      .first('uuid_unidade');
    // No condomínio A, feitas pelo morador do seed (fora das duas fixtures).
    const base = {
      uuid_condominio: fx.condominioA.uuid,
      uuid_espaco: quadraA,
      uuid_unidade: unidadeA,
      uuid_usuario: fx.a.morador.uuid,
      hora_inicio: '08:00',
      hora_fim: '09:00',
      created_by: 'e2e-decisoes',
      updated_by: 'e2e-decisoes',
    };
    const cancelada = randomUUID();
    const decidida = randomUUID();
    await knex('reservas').insert([
      {
        ...base,
        uuid: cancelada,
        data: '2031-03-25',
        status: 'cancelada',
        motivo: 'Limpeza da fixture',
        cancelada_por: adminDaOutra.uuid,
        cancelada_em: new Date(),
      },
      {
        ...base,
        uuid: decidida,
        data: '2031-03-26',
        status: 'confirmada',
        decidida_por: adminDaOutra.uuid,
        decidida_em: new Date(),
      },
    ]);

    await expect(
      removerFixtureDoisCondominios(knex, outra),
    ).resolves.toBeUndefined();
    expect(
      await knex('reservas')
        .whereIn('uuid', [cancelada, decidida])
        .pluck('uuid'),
    ).toEqual([]);
    expect(
      await knex('usuarios').where({ uuid: adminDaOutra.uuid }).pluck('uuid'),
    ).toEqual([]);
  });
});
