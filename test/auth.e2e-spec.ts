import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { Knex } from 'knex';
import { AppModule } from '../src/app.module';
import { KNEX_CONNECTION } from '../src/database/database.constants';
import { EmailService } from '../src/email/email.service';
import {
  assinarAccessToken,
  criarUsuarioPrivilegiado,
  criarUsuarioPrivilegiadoComToken,
  obterTokenSuperE2E,
  type UsuarioPrivilegiadoPayload,
} from './utils/e2e-usuarios';

const BASE_URL = '/authenticate';
const SEEDED_SUPER_EMAIL = 'admin@cfrecantoverde.com.br';

const RUN_ID = `${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-8);
const BASE_CELULAR = `11${String(
  Math.floor(Math.random() * 1_000_000_000),
).padStart(9, '0')}`;
const MORADOR_CELULAR = `${BASE_CELULAR.slice(0, 10)}${
  (Number(BASE_CELULAR[10]) + 1) % 10
}`;

const SEED_UNIDADE = '0303';

const usuarioBase: UsuarioPrivilegiadoPayload = {
  nome: 'Auth Test User',
  email: `auth.test.${RUN_ID}@teste.com`,
  celular: BASE_CELULAR,
  cpf_cnpj: BASE_CELULAR,
  senha: 'Senha@123',
  perfil: 'admin',
  unidade: SEED_UNIDADE,
};

const usuarioPortaria: UsuarioPrivilegiadoPayload = {
  nome: 'Auth Test Portaria',
  email: `auth.test.portaria.${RUN_ID}@teste.com`,
  celular: `19${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
  cpf_cnpj: `18${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
  senha: 'Senha@123',
  perfil: 'portaria',
  unidade: SEED_UNIDADE,
};

describe('AuthModule (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let accessToken: string;
  let refreshToken: string;
  let jwtService: JwtService;
  let configService: ConfigService;
  let emailServiceMock: {
    sendActivationCode: jest.Mock;
    sendResetPasswordToken: jest.Mock;
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(EmailService)
      .useValue({
        sendActivationCode: jest.fn(),
        sendResetPasswordToken: jest.fn(),
      })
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
    emailServiceMock = app.get(EmailService);
  });

  /**
   * `super` real (perfil `super` no banco): desde o #222 (card #259) o perfil
   * efetivo é o do banco, e um token `super` forjado para o admin do seed vale
   * como `admin`.
   */
  const getSuperToken = (): Promise<string> =>
    obterTokenSuperE2E(knex, jwtService, configService);

  /**
   * Sessão da conta do seed (`admin` no banco), usada pelos testes de ativação
   * dessa conta. O perfil `super` do token é ignorado desde o #222.
   */
  const getSeededSuperToken = async (): Promise<string> => {
    const usuario = await knex('usuarios')
      .where({ email: SEEDED_SUPER_EMAIL })
      .whereNull('deleted_at')
      .first('uuid', 'nome', 'email', 'perfil');

    expect(usuario).toBeTruthy();

    return jwtService.sign(
      {
        sub: usuario.uuid as string,
        nome: (usuario.nome as string) ?? 'Super Usuário',
        email: usuario.email as string,
        perfil: 'super',
      },
      {
        secret: configService.get<string>('JWT_SECRET'),
        expiresIn: '15m',
      },
    );
  };

  // Cria os usuários privilegiados (admin e portaria) pelo caminho
  // administrativo real, já que o auto-cadastro não define mais perfil.
  beforeAll(async () => {
    const superToken = await getSuperToken();
    await criarUsuarioPrivilegiado(app, superToken, usuarioBase);
    await criarUsuarioPrivilegiado(app, superToken, usuarioPortaria);
  });

  afterAll(async () => {
    await app.close();
    await knex.destroy();
  });

  it('POST /authenticate/sign-up deve retornar 201 sem tokens e criar um morador pendente de aprovação', async () => {
    const novoMorador = {
      nome: 'Auth Test P1 Sem Token',
      email: `auth.test.p1.${RUN_ID}@teste.com`,
      celular: `21${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
      cpf_cnpj: `22${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
      senha: 'Senha@123',
      unidade: SEED_UNIDADE,
    };

    const res = await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-up`)
      .send(novoMorador)
      .expect(201);

    // P1: o sign-up não emite tokens de sessão.
    expect(res.body.access_token).toBeUndefined();
    expect(res.body.refresh_token).toBeUndefined();
    expect(res.body.message).toContain('aprovação');
    expect(res.body.usuario).toMatchObject({
      nome: novoMorador.nome,
      email: novoMorador.email,
      perfil: 'morador',
    });
    expect(res.body.usuario.uuid).toBeDefined();
    expect(res.body.usuario.senha).toBeUndefined();

    // P0/aprovação: morador auto-cadastrado nasce não aprovado.
    const row = await knex('usuarios')
      .where({ email: novoMorador.email })
      .first();
    expect(row.perfil).toBe('morador');
    expect(row.aproved_at).toBeFalsy();
  });

  it('POST /authenticate/sign-up deve retornar 400 ao tentar definir perfil elevado (escalada)', async () => {
    const tentativaEscalada = {
      nome: 'Auth Test Escalada',
      email: `auth.test.escalada.${RUN_ID}@teste.com`,
      celular: `23${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
      cpf_cnpj: `24${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
      senha: 'Senha@123',
      unidade: SEED_UNIDADE,
      perfil: 'super',
    };

    await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-up`)
      .send(tentativaEscalada)
      .expect(400);

    const row = await knex('usuarios')
      .where({ email: tentativaEscalada.email })
      .first();
    expect(row).toBeUndefined();
  });

  it('POST /authenticate/sign-up deve retornar 201 e criar um registro de usuário com o perfil morador', async () => {
    const novoUsuario = {
      nome: 'Auth Test Morador',
      email: `auth.test.morador.${RUN_ID}@teste.com`,
      celular: MORADOR_CELULAR,
      cpf_cnpj: MORADOR_CELULAR,
      senha: 'Senha@123',
      unidade: SEED_UNIDADE,
    };

    const res = await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-up`)
      .send(novoUsuario)
      .expect(201);

    const usuario = await knex('usuarios')
      .where({ email: novoUsuario.email })
      .first();

    expect(usuario).toBeTruthy();
    expect(usuario.uuid).toBe(res.body.usuario.uuid);

    const perfil = await knex('usuarios').where({ uuid: usuario.uuid }).first();

    expect(perfil).toBeTruthy();
    expect(perfil.perfil).toBe('morador');
  });

  it('POST /authenticate/sign-up deve retornar 400 se não informar o nome', async () => {
    const usuarioSemNome = {
      email: 'auth.test.sem.nome@teste.com',
      celular: '11999990002',
      cpf_cnpj: '11999990002',
      senha: 'Senha@123',
      unidade: SEED_UNIDADE,
    };

    await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-up`)
      .send(usuarioSemNome)
      .expect(400);
  });

  it('POST /authenticate/sign-up deve retornar 400 se o nome exceder 120 caracteres', async () => {
    const usuarioNomeLongo = {
      nome: `${'A'.repeat(120)} Sobrenome`,
      email: `auth.test.nome.longo.${RUN_ID}@teste.com`,
      celular: `25${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
      cpf_cnpj: `26${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
      senha: 'Senha@123',
      unidade: SEED_UNIDADE,
    };

    await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-up`)
      .send(usuarioNomeLongo)
      .expect(400);
  });

  it('POST /authenticate/sign-up deve retornar 400 se não informar o e-mail', async () => {
    const usuarioSemEmail = {
      nome: 'Auth Test User Sem Email',
      celular: '11999990003',
      cpf_cnpj: '11999990003',
      senha: 'Senha@123',
      unidade: SEED_UNIDADE,
    };

    await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-up`)
      .send(usuarioSemEmail)
      .expect(400);
  });

  it('POST /authenticate/sign-up deve retornar 400 se não informar o celular', async () => {
    const usuarioSemCelular = {
      nome: 'Auth Test User Sem Celular',
      email: 'auth.test.sem.celular@teste.com',
      senha: 'Senha@123',
      unidade: SEED_UNIDADE,
    };

    await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-up`)
      .send(usuarioSemCelular)
      .expect(400);
  });

  it('POST /authenticate/sign-up deve retornar 400 se não informar a senha', async () => {
    const usuarioSemSenha = {
      nome: 'Auth Test User Sem Senha',
      email: 'auth.test.sem.senha@teste.com',
      celular: '11999990004',
      cpf_cnpj: '11999990004',
      unidade: SEED_UNIDADE,
    };

    await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-up`)
      .send(usuarioSemSenha)
      .expect(400);
  });

  it('POST /authenticate/sign-up deve retornar 400 se a senha possuir menos de 8 dígitos', async () => {
    const usuarioSenhaCurta = {
      nome: 'Auth Test User Senha Curta',
      email: 'auth.test.senhacurta@teste.com',
      celular: '11999990010',
      cpf_cnpj: '11999990010',
      senha: 'S@1a',
      unidade: SEED_UNIDADE,
    };

    await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-up`)
      .send(usuarioSenhaCurta)
      .expect(400);
  });

  it('POST /authenticate/sign-up deve retornar 400 se a senha não possuir uma letra minúscula', async () => {
    const usuarioSemMinuscula = {
      nome: 'Auth Test User Sem Minuscula',
      email: 'auth.test.semm@teste.com',
      celular: '11999990011',
      cpf_cnpj: '11999990011',
      senha: 'SENHA@123',
      unidade: SEED_UNIDADE,
    };

    await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-up`)
      .send(usuarioSemMinuscula)
      .expect(400);
  });

  it('POST /authenticate/sign-up deve retornar 400 se a senha não possuir uma letra maiúscula', async () => {
    const usuarioSemMaiuscula = {
      nome: 'Auth Test User Sem Maiuscula',
      email: 'auth.test.semm@teste.com',
      celular: '11999990012',
      cpf_cnpj: '11999990012',
      senha: 'senha@123',
      unidade: SEED_UNIDADE,
    };

    await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-up`)
      .send(usuarioSemMaiuscula)
      .expect(400);
  });

  it('POST /authenticate/sign-up deve retornar 400 se a senha não possuir um número', async () => {
    const usuarioSemNumero = {
      nome: 'Auth Test User Sem Numero',
      email: 'auth.test.semnumero@teste.com',
      celular: '11999990013',
      cpf_cnpj: '11999990013',
      senha: 'Senha@abc',
      unidade: SEED_UNIDADE,
    };

    await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-up`)
      .send(usuarioSemNumero)
      .expect(400);
  });

  it('POST /authenticate/sign-up deve retornar 400 se a senha não possuir um símbolo', async () => {
    const usuarioSemSimbolo = {
      nome: 'Auth Test User Sem Simbolo',
      email: 'auth.test.semsimbolo@teste.com',
      celular: '11999990014',
      cpf_cnpj: '11999990014',
      senha: 'Senha1234',
      unidade: SEED_UNIDADE,
    };

    await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-up`)
      .send(usuarioSemSimbolo)
      .expect(400);
  });

  it('POST /authenticate/sign-up deve retornar 409 para e-mail duplicado', async () => {
    await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-up`)
      .send({
        nome: 'Auth Test Email Duplicado',
        email: usuarioBase.email,
        celular: '11999990023',
        cpf_cnpj: '11999990023',
        senha: 'Senha@123',
        unidade: SEED_UNIDADE,
      })
      .expect(409);
  });

  it('POST /authenticate/sign-up deve retornar 409 para celular duplicado', async () => {
    const usuarioComCelularDuplicado = {
      nome: 'Auth Test User Celular Duplicado',
      email: 'auth.test.celular.duplicado@teste.com',
      celular: usuarioBase.celular,
      cpf_cnpj: '11999990022',
      senha: 'Senha@123',
      unidade: SEED_UNIDADE,
    };

    await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-up`)
      .send(usuarioComCelularDuplicado)
      .expect(409);
  });

  it('POST /authenticate/sign-up deve retornar 400 se não informar a unidade', async () => {
    await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-up`)
      .send({
        nome: 'Auth Test User Sem Unidade',
        email: 'auth.test.sem.unidade@teste.com',
        celular: '11999990020',
        cpf_cnpj: '11999990020',
        senha: 'Senha@123',
      })
      .expect(400);
  });

  it('POST /authenticate/sign-up deve retornar 400 se a unidade não existir', async () => {
    await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-up`)
      .send({
        nome: 'Auth Test User Unidade Inexistente',
        email: 'auth.test.unidade.inexistente@teste.com',
        celular: '11999990021',
        cpf_cnpj: '11999990021',
        senha: 'Senha@123',
        unidade: '9999',
      })
      .expect(400);
  });

  it('POST /authenticate/sign-in deve retornar 200 e autenticar com credenciais válidas', async () => {
    const res = await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-in`)
      .send({ usuario: usuarioBase.email, senha: usuarioBase.senha })
      .expect(200);

    expect(res.body.usuario.uuid).toBeDefined();
    expect(res.body.usuario.email).toBe(usuarioBase.email);
    accessToken = res.body.access_token as string;
    refreshToken = res.body.refresh_token as string;
  });

  it('POST /authenticate/sign-in deve retornar 200 e autenticar com CPF e senha válidos', async () => {
    const res = await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-in`)
      .send({ usuario: usuarioBase.cpf_cnpj, senha: usuarioBase.senha })
      .expect(200);

    expect(res.body.usuario.uuid).toBeDefined();
    expect(res.body.usuario.email).toBe(usuarioBase.email);
  });

  it('POST /authenticate/sign-in de portaria retorna access token sem refresh token', async () => {
    const res = await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-in`)
      .send({ usuario: usuarioPortaria.email, senha: usuarioPortaria.senha })
      .expect(200);

    expect(res.body.access_token).toBeDefined();
    expect(res.body.refresh_token).toBeUndefined();
    expect(res.body.usuario.perfil).toBe('portaria');
  });

  it('POST /authenticate/refresh-token deve retornar 401 para perfil portaria', async () => {
    const usuario = await knex('usuarios')
      .where({ email: usuarioPortaria.email })
      .whereNull('deleted_at')
      .first('uuid', 'nome', 'email', 'perfil');

    expect(usuario).toBeTruthy();

    const refreshPortaria = jwtService.sign(
      {
        sub: usuario.uuid as string,
        nome: usuario.nome as string,
        email: usuario.email as string,
        perfil: usuario.perfil as string,
      },
      {
        secret: configService.get<string>('JWT_REFRESH_SECRET'),
        expiresIn: '1d',
      },
    );

    const res = await request(app.getHttpServer())
      .post(`${BASE_URL}/refresh-token`)
      .send({ refresh_token: refreshPortaria })
      .expect(401);

    expect(res.body.message).toBe(
      'Perfil portaria não possui renovação de sessão.',
    );
  });

  it('deve invalidar o access token de portaria no processo de verificação após o horário de corte', async () => {
    const usuarioPortariaTurno: UsuarioPrivilegiadoPayload = {
      nome: 'Auth Test Portaria Turno',
      email: `auth.test.portaria.turno.${RUN_ID}@teste.com`,
      celular: `17${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
      cpf_cnpj: `16${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
      senha: 'Senha@123',
      perfil: 'portaria',
      unidade: SEED_UNIDADE,
    };

    const superToken = await getSuperToken();
    await criarUsuarioPrivilegiado(app, superToken, usuarioPortariaTurno);

    const RealDate = Date;
    const [cutoffHour, cutoffMinute] = (
      process.env.JWT_PORTARIA_CUTOFF_1 ?? '06:00'
    )
      .split(':')
      .map((v) => Number(v));

    const beforeHour = cutoffMinute === 0 ? (cutoffHour + 23) % 24 : cutoffHour;
    const beforeMinute = cutoffMinute === 0 ? 59 : cutoffMinute - 1;
    const afterHour = cutoffMinute === 59 ? (cutoffHour + 1) % 24 : cutoffHour;
    const afterMinute = cutoffMinute === 59 ? 0 : cutoffMinute + 1;

    const beforeCutoff = new RealDate(
      2026,
      3,
      10,
      beforeHour,
      beforeMinute,
      0,
      0,
    );
    const afterCutoff = new RealDate(2026, 3, 10, afterHour, afterMinute, 0, 0);

    let mockedNow = beforeCutoff.getTime();

    class MockDate extends RealDate {
      constructor(...args: ConstructorParameters<DateConstructor>) {
        if ((args as any[]).length === 0) {
          super(mockedNow);
          return;
        }

        super(...args);
      }

      static now(): number {
        return mockedNow;
      }
    }

    const originalDateNow = RealDate.now;

    // Simula emissao antes do corte e validacao apos o corte no mesmo teste.
    (global as any).Date = MockDate as DateConstructor;
    (RealDate as any).now = () => mockedNow;

    try {
      const signInRes = await request(app.getHttpServer())
        .post(`${BASE_URL}/sign-in`)
        .send({
          usuario: usuarioPortariaTurno.email,
          senha: usuarioPortariaTurno.senha,
        })
        .expect(200);

      const tokenPortaria = signInRes.body.access_token as string;
      expect(tokenPortaria).toBeDefined();

      mockedNow = afterCutoff.getTime();

      const decoded = jwtService.decode(tokenPortaria);
      expect(decoded.exp).toBeDefined();
      expect(decoded.iat).toBeDefined();

      const verifyAfterCutoff = () =>
        jwtService.verify(tokenPortaria, {
          secret: configService.get<string>('JWT_SECRET'),
          clockTimestamp: Math.floor(mockedNow / 1000),
        });

      expect(verifyAfterCutoff).toThrow();
    } finally {
      (RealDate as any).now = originalDateNow;
      (global as any).Date = RealDate;
    }
  });

  it('POST /authenticate/sign-in deve retornar 401 para senha inválida', async () => {
    await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-in`)
      .send({ usuario: usuarioBase.email, senha: 'SenhaErrada@123' })
      .expect(401);
  });

  it('POST /authenticate/sign-in deve retornar 401 para usuário pendente de aprovação', async () => {
    const moradorPendente = {
      nome: 'Morador Pendente Aprovacao',
      email: `auth.morador.pendente.${RUN_ID}@teste.com`,
      celular: `11${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
      cpf_cnpj: `12${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
      senha: 'Senha@123',
      unidade: SEED_UNIDADE,
    };

    await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-up`)
      .send(moradorPendente)
      .expect(201);

    const res = await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-in`)
      .send({ usuario: moradorPendente.email, senha: moradorPendente.senha })
      .expect(401);

    expect(res.body.message).toBe(
      'Sua conta está aguardando aprovação da administração.',
    );
  });

  it('caminho feliz completo: morador se cadastra → admin aprova → morador faz sign-in com 200', async () => {
    const moradorFluxoCompleto = {
      nome: 'Morador Fluxo Completo',
      email: `auth.morador.fluxo.${RUN_ID}@teste.com`,
      celular: `13${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
      cpf_cnpj: `14${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
      senha: 'Senha@123',
      unidade: SEED_UNIDADE,
    };

    const signUpRes = await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-up`)
      .send(moradorFluxoCompleto)
      .expect(201);

    const moradorUuid = signUpRes.body.usuario.uuid as string;

    // Antes da aprovação, o sign-in continua bloqueado (mesma regra do teste anterior).
    await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-in`)
      .send({
        usuario: moradorFluxoCompleto.email,
        senha: moradorFluxoCompleto.senha,
      })
      .expect(401);

    // `accessToken` é do admin (usuarioBase), obtido no teste de sign-in acima.
    await request(app.getHttpServer())
      .patch(`/usuarios/${moradorUuid}/aprove-user`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);

    const signInRes = await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-in`)
      .send({
        usuario: moradorFluxoCompleto.email,
        senha: moradorFluxoCompleto.senha,
      })
      .expect(200);

    expect(signInRes.body.access_token).toBeDefined();
    expect(signInRes.body.refresh_token).toBeDefined();
    expect(signInRes.body.usuario).toMatchObject({
      email: moradorFluxoCompleto.email,
      perfil: 'morador',
    });
  });

  it('POST /authenticate/refresh-token deve retornar 200 e gerar novos tokens', async () => {
    const res = await request(app.getHttpServer())
      .post(`${BASE_URL}/refresh-token`)
      .send({ refresh_token: refreshToken })
      .expect(200);

    expect(res.body.access_token).toBeDefined();
    expect(res.body.refresh_token).toBeDefined();
  });

  it('GET /authenticate/validate-token deve retornar 200, validar token e retornar uuid', async () => {
    const res = await request(app.getHttpServer())
      .get(`${BASE_URL}/validate-token`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);

    expect(res.body.valid).toBe(true);
    expect(res.body.usuario.uuid).toBeDefined();
  });

  it('GET /authenticate/validate-token deve retornar 401 para access token de usuário com acesso revogado (card #46)', async () => {
    const superToken = await getSuperToken();
    const { usuario, token } = await criarUsuarioPrivilegiadoComToken(
      app,
      superToken,
      jwtService,
      configService,
      {
        nome: 'Auth Test Revogado',
        email: `auth.test.revogado.${RUN_ID}@teste.com`,
        celular: `21${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
        cpf_cnpj: `31${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
        senha: 'Senha@123',
        perfil: 'admin',
        unidade: SEED_UNIDADE,
      },
    );

    await request(app.getHttpServer())
      .get(`${BASE_URL}/validate-token`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    await request(app.getHttpServer())
      .patch(`/usuarios/${usuario.uuid}/revoke-user`)
      .set('Authorization', `Bearer ${superToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .get(`${BASE_URL}/validate-token`)
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
  });

  it('GET /authenticate/validate-token deve retornar 401 para access token de usuário excluído (card #46)', async () => {
    const superToken = await getSuperToken();
    const { usuario, token } = await criarUsuarioPrivilegiadoComToken(
      app,
      superToken,
      jwtService,
      configService,
      {
        nome: 'Auth Test Excluido',
        email: `auth.test.excluido.${RUN_ID}@teste.com`,
        celular: `22${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
        cpf_cnpj: `32${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
        senha: 'Senha@123',
        perfil: 'admin',
        unidade: SEED_UNIDADE,
      },
    );

    await request(app.getHttpServer())
      .delete(`/usuarios/${usuario.uuid}`)
      .set('Authorization', `Bearer ${superToken}`)
      .expect(204);

    await request(app.getHttpServer())
      .get(`${BASE_URL}/validate-token`)
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
  });

  it('POST /authenticate/refresh-token deve retornar 401 e não emitir novos tokens para usuário com acesso revogado (card #46)', async () => {
    const superToken = await getSuperToken();
    const senha = 'Senha@123';
    const email = `auth.test.refresh.revogado.${RUN_ID}@teste.com`;
    const usuario = await criarUsuarioPrivilegiado(app, superToken, {
      nome: 'Auth Test Refresh Revogado',
      email,
      celular: `23${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
      cpf_cnpj: `33${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
      senha,
      perfil: 'admin',
      unidade: SEED_UNIDADE,
    });

    const signInRes = await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-in`)
      .send({ usuario: email, senha })
      .expect(200);
    const refreshTokenRevogado = signInRes.body.refresh_token as string;

    await request(app.getHttpServer())
      .patch(`/usuarios/${usuario.uuid}/revoke-user`)
      .set('Authorization', `Bearer ${superToken}`)
      .expect(200);

    const res = await request(app.getHttpServer())
      .post(`${BASE_URL}/refresh-token`)
      .send({ refresh_token: refreshTokenRevogado })
      .expect(401);

    expect(res.body.access_token).toBeUndefined();
    expect(res.body.refresh_token).toBeUndefined();
  });

  it('POST /authenticate/request-user-activation deve retornar 200 com mensagem genérica para usuário existente', async () => {
    const res = await request(app.getHttpServer())
      .post(`${BASE_URL}/request-user-activation`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);

    expect(res.body).toEqual({
      message:
        'Se sua conta existir e ainda não estiver ativada, um código será enviado para o e-mail cadastrado.',
    });
  });

  it('POST /authenticate/request-user-activation deve registrar auditoria de sucesso quando o e-mail for enviado', async () => {
    const seededToken = await getSeededSuperToken();

    emailServiceMock.sendActivationCode.mockResolvedValueOnce(undefined);

    await request(app.getHttpServer())
      .post(`${BASE_URL}/request-user-activation`)
      .set('Authorization', `Bearer ${seededToken}`)
      .expect(200);

    const auditoria = await knex('auditoria')
      .where({
        method: 'POST',
        route: '/authenticate/request-user-activation',
        user_mail: SEEDED_SUPER_EMAIL,
      })
      .whereRaw('description LIKE ?', [
        '%E-mail com código de ativação enviado com sucesso%',
      ])
      .orderBy('created_at', 'desc')
      .first();

    expect(auditoria).toBeTruthy();
    expect(auditoria.uuid).toBeDefined();
  });

  it('POST /authenticate/request-user-activation deve registrar auditoria de falha quando o e-mail não for enviado', async () => {
    const seededToken = await getSeededSuperToken();

    emailServiceMock.sendActivationCode.mockRejectedValueOnce(
      new Error('SMTP indisponível'),
    );

    await request(app.getHttpServer())
      .post(`${BASE_URL}/request-user-activation`)
      .set('Authorization', `Bearer ${seededToken}`)
      .expect(200);

    const auditoria = await knex('auditoria')
      .where({
        method: 'POST',
        route: '/authenticate/request-user-activation',
        user_mail: SEEDED_SUPER_EMAIL,
      })
      .whereRaw('description LIKE ?', [
        '%Falha ao enviar e-mail com código de ativação%',
      ])
      .orderBy('created_at', 'desc')
      .first();

    expect(auditoria).toBeTruthy();
    expect(auditoria.uuid).toBeDefined();
  });

  it('POST /authenticate/request-user-activation deve retornar 401 para token de usuário excluído (card #46)', async () => {
    // Antes do card #46, um token válido de usuário excluído ainda chegava ao
    // service (que tinha sua própria resposta genérica anti-enumeração aqui).
    // Com a checagem de deleted_at/aproved_at em JwtStrategy.validate(), o
    // guard agora barra a requisição com 401 antes mesmo de chegar no
    // controller — a rota deixa de ser um jeito de sondar existência de conta.
    const ghostUser = {
      nome: 'Ghost User',
      email: `auth.ghost.${RUN_ID}@teste.com`,
      celular: `11${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
      cpf_cnpj: `13${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
      senha: 'Senha@123',
      unidade: SEED_UNIDADE,
    };

    const signUpRes = await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-up`)
      .send(ghostUser)
      .expect(201);

    const ghostUuid = signUpRes.body.usuario.uuid as string;
    const ghostAccessToken = assinarAccessToken(jwtService, configService, {
      sub: ghostUuid,
      nome: signUpRes.body.usuario.nome as string,
      email: signUpRes.body.usuario.email as string,
      perfil: 'morador',
    });

    await knex('usuarios').where({ uuid: ghostUuid }).delete();

    await request(app.getHttpServer())
      .post(`${BASE_URL}/request-user-activation`)
      .set('Authorization', `Bearer ${ghostAccessToken}`)
      .expect(401);
  });

  it('POST /authenticate/request-user-activation deve retornar 401 para token de usuário nunca aprovado (card #46)', async () => {
    // Este morador nunca passou por aprovação (sign-up não aprova, e sign-in
    // já bloqueava aproved_at nulo) — na prática nunca existiria um token
    // válido para ele fora de um forjado em teste. Antes do card #46 esse
    // token ainda chegava ao controller e o 409 "já ativado" era alcançável;
    // agora o guard barra com 401 antes disso.
    const activatedUser = {
      nome: 'Activated User',
      email: `auth.activated.${RUN_ID}@teste.com`,
      celular: `11${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
      cpf_cnpj: `14${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
      senha: 'Senha@123',
      unidade: SEED_UNIDADE,
    };

    const signUpRes = await request(app.getHttpServer())
      .post(`${BASE_URL}/sign-up`)
      .send(activatedUser)
      .expect(201);

    const activatedUuid = signUpRes.body.usuario.uuid as string;
    const activatedAccessToken = assinarAccessToken(jwtService, configService, {
      sub: activatedUuid,
      nome: signUpRes.body.usuario.nome as string,
      email: signUpRes.body.usuario.email as string,
      perfil: 'morador',
    });

    await knex('usuarios').where({ uuid: activatedUuid }).update({
      activated_at: new Date(),
    });

    await request(app.getHttpServer())
      .post(`${BASE_URL}/request-user-activation`)
      .set('Authorization', `Bearer ${activatedAccessToken}`)
      .expect(401);
  });

  it('POST /authenticate/request-reset-password deve retornar 200 e persistir hash de reset', async () => {
    await request(app.getHttpServer())
      .post(`${BASE_URL}/request-reset-password`)
      .send({ email: usuarioBase.email })
      .expect(200);

    const row = await knex('usuarios')
      .where({ email: usuarioBase.email })
      .first();
    expect(row.reset_password_token_hash).toBeTruthy();
    expect(row.reset_password_exp).toBeTruthy();
  });

  it('POST /authenticate/request-reset-password deve registrar auditoria de sucesso quando o e-mail for enviado', async () => {
    emailServiceMock.sendResetPasswordToken.mockResolvedValueOnce(undefined);

    await request(app.getHttpServer())
      .post(`${BASE_URL}/request-reset-password`)
      .send({ email: SEEDED_SUPER_EMAIL })
      .expect(200);

    const auditoria = await knex('auditoria')
      .where({
        method: 'POST',
        route: '/authenticate/request-reset-password',
        user_mail: SEEDED_SUPER_EMAIL,
      })
      .whereRaw('description LIKE ?', [
        '%E-mail com instruções de redefinição de senha enviado com sucesso%',
      ])
      .orderBy('created_at', 'desc')
      .first();

    expect(auditoria).toBeTruthy();
    expect(auditoria.uuid).toBeDefined();
  });

  it('POST /authenticate/request-reset-password deve registrar auditoria de falha quando o e-mail não for enviado', async () => {
    emailServiceMock.sendResetPasswordToken.mockRejectedValueOnce(
      new Error('SMTP indisponível'),
    );

    await request(app.getHttpServer())
      .post(`${BASE_URL}/request-reset-password`)
      .send({ email: SEEDED_SUPER_EMAIL })
      .expect(200);

    const auditoria = await knex('auditoria')
      .where({
        method: 'POST',
        route: '/authenticate/request-reset-password',
        user_mail: SEEDED_SUPER_EMAIL,
      })
      .whereRaw('description LIKE ?', [
        '%Falha ao enviar e-mail com instruções de redefinição de senha%',
      ])
      .orderBy('created_at', 'desc')
      .first();

    expect(auditoria).toBeTruthy();
    expect(auditoria.uuid).toBeDefined();
  });

  it('SYSTEM deve registrar auditoria de login na tabela auditoria', async () => {
    const registro = await knex('auditoria')
      .where({
        method: 'POST',
        route: '/authenticate/sign-in',
        user_mail: usuarioBase.email,
      })
      .whereRaw('description LIKE ?', ['%Login realizado com sucesso%'])
      .first();

    expect(registro).toBeTruthy();
    expect(registro.uuid).toBeDefined();
  });
});
