import { randomUUID } from 'crypto';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { Knex } from 'knex';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { KNEX_CONNECTION } from '../src/database/database.constants';
import { NotificacoesService } from '../src/notificacoes/notificacoes.service';
import { FIREBASE_ADMIN } from '../src/push/firebase-admin.constants';
import { PushService } from '../src/push/push.service';
import {
  criarFixtureDoisCondominios,
  FixtureDoisCondominios,
  inserirEncomendaFixture,
  inserirUsuarioFixture,
  removerFixtureDoisCondominios,
  tokenDoUsuarioFixture,
  UsuarioFixture,
} from './utils/e2e-dois-condominios';

/** Firebase falso: guarda os tokens de cada `sendEachForMulticast`. */
const enviarMulticast = jest.fn((mensagem: { tokens: string[] }) =>
  Promise.resolve({
    successCount: mensagem.tokens.length,
    failureCount: 0,
    responses: mensagem.tokens.map(() => ({ success: true })),
  }),
);
const firebaseFalso = {
  messaging: () => ({ sendEachForMulticast: enviarMulticast }),
};

/**
 * Quanto o teste espera, no máximo, o push de quem deve receber. Fica abaixo do
 * timeout padrão do Jest (5 s) para que uma regressão (ex.: o envio parou de
 * chegar) apareça como o diff da asserção, e não como "Exceeded timeout".
 */
const ESPERA_MAXIMA_DO_PUSH_MS = 2000;

interface Aparelho {
  usuario: UsuarioFixture;
  token: string;
  /** Encomenda de que o usuário é titular (o push vai ao titular). */
  encomenda: string;
}

interface LinhaDoToken {
  uuid: string;
  uuid_usuario: string;
  token: string;
  invalido_em: Date | null;
  deleted_at: Date | null;
  updated_at: Date;
  ultimo_uso_em: Date | null;
}

/**
 * Quem recebe push e de quem é o token do aparelho (spec `push-dispositivos`,
 * change `push-somente-para-usuarios-ativos`, Issue #229 e card #67). O
 * `FIREBASE_ADMIN` é substituído por um falso que registra os tokens enviados;
 * o resto é o app real, com o banco de teste. Os cenários têm o nome da spec.
 *
 * Os avisos que hoje saem por push são os da encomenda ("recebida" e
 * "aguardando retirada", ao titular) e o lembrete diário do cron. Os avisos à
 * portaria (encomenda prevista) e ao admin (novo morador) só gravam
 * notificação no app, sem push: por isso o cenário da portaria e do admin
 * chama o ponto único de envio (`PushService`) direto.
 */
describe('Push só para usuários com acesso ativo e dono do token do aparelho (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let jwtService: JwtService;
  let configService: ConfigService;
  let fx: FixtureDoisCondominios;
  let notificacoesService: NotificacoesService;
  let notificacoesAntes: string[];
  /** Morador ativo da mesma unidade dos alvos: ele sempre recebe. */
  let controle: Aparelho;

  const http = () => request(app.getHttpServer());
  const bearer = (usuario: UsuarioFixture) =>
    `Bearer ${tokenDoUsuarioFixture(jwtService, configService, usuario)}`;
  const ordenados = (...tokens: string[]) => [...tokens].sort();

  /** Token de aparelho com o formato do FCM (tem `:`), único por execução. */
  const novoToken = (rotulo: string) =>
    `e2e-push-${fx.sufixo}-${rotulo}:${randomUUID()}`;

  const novoMorador = (rotulo: string) =>
    inserirUsuarioFixture(knex, fx, {
      perfil: 'morador',
      condominio: fx.condominioA,
      aprovado: true,
      rotulo,
    });

  const novaEncomenda = (
    titular: UsuarioFixture,
    rotulo: string,
    status = 'recebida',
  ) =>
    inserirEncomendaFixture(knex, fx, {
      titular,
      uuidCondominio: fx.condominioA.uuid,
      uuidUnidade: fx.condominioA.unidade.uuid,
      restricao: 'unidade',
      status,
      rotulo,
    });

  /**
   * Como o app registra o token depois do login: `{ token, platform }` (o
   * `app_version` do DTO é opcional e os builds de loja não o enviam).
   */
  const registrarToken = (
    usuario: UsuarioFixture,
    token: string,
    appVersion?: string,
  ) =>
    http()
      .post('/device-tokens')
      .set('Authorization', bearer(usuario))
      .send({
        token,
        platform: 'android',
        ...(appVersion && { app_version: appVersion }),
      });

  /** Como o app remove o token no logout. */
  const removerToken = (usuario: UsuarioFixture, token: string) =>
    http()
      .delete(`/device-tokens/${encodeURIComponent(token)}`)
      .set('Authorization', bearer(usuario));

  const comAparelho = async (
    rotulo: string,
    statusDaEncomenda = 'recebida',
  ): Promise<Aparelho> => {
    const usuario = await novoMorador(rotulo);
    const token = novoToken(rotulo);
    await registrarToken(usuario, token).expect(201);
    const encomenda = await novaEncomenda(usuario, rotulo, statusDaEncomenda);
    return { usuario, token, encomenda };
  };

  const linhaDoToken = (token: string) =>
    knex('device_tokens').where({ token }).first<LinhaDoToken | undefined>();

  // Ações do admin do condomínio A sobre um usuário.
  const comoAdmin = (req: request.Test) =>
    req.set('Authorization', `Bearer ${fx.tokens.adminA}`);
  const revogar = (u: UsuarioFixture) =>
    comoAdmin(http().patch(`/usuarios/${u.uuid}/revoke-user`)).expect(200);
  const aprovar = (u: UsuarioFixture) =>
    comoAdmin(http().patch(`/usuarios/${u.uuid}/aprove-user`)).expect(200);
  const excluir = (u: UsuarioFixture) =>
    comoAdmin(http().delete(`/usuarios/${u.uuid}`)).expect(204);
  const restaurar = (u: UsuarioFixture) =>
    comoAdmin(http().patch(`/usuarios/${u.uuid}/restore`)).expect(204);

  /** A portaria do seed passa a encomenda para "aguardando retirada": push ao titular. */
  const passarParaAguardandoRetirada = (encomenda: string) =>
    http()
      .patch(`/encomendas/${encomenda}/update-status`)
      .set('Authorization', `Bearer ${fx.tokens.portariaA}`)
      .send({ status: 'aguardando retirada' })
      .expect(200);

  /**
   * O push sai depois do commit, fora da requisição. Espera chegarem os tokens
   * que devem receber (até `ESPERA_MAXIMA_DO_PUSH_MS`) e dá uma folga para um
   * envio indevido aparecer; devolve todos os tokens que o Firebase recebeu,
   * ordenados.
   */
  async function tokensEnviados(devemReceber: string[]): Promise<string[]> {
    const enviados = () =>
      enviarMulticast.mock.calls.flatMap(([mensagem]) => mensagem.tokens);
    const limite = Date.now() + ESPERA_MAXIMA_DO_PUSH_MS;
    while (
      !devemReceber.every((token) => enviados().includes(token)) &&
      Date.now() < limite
    ) {
      await new Promise((r) => setTimeout(r, 25));
    }
    await new Promise((r) => setTimeout(r, 150));
    return enviados().sort();
  }

  /**
   * Passa cada encomenda para "aguardando retirada", junto com a do morador de
   * controle, e devolve os tokens que o Firebase recebeu (ordenados).
   * `devemReceber` são os tokens que se espera ver chegar além do de controle:
   * o teste espera por eles antes de conferir quem não recebeu.
   */
  async function tokensDepoisDoAviso(
    encomendas: string[],
    devemReceber: string[] = [],
  ): Promise<string[]> {
    enviarMulticast.mockClear();
    for (const encomenda of [...encomendas, controle.encomenda]) {
      await passarParaAguardandoRetirada(encomenda);
    }
    return tokensEnviados([...devemReceber, controle.token]);
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(FIREBASE_ADMIN)
      .useValue(firebaseFalso)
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
    notificacoesService = app.get(NotificacoesService);
    notificacoesAntes = await knex('notificacoes').pluck('uuid');

    fx = await criarFixtureDoisCondominios(knex, jwtService, configService);
    controle = await comAparelho('controle', 'aguardando retirada');
  });

  afterAll(async () => {
    // O cron gera lembretes para toda encomenda aguardando retirada da base,
    // inclusive de outros arquivos: apaga os criados aqui.
    await knex('notificacoes')
      .where({ created_by: 'system@cron' })
      .whereNotIn('uuid', notificacoesAntes)
      .del();
    // `fx` fica indefinido se a criação falhou (ela já desfaz o que inseriu).
    // A fixture também remove os `device_tokens` dos usuários que criou.
    if (fx) {
      await removerFixtureDoisCondominios(knex, fx);
    }
    await app.close();
    await knex.destroy();
  });

  beforeEach(() => {
    enviarMulticast.mockClear();
  });

  describe('Push só é entregue a usuários com acesso ativo (#229)', () => {
    it('Morador revogado não recebe push de encomenda da unidade, e o outro morador ativo da unidade continua recebendo', async () => {
      const revogado = await comAparelho('revogado');
      const antes = await linhaDoToken(revogado.token);

      await revogar(revogado.usuario);

      expect(await tokensDepoisDoAviso([revogado.encomenda])).toEqual([
        controle.token,
      ]);
      // Revogar não apaga nem invalida o token do usuário.
      expect(await linhaDoToken(revogado.token)).toEqual(antes);
    });

    it('Usuário ativo continua recebendo: o push vai ao token dele, como antes', async () => {
      const ativo = await comAparelho('ativo');

      expect(
        await tokensDepoisDoAviso([ativo.encomenda], [ativo.token]),
      ).toEqual(ordenados(ativo.token, controle.token));
    });

    it('Morador reaprovado volta a receber no mesmo token, sem novo POST /device-tokens', async () => {
      const alvo = await comAparelho('reaprovado');
      const antes = await linhaDoToken(alvo.token);

      await revogar(alvo.usuario);
      expect(await tokensDepoisDoAviso([alvo.encomenda])).toEqual([
        controle.token,
      ]);

      await aprovar(alvo.usuario);
      expect(await tokensDepoisDoAviso([alvo.encomenda], [alvo.token])).toEqual(
        ordenados(alvo.token, controle.token),
      );
      // O token é o mesmo registro de antes: ninguém o registrou de novo.
      expect(await linhaDoToken(alvo.token)).toEqual(antes);
    });

    it('Usuário excluído não recebe push', async () => {
      const excluido = await comAparelho('excluido');
      const antes = await linhaDoToken(excluido.token);

      await excluir(excluido.usuario);

      expect(await tokensDepoisDoAviso([excluido.encomenda])).toEqual([
        controle.token,
      ]);
      // Excluir não apaga nem invalida o token do usuário.
      expect(await linhaDoToken(excluido.token)).toEqual(antes);
    });

    it('Usuário excluído e restaurado volta a receber no mesmo token', async () => {
      const alvo = await comAparelho('restaurado');
      const antes = await linhaDoToken(alvo.token);

      await excluir(alvo.usuario);
      expect(await tokensDepoisDoAviso([alvo.encomenda])).toEqual([
        controle.token,
      ]);

      await restaurar(alvo.usuario);
      expect(await tokensDepoisDoAviso([alvo.encomenda], [alvo.token])).toEqual(
        ordenados(alvo.token, controle.token),
      );
      expect(await linhaDoToken(alvo.token)).toEqual(antes);
    });

    it('Usuário revogado e excluído só volta a receber depois de restaurado e aprovado', async () => {
      const alvo = await comAparelho('restauradoaprovado');

      await revogar(alvo.usuario);
      await excluir(alvo.usuario);
      await restaurar(alvo.usuario);
      // Restaurado, mas ainda sem aprovação: continua sem push.
      expect(await tokensDepoisDoAviso([alvo.encomenda])).toEqual([
        controle.token,
      ]);

      await aprovar(alvo.usuario);
      expect(await tokensDepoisDoAviso([alvo.encomenda], [alvo.token])).toEqual(
        ordenados(alvo.token, controle.token),
      );
    });

    it('Lembrete diário (cron): não envia ao revogado nem ao excluído, e o morador ativo recebe', async () => {
      const revogado = await comAparelho('cronrevogado', 'aguardando retirada');
      const excluido = await comAparelho('cronexcluido', 'aguardando retirada');
      await revogar(revogado.usuario);
      await excluir(excluido.usuario);

      await notificacoesService.criarLembretesDiariosPendenciasRetirada();

      const enviados = enviarMulticast.mock.calls.flatMap(
        ([mensagem]) => mensagem.tokens,
      );
      expect(enviados).toContain(controle.token);
      expect(enviados).not.toContain(revogado.token);
      expect(enviados).not.toContain(excluido.token);
    });

    it('Portaria e admin com acesso ativo continuam recebendo push; os revogados, não', async () => {
      const funcionario = async (
        perfil: 'portaria' | 'admin',
        aprovado: boolean,
      ) => {
        const usuario = await inserirUsuarioFixture(knex, fx, {
          perfil,
          condominio: fx.condominioA,
          aprovado,
          rotulo: `${perfil}${aprovado ? 'ativo' : 'revogado'}`,
        });
        const token = novoToken(`${perfil}${aprovado ? 'ativo' : 'revogado'}`);
        if (aprovado) {
          await registrarToken(usuario, token).expect(201);
        } else {
          // Revogado desde a criação não consegue entrar para registrar.
          await knex('device_tokens').insert({
            uuid: randomUUID(),
            uuid_usuario: usuario.uuid,
            token,
            platform: 'android',
            created_by: 'e2e-fixture',
            updated_by: 'e2e-fixture',
          });
        }
        return { usuario, token };
      };
      const portariaAtiva = await funcionario('portaria', true);
      const adminAtivo = await funcionario('admin', true);
      const portariaRevogada = await funcionario('portaria', false);
      const adminRevogado = await funcionario('admin', false);

      await app
        .get(PushService)
        .sendToUsers(
          [
            portariaAtiva.usuario.uuid,
            adminAtivo.usuario.uuid,
            portariaRevogada.usuario.uuid,
            adminRevogado.usuario.uuid,
          ],
          { title: 'Aviso da portaria', body: 'Aviso e2e do push.' },
        );

      expect(
        enviarMulticast.mock.calls
          .flatMap(([mensagem]) => mensagem.tokens)
          .sort(),
      ).toEqual(ordenados(portariaAtiva.token, adminAtivo.token));
    });
  });

  describe('O token pertence ao último usuário que o registrou (#67)', () => {
    /** `Logger.warn`: token que o dono anterior ainda tinha ativo. */
    let avisos: jest.SpyInstance;
    /** `Logger.log`: token que o dono anterior já tinha removido ou que era inválido. */
    let informacoes: jest.SpyInstance;

    beforeEach(() => {
      avisos = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      informacoes = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);
    });

    afterEach(() => {
      avisos.mockRestore();
      informacoes.mockRestore();
    });

    /** Mensagens do spy que citam o texto (ex.: o uuid de um usuário). */
    const mensagensCom = (spy: jest.SpyInstance, texto: string) =>
      spy.mock.calls
        .map(([mensagem]) => String(mensagem))
        .filter((mensagem) => mensagem.includes(texto));

    it('Aparelho compartilhado troca de usuário: o registro do novo dono responde como um registro novo, e os avisos do dono anterior deixam de ir ao aparelho', async () => {
      const donoAnterior = await novoMorador('donoanterior');
      const novoDono = await novoMorador('novodono');
      const encomendaDoAnterior = await novaEncomenda(
        donoAnterior,
        'donoanterior',
      );
      const encomendaDoNovo = await novaEncomenda(novoDono, 'novodono');
      const token = novoToken('compartilhado');

      const registroNovo = await registrarToken(
        await novoMorador('registronovo'),
        novoToken('registronovo'),
      );
      const primeiro = await registrarToken(donoAnterior, token);
      const segundo = await registrarToken(novoDono, token);

      // Mesmo status e mesmo formato de um registro novo.
      expect(registroNovo.status).toBe(201);
      expect(primeiro.status).toBe(201);
      expect(segundo.status).toBe(201);
      expect(Object.keys(segundo.body as object).sort()).toEqual(
        Object.keys(registroNovo.body as object).sort(),
      );
      expect(segundo.body).toMatchObject({
        uuid: (primeiro.body as { uuid: string }).uuid,
        uuid_usuario: novoDono.uuid,
        token,
        platform: 'android',
      });
      expect(await knex('device_tokens').where({ token })).toHaveLength(1);

      // O aviso do dono anterior não vai mais ao aparelho; o do novo dono, sim.
      expect(await tokensDepoisDoAviso([encomendaDoAnterior])).toEqual([
        controle.token,
      ]);
      expect(await tokensDepoisDoAviso([encomendaDoNovo], [token])).toEqual(
        ordenados(token, controle.token),
      );
    });

    it.each([
      ['ativo', 'warn', 'ativo', 'ativo'],
      ['removido no logout do dono anterior', 'log', 'removido', 'removido'],
      ['marcado como inválido pelo FCM', 'log', 'inválido', 'invalido'],
    ])(
      'Reatribuição de token %s fica no log em nível %s, com o estado anterior "%s", os dois usuários e sem o token completo',
      async (_descricao, nivel, estado, slug) => {
        const donoAnterior = await novoMorador(`log${slug}donoanterior`);
        const novoDono = await novoMorador(`log${slug}novodono`);
        const token = novoToken(`logreatribuicao${slug}`);

        const primeiro = await registrarToken(donoAnterior, token).expect(201);
        if (estado === 'removido') {
          await removerToken(donoAnterior, token).expect(204);
        } else if (estado === 'inválido') {
          // Como o `PushService` marca um token que o FCM recusou.
          await knex('device_tokens')
            .where({ token })
            .update({ invalido_em: new Date() });
        }
        expect(mensagensCom(avisos, donoAnterior.uuid)).toEqual([]);
        expect(mensagensCom(informacoes, donoAnterior.uuid)).toEqual([]);

        await registrarToken(novoDono, token).expect(201);

        const uuidDoToken = (primeiro.body as { uuid: string }).uuid;
        const noNivel = mensagensCom(
          nivel === 'warn' ? avisos : informacoes,
          uuidDoToken,
        );
        const noOutroNivel = mensagensCom(
          nivel === 'warn' ? informacoes : avisos,
          uuidDoToken,
        );
        expect(noOutroNivel).toEqual([]);
        expect(noNivel).toHaveLength(1);
        expect(noNivel[0]).toContain(`estado anterior: ${estado}`);
        expect(noNivel[0]).toContain(donoAnterior.uuid);
        expect(noNivel[0]).toContain(novoDono.uuid);
        expect(noNivel[0]).not.toContain(token);
        expect(noNivel[0]).not.toContain(donoAnterior.email);
        expect(noNivel[0]).not.toContain(novoDono.email);
      },
    );

    it('Registro novo e re-registro pelo mesmo usuário não geram registro no log', async () => {
      const usuario = await novoMorador('semlog');
      const token = novoToken('semlog');

      await registrarToken(usuario, token).expect(201);
      await registrarToken(usuario, token, '1.4.4').expect(201);

      expect(mensagensCom(avisos, usuario.uuid)).toEqual([]);
      expect(mensagensCom(informacoes, usuario.uuid)).toEqual([]);
      expect(await knex('device_tokens').where({ token })).toHaveLength(1);
    });

    it('O dono anterior não remove o token que já passou para o novo dono', async () => {
      const donoAnterior = await novoMorador('removedonoanterior');
      const novoDono = await novoMorador('removenovodono');
      const encomendaDoNovo = await novaEncomenda(novoDono, 'removenovodono');
      const token = novoToken('removepassado');
      await registrarToken(donoAnterior, token).expect(201);
      await registrarToken(novoDono, token).expect(201);

      // O logout tardio do dono anterior não pode derrubar o aparelho do novo.
      const res = await removerToken(donoAnterior, token);

      expect(res.status).toBe(404);
      expect(await linhaDoToken(token)).toMatchObject({
        uuid_usuario: novoDono.uuid,
        deleted_at: null,
      });
      expect(await tokensDepoisDoAviso([encomendaDoNovo], [token])).toEqual(
        ordenados(token, controle.token),
      );
    });
  });

  describe('Remoção do token só pelo dono', () => {
    it('Usuário tenta remover token de outro: 404 e o token do dono continua ativo', async () => {
      const dono = await comAparelho('donoalvo');
      const intruso = await novoMorador('intruso');

      const res = await removerToken(intruso, dono.token);

      expect(res.status).toBe(404);
      expect((res.body as { message: string }).message).toBe(
        'Device token não encontrado.',
      );
      expect(await linhaDoToken(dono.token)).toMatchObject({
        uuid_usuario: dono.usuario.uuid,
        invalido_em: null,
        deleted_at: null,
      });
      expect(await tokensDepoisDoAviso([dono.encomenda], [dono.token])).toEqual(
        ordenados(dono.token, controle.token),
      );
    });

    it('Logout remove o próprio token: 204 e o aparelho deixa de receber push', async () => {
      const dono = await comAparelho('logout');

      const res = await removerToken(dono.usuario, dono.token);

      expect(res.status).toBe(204);
      expect(res.body).toEqual({});
      expect((await linhaDoToken(dono.token))?.deleted_at).not.toBeNull();
      expect(await tokensDepoisDoAviso([dono.encomenda])).toEqual([
        controle.token,
      ]);
    });
  });
});
