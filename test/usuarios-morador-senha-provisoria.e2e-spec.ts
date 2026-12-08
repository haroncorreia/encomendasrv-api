import { createHash, randomBytes } from 'crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import { Knex } from 'knex';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { KNEX_CONNECTION } from '../src/database/database.constants';
import {
  criarFixtureDoisCondominios,
  FixtureDoisCondominios,
  removerFixtureDoisCondominios,
} from './utils/e2e-dois-condominios';

/** Versão que o app e a web novos mandam em `X-App-Version`. */
const VERSAO_DO_APP = '1.5.0';

/** Política do `update-password` e do `CreateFuncionarioDto`. */
const POLITICA_DE_SENHA = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[\W_]).{8,}$/;
const UM_DIA_MS = 24 * 60 * 60 * 1000;
const SETE_DIAS_MS = 7 * UM_DIA_MS;

const MENSAGEM_PROVISORIA_EXPIRADA =
  "Sua senha provisória expirou. Use 'Esqueci minha senha' ou peça uma nova ao administrador.";

/** Corpo exato do 401 da provisória vencida (contrato com o app). */
const CORPO_PROVISORIA_EXPIRADA = {
  statusCode: 401,
  error: 'Unauthorized',
  message: MENSAGEM_PROVISORIA_EXPIRADA,
  codigo: 'SENHA_PROVISORIA_EXPIRADA',
};

/** 400 da troca de senha pela mesma (revisão do card #259). */
const MENSAGEM_NOVA_SENHA_IGUAL =
  'A nova senha não pode ser igual à senha atual.';

/** Corpo exato do 403 da troca obrigatória (contrato com o app). */
const CORPO_TROCA_OBRIGATORIA = {
  statusCode: 403,
  error: 'Forbidden',
  message: 'Troque a senha provisória para continuar.',
  codigo: 'TROCA_DE_SENHA_OBRIGATORIA',
};

/** Campos da credencial, que nenhuma resposta de usuário pode trazer. */
const CAMPOS_DA_CREDENCIAL = [
  'senha',
  'deve_trocar_senha',
  'senha_provisoria_expira_em',
  'senha_provisoria',
];

/** Campos do usuário criado pelo `POST /usuarios` desde a v1.2.2. */
const CAMPOS_RESPOSTA_V122 = [
  'uuid',
  'uuid_condominio',
  'uuid_unidade',
  'nome',
  'cpf_cnpj',
  'rg',
  'email',
  'celular',
  'perfil',
  'aproved_at',
  'aproved_by_uuid_usuario',
  'activated_at',
  'created_at',
  'created_by',
  'updated_at',
  'updated_by',
  'deleted_at',
  'deleted_by',
];

/**
 * Campos que a resposta ganhou depois da v1.2.2, todos aditivos: o `vinculo`
 * do morador (change `reservas-de-espacos`), que sai para `admin` e `super`.
 * Os apps antigos ignoram campos a mais.
 */
const CAMPOS_ADITIVOS_RESERVAS = ['vinculo'];

interface UsuarioCriado {
  uuid: string;
  email: string;
  perfil: string;
  uuid_condominio: string | null;
  uuid_unidade: string | null;
  aproved_at: string | null;
  aproved_by_uuid_usuario: string | null;
  senha_provisoria?: string;
}

interface LinhaDoUsuario {
  senha: string;
  perfil: string;
  uuid_condominio: string | null;
  uuid_unidade: string | null;
  aproved_at: Date | null;
  aproved_by_uuid_usuario: string | null;
  deve_trocar_senha: number;
  senha_provisoria_expira_em: Date | null;
}

/**
 * Morador cadastrado pela administração, com senha provisória (spec
 * `cadastro-moradores-pelo-admin`, change `admins-e-moradores-por-condominio`,
 * card #259), com a fixture de dois condomínios. Cobre a criação (admin e
 * super), a unidade de outro condomínio, a aprovação automática, a senha que
 * não reaparece, a regeneração, a expiração (relógio simulado no banco), o
 * "Esqueci minha senha", a troca obrigatória com e sem `X-App-Version` e o
 * cliente antigo criando portaria com senha. Os cenários têm o nome da spec.
 */
describe('Morador pelo admin com senha provisória (card #259, e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let fx: FixtureDoisCondominios;
  let sequencia = 500;

  const http = () => request(app.getHttpServer());

  /** Dados únicos de uma pessoa nova (prefixos que a fixture não usa). */
  function pessoaNova(rotulo: string) {
    sequencia += 1;
    const base = `${fx.sufixo}${sequencia}`;
    return {
      nome: `Pessoa ${rotulo}`,
      email: `sp.${rotulo}.${base}@teste.com`,
      cpf_cnpj: `7${base}`,
      celular: `5${base}`,
    };
  }

  /** `POST /usuarios`; registra o criado para o teardown. */
  async function criarUsuario(token: string, corpo: object, versao?: string) {
    const req = http()
      .post('/usuarios')
      .set('Authorization', `Bearer ${token}`);
    if (versao) {
      req.set('X-App-Version', versao);
    }
    const res = await req.send(corpo);
    if (res.status === 201) {
      fx.usuariosCriados.push((res.body as UsuarioCriado).uuid);
    }
    return res;
  }

  /** Morador de B criado pelo admin de B, na unidade da fixture. */
  async function moradorDoAdminB(rotulo: string) {
    const res = await criarUsuario(fx.tokens.adminB, {
      ...pessoaNova(rotulo),
      perfil: 'morador',
      unidade: fx.condominioB.unidade.codigo,
    });
    expect(res.status).toBe(201);
    const criado = res.body as UsuarioCriado;
    return {
      uuid: criado.uuid,
      email: criado.email,
      senha: criado.senha_provisoria as string,
    };
  }

  const entrar = (usuario: string, senha: string) =>
    http().post('/authenticate/sign-in').send({ usuario, senha });

  /** Access token de um sign-in que tem de dar certo. */
  async function tokenDe(usuario: string, senha: string): Promise<string> {
    const res = await entrar(usuario, senha);
    expect(res.status).toBe(200);
    return (res.body as { access_token: string }).access_token;
  }

  const linhaDoUsuario = (uuid: string) =>
    knex('usuarios')
      .where({ uuid })
      .first<LinhaDoUsuario>(
        'senha',
        'perfil',
        'uuid_condominio',
        'uuid_unidade',
        'aproved_at',
        'aproved_by_uuid_usuario',
        'deve_trocar_senha',
        'senha_provisoria_expira_em',
      );

  /** Registros de auditoria que contêm o texto em qualquer coluna livre. */
  const auditoriasCom = async (texto: string) => {
    const [{ total }] = await knex('auditoria')
      .whereRaw(
        "INSTR(CONCAT_WS('|', description, body, params, query), ?) > 0",
        [texto],
      )
      .count<{ total: number }[]>({ total: '*' });
    return Number(total);
  };

  /** Nenhum objeto da resposta traz um campo da credencial. */
  function semCredencial(corpo: unknown): void {
    const objetos = Array.isArray(corpo) ? corpo : [corpo];
    for (const objeto of objetos as Record<string, unknown>[]) {
      for (const campo of CAMPOS_DA_CREDENCIAL) {
        expect(objeto).not.toHaveProperty(campo);
      }
    }
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    // Como o `main.ts`: o CORS padrão e o mesmo `ValidationPipe`.
    app.enableCors();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();

    knex = app.get<Knex>(KNEX_CONNECTION);
    fx = await criarFixtureDoisCondominios(
      knex,
      app.get(JwtService),
      app.get(ConfigService),
    );
  });

  afterAll(async () => {
    // `fx` fica indefinido se a criação falhou (ela já desfaz o que inseriu).
    if (fx) {
      await removerFixtureDoisCondominios(knex, fx);
    }
    await app.close();
    await knex.destroy();
  });

  describe('Admin cria morador com senha provisória', () => {
    it('Admin cria morador: 201 com a senha provisória, aprovado pelo admin, na unidade do condomínio dele; entra com ela e recebe trocar_senha', async () => {
      const antes = Date.now();
      const res = await criarUsuario(fx.tokens.adminB, {
        ...pessoaNova('admincria'),
        perfil: 'morador',
        unidade: fx.condominioB.unidade.codigo,
      });
      const depois = Date.now();

      expect(res.status).toBe(201);
      const criado = res.body as UsuarioCriado;
      expect(criado).toMatchObject({
        perfil: 'morador',
        uuid_condominio: fx.condominioB.uuid,
        uuid_unidade: fx.condominioB.unidade.uuid,
        aproved_by_uuid_usuario: fx.b.admin.uuid,
      });
      expect(criado.aproved_at).not.toBeNull();
      // A resposta é a da v1.2.2 mais a senha provisória, e só ela.
      expect(Object.keys(criado).sort()).toEqual(
        [
          ...CAMPOS_RESPOSTA_V122,
          ...CAMPOS_ADITIVOS_RESERVAS,
          'senha_provisoria',
        ].sort(),
      );
      expect(criado.senha_provisoria).toHaveLength(10);
      expect(criado.senha_provisoria).toMatch(POLITICA_DE_SENHA);

      const linha = await linhaDoUsuario(criado.uuid);
      expect(Number(linha.deve_trocar_senha)).toBe(1);
      expect(linha.senha).not.toBe(criado.senha_provisoria);
      expect(
        await bcrypt.compare(criado.senha_provisoria as string, linha.senha),
      ).toBe(true);
      const expiraEm = new Date(
        linha.senha_provisoria_expira_em as Date,
      ).getTime();
      // DATETIME sem fração de segundo: tolerância de 1 s em cada ponta.
      expect(expiraEm).toBeGreaterThanOrEqual(antes + SETE_DIAS_MS - 1000);
      expect(expiraEm).toBeLessThanOrEqual(depois + SETE_DIAS_MS + 1000);

      const login = await entrar(
        criado.email,
        criado.senha_provisoria as string,
      );
      expect(login.status).toBe(200);
      expect(login.body).toMatchObject({
        trocar_senha: true,
        usuario: { uuid: criado.uuid, perfil: 'morador' },
      });
    });

    it('aprovação automática: o morador criado não aparece entre os pendentes', async () => {
      const morador = await moradorDoAdminB('naopendente');

      const res = await http()
        .get('/usuarios/moradores/pendentes')
        .set('Authorization', `Bearer ${fx.tokens.adminB}`)
        .expect(200);

      expect((res.body as { uuid: string }[]).map((u) => u.uuid)).not.toContain(
        morador.uuid,
      );
    });

    it('Super cria morador no condomínio informado: 201 no condomínio B, aprovado pelo super', async () => {
      const res = await criarUsuario(fx.tokens.super, {
        ...pessoaNova('supercria'),
        perfil: 'morador',
        unidade: fx.condominioB.outraUnidade.codigo,
        uuid_condominio: fx.condominioB.uuid,
      });

      expect(res.status).toBe(201);
      const criado = res.body as UsuarioCriado;
      expect(criado).toMatchObject({
        perfil: 'morador',
        uuid_condominio: fx.condominioB.uuid,
        uuid_unidade: fx.condominioB.outraUnidade.uuid,
      });
      expect(criado.senha_provisoria).toMatch(POLITICA_DE_SENHA);
      expect(criado.aproved_by_uuid_usuario).not.toBeNull();
    });

    it.each([
      ['admin de A', () => fx.tokens.adminA, {}],
      [
        'super, com o condomínio B',
        () => fx.tokens.super,
        { uuid_condominio: 'B' },
      ],
    ])(
      'Unidade de outro condomínio (%s): 400 de unidade inexistente e nada é criado',
      async (_rotulo, token, extra) => {
        const pessoa = pessoaNova('outraunidade');
        // O admin de A informa a unidade que só existe no B; o super, no B, a
        // do seed, que só existe no A.
        const viaSuper = 'uuid_condominio' in extra;
        const unidade = viaSuper
          ? fx.condominioA.unidade.codigo
          : fx.condominioB.unidade.codigo;

        const res = await criarUsuario(token(), {
          ...pessoa,
          perfil: 'morador',
          unidade,
          ...(viaSuper && { uuid_condominio: fx.condominioB.uuid }),
        });

        expect(res.status).toBe(400);
        expect((res.body as { message: string }).message).toBe(
          `Unidade '${unidade}' não encontrada.`,
        );
        expect(
          await knex('usuarios').where({ email: pessoa.email }).first(),
        ).toBeUndefined();
      },
    );

    it('morador com senha no pedido: 400 e nada é criado', async () => {
      const pessoa = pessoaNova('comsenha');

      const res = await criarUsuario(fx.tokens.adminB, {
        ...pessoa,
        perfil: 'morador',
        unidade: fx.condominioB.unidade.codigo,
        senha: 'Senha@123',
      });

      expect(res.status).toBe(400);
      expect((res.body as { message: string[] }).message).toEqual([
        'Não informe a senha do morador: a API gera uma senha provisória.',
      ]);
      expect(
        await knex('usuarios').where({ email: pessoa.email }).first(),
      ).toBeUndefined();
    });

    it('morador sem unidade: 400 e nada é criado', async () => {
      const pessoa = pessoaNova('semunidade');

      const res = await criarUsuario(fx.tokens.adminB, {
        ...pessoa,
        perfil: 'morador',
      });

      expect(res.status).toBe(400);
      expect((res.body as { message: string[] }).message).toContain(
        'A unidade é obrigatória para o morador.',
      );
      expect(
        await knex('usuarios').where({ email: pessoa.email }).first(),
      ).toBeUndefined();
    });

    it.each([
      ['portaria', () => fx.tokens.portariaB],
      ['morador', () => fx.tokens.moradorA],
    ])('%s não cria morador: 403', async (_perfil, token) => {
      const res = await criarUsuario(token(), {
        ...pessoaNova('semperfil'),
        perfil: 'morador',
        unidade: fx.condominioB.unidade.codigo,
      });

      expect(res.status).toBe(403);
    });

    it('Senha provisória não é exposta depois: nenhuma consulta traz a senha nem o hash, e a auditoria não a registra', async () => {
      const morador = await moradorDoAdminB('naoexposta');
      const tokenDoMorador = await tokenDe(morador.email, morador.senha);
      const consultas: [string, string][] = [
        [`/usuarios/${morador.uuid}`, fx.tokens.adminB],
        ['/usuarios', fx.tokens.adminB],
        ['/usuarios/moradores', fx.tokens.adminB],
        [`/usuarios/${morador.uuid}`, fx.tokens.super],
        // O próprio morador, sem o header (app antigo).
        [`/usuarios/${morador.uuid}`, tokenDoMorador],
      ];

      for (const [rota, token] of consultas) {
        const res = await http()
          .get(rota)
          .set('Authorization', `Bearer ${token}`)
          .expect(200);

        semCredencial(res.body);
        expect(JSON.stringify(res.body)).not.toContain(morador.senha);
      }

      // Controle: a mesma busca acha o uuid, que a descrição registra.
      expect(await auditoriasCom(morador.uuid)).toBeGreaterThan(0);
      expect(await auditoriasCom(morador.senha)).toBe(0);
      expect(
        await knex('auditoria')
          .where({ method: 'POST', route: '/usuarios' })
          .where(
            'description',
            `Usuário criado via admin. (uuid: ${morador.uuid})`,
          )
          .first(),
      ).toBeDefined();
    });

    it('Clientes atuais continuam criando funcionários: o payload do app 1.4.4, sem o header, cria a portaria com a senha digitada e a resposta de antes', async () => {
      const pessoa = pessoaNova('portarialegada');

      const res = await criarUsuario(fx.tokens.adminB, {
        ...pessoa,
        senha: 'Senha@123',
        perfil: 'portaria',
      });

      expect(res.status).toBe(201);
      expect(Object.keys(res.body as object).sort()).toEqual(
        [...CAMPOS_RESPOSTA_V122, ...CAMPOS_ADITIVOS_RESERVAS].sort(),
      );
      const linha = await linhaDoUsuario((res.body as UsuarioCriado).uuid);
      expect(Number(linha.deve_trocar_senha)).toBe(0);
      expect(linha.senha_provisoria_expira_em).toBeNull();

      const login = await entrar(pessoa.email, 'Senha@123');
      expect(login.status).toBe(200);
      expect((login.body as { trocar_senha: boolean }).trocar_senha).toBe(
        false,
      );
    });
  });

  describe('Nova senha provisória pela administração', () => {
    const regenerar = (uuid: string, token: string) =>
      http()
        .post(`/usuarios/${uuid}/senha-provisoria`)
        .set('Authorization', `Bearer ${token}`);

    it('Admin gera nova senha provisória: 200 com a senha uma vez; a antiga deixa de entrar e a nova entra; a auditoria registra só o fato', async () => {
      const morador = await moradorDoAdminB('regenera');

      const res = await regenerar(morador.uuid, fx.tokens.adminB);

      expect(res.status).toBe(200);
      expect(Object.keys(res.body as object)).toEqual(['senha_provisoria']);
      const nova = (res.body as { senha_provisoria: string }).senha_provisoria;
      expect(nova).toMatch(POLITICA_DE_SENHA);
      expect(nova).not.toBe(morador.senha);

      const antiga = await entrar(morador.email, morador.senha);
      expect(antiga.status).toBe(401);
      expect((antiga.body as { message: string }).message).toBe(
        'Credenciais inválidas.',
      );
      const login = await entrar(morador.email, nova);
      expect(login.status).toBe(200);
      expect((login.body as { trocar_senha: boolean }).trocar_senha).toBe(true);

      expect(
        await knex('auditoria')
          .where({
            method: 'POST',
            route: `/usuarios/${morador.uuid}/senha-provisoria`,
            user_mail: fx.b.admin.email,
          })
          .first('description'),
      ).toEqual({
        description: `Nova senha provisória gerada para o morador. (uuid: ${morador.uuid})`,
      });
      expect(await auditoriasCom(nova)).toBe(0);
    });

    it('a nova provisória vale 7 dias a partir de agora, mesmo depois de vencida a anterior', async () => {
      const morador = await moradorDoAdminB('regeneravencida');
      await knex('usuarios')
        .where({ uuid: morador.uuid })
        .update({
          senha_provisoria_expira_em: new Date(Date.now() - UM_DIA_MS),
        });

      const antes = Date.now();
      const res = await regenerar(morador.uuid, fx.tokens.super).expect(200);

      const linha = await linhaDoUsuario(morador.uuid);
      expect(Number(linha.deve_trocar_senha)).toBe(1);
      expect(
        new Date(linha.senha_provisoria_expira_em as Date).getTime(),
      ).toBeGreaterThanOrEqual(antes + SETE_DIAS_MS - 1000);
      await entrar(
        morador.email,
        (res.body as { senha_provisoria: string }).senha_provisoria,
      ).expect(200);
    });

    it('Morador de outro condomínio: 403 e a senha não muda', async () => {
      const morador = await moradorDoAdminB('outrocondominio');
      const antes = await linhaDoUsuario(morador.uuid);

      const res = await regenerar(morador.uuid, fx.tokens.adminA);

      expect(res.status).toBe(403);
      expect((res.body as { message: string }).message).toBe(
        'Seu perfil não possui permissão para acessar este usuário.',
      );
      expect((await linhaDoUsuario(morador.uuid)).senha).toBe(antes.senha);
    });

    it.each([
      [
        'portaria do mesmo condomínio, pelo admin',
        () => fx.b.portaria.uuid,
        () => fx.tokens.adminB,
      ],
      ['admin, pelo super', () => fx.b.admin.uuid, () => fx.tokens.super],
    ])(
      'alvo que não é morador (%s): 403 e a senha não muda',
      async (_rotulo, alvo, token) => {
        const antes = await linhaDoUsuario(alvo());

        const res = await regenerar(alvo(), token());

        expect(res.status).toBe(403);
        expect((res.body as { message: string }).message).toBe(
          'A senha provisória só pode ser gerada para moradores.',
        );
        expect((await linhaDoUsuario(alvo())).senha).toBe(antes.senha);
      },
    );

    it.each([
      ['portaria', () => fx.tokens.portariaB],
      ['morador', () => fx.tokens.moradorA],
    ])('%s não gera senha provisória: 403', async (_perfil, token) => {
      await regenerar(fx.b.moradorAtivo.uuid, token()).expect(403);
    });

    it('alvo excluído: 404; uuid inválido: 400', async () => {
      await regenerar(fx.b.excluido.uuid, fx.tokens.adminB).expect(404);
      await regenerar('nao-e-uuid', fx.tokens.adminB).expect(400);
    });
  });

  describe('Senha provisória expira em 7 dias para qualquer app', () => {
    /** Simula a passagem do tempo: a provisória venceu ontem (8.º dia). */
    const vencer = (uuid: string) =>
      knex('usuarios')
        .where({ uuid })
        .update({
          senha_provisoria_expira_em: new Date(Date.now() - UM_DIA_MS),
        });

    it('Provisória vencida: 401 com a mensagem própria e o codigo SENHA_PROVISORIA_EXPIRADA, auditado', async () => {
      const morador = await moradorDoAdminB('vencida');
      await vencer(morador.uuid);

      const res = await entrar(morador.email, morador.senha);

      expect(res.status).toBe(401);
      // A mensagem é a de sempre (os apps a exibem); o `codigo` é aditivo.
      expect(res.body).toEqual(CORPO_PROVISORIA_EXPIRADA);
      expect(
        await knex('auditoria')
          .where({
            route: '/authenticate/sign-in',
            user_mail: morador.email,
            description: 'Tentativa de login com senha provisória expirada.',
          })
          .first(),
      ).toBeDefined();
    });

    it('senha errada de quem tem a provisória vencida: "Credenciais inválidas."', async () => {
      const morador = await moradorDoAdminB('vencidaerrada');
      await vencer(morador.uuid);

      const res = await entrar(morador.email, 'Errada@123');

      expect(res.status).toBe(401);
      expect((res.body as { message: string }).message).toBe(
        'Credenciais inválidas.',
      );
    });

    it('Esqueci minha senha encerra a provisória: com a provisória vencida, redefine, entra sem troca obrigatória e o app novo é atendido', async () => {
      const morador = await moradorDoAdminB('esqueci');
      await vencer(morador.uuid);
      // O token chega por e-mail: aqui é gravado como o `request-reset-password`
      // o grava (hash sha256), sem depender do SMTP.
      const token = randomBytes(32).toString('hex');
      await knex('usuarios')
        .where({ uuid: morador.uuid })
        .update({
          reset_password_token_hash: createHash('sha256')
            .update(token)
            .digest('hex'),
          reset_password_exp: new Date(Date.now() + 60 * 60 * 1000),
        });

      await http()
        .post('/authenticate/confirm-reset-password')
        .send({ token, nova_senha: 'NovaSenha@259' })
        .expect(200);

      const linha = await linhaDoUsuario(morador.uuid);
      expect(Number(linha.deve_trocar_senha)).toBe(0);
      expect(linha.senha_provisoria_expira_em).toBeNull();
      const login = await entrar(morador.email, 'NovaSenha@259');
      expect(login.status).toBe(200);
      expect((login.body as { trocar_senha: boolean }).trocar_senha).toBe(
        false,
      );
      await http()
        .get('/encomendas')
        .set(
          'Authorization',
          `Bearer ${(login.body as { access_token: string }).access_token}`,
        )
        .set('X-App-Version', VERSAO_DO_APP)
        .expect(200);
    });
  });

  describe('Troca obrigatória só para apps que se identificam', () => {
    it('App novo com senha provisória: 403 TROCA_DE_SENHA_OBRIGATORIA com o corpo do contrato; a troca é aceita e depois o acesso é normal', async () => {
      const morador = await moradorDoAdminB('appnovo');
      const token = await tokenDe(morador.email, morador.senha);
      const comoAppNovo = (req: request.Test) =>
        req
          .set('Authorization', `Bearer ${token}`)
          .set('X-App-Version', VERSAO_DO_APP);

      const bloqueada = await comoAppNovo(http().get('/encomendas'));
      expect(bloqueada.status).toBe(403);
      expect(bloqueada.body).toEqual(CORPO_TROCA_OBRIGATORIA);

      await comoAppNovo(http().post('/usuarios/update-password'))
        .send({ senha_atual: morador.senha, nova_senha: 'Trocada@259' })
        .expect(200);

      // O mesmo access token, sem novo login: a troca vale na hora.
      await comoAppNovo(http().get('/encomendas')).expect(200);
      const validacao = await comoAppNovo(
        http().get('/authenticate/validate-token'),
      ).expect(200);
      expect((validacao.body as { trocar_senha: boolean }).trocar_senha).toBe(
        false,
      );
      const linha = await linhaDoUsuario(morador.uuid);
      expect(Number(linha.deve_trocar_senha)).toBe(0);
      expect(linha.senha_provisoria_expira_em).toBeNull();
      const login = await entrar(morador.email, 'Trocada@259');
      expect((login.body as { trocar_senha: boolean }).trocar_senha).toBe(
        false,
      );
    });

    it('rotas liberadas com a troca pendente: validate-token, check-password e o token de push (registro e remoção)', async () => {
      const morador = await moradorDoAdminB('liberadas');
      const token = await tokenDe(morador.email, morador.senha);
      const comoAppNovo = (req: request.Test) =>
        req
          .set('Authorization', `Bearer ${token}`)
          .set('X-App-Version', VERSAO_DO_APP);
      const tokenDePush = `fcm-e2e-${fx.sufixo}-liberadas`;

      const validacao = await comoAppNovo(
        http().get('/authenticate/validate-token'),
      ).expect(200);
      expect(validacao.body).toEqual({
        valid: true,
        usuario: {
          uuid: morador.uuid,
          nome: expect.any(String) as string,
          email: morador.email,
          perfil: 'morador',
        },
        trocar_senha: true,
      });
      await comoAppNovo(http().post('/authenticate/check-password'))
        .send({ senha: morador.senha })
        .expect(200);
      await comoAppNovo(http().post('/device-tokens'))
        .send({ token: tokenDePush, platform: 'android', app_version: '1.5.0' })
        .expect(201);
      await comoAppNovo(http().delete(`/device-tokens/${tokenDePush}`)).expect(
        204,
      );

      // Fora da lista, inclusive o próprio perfil: 403.
      const perfil = await comoAppNovo(http().get(`/usuarios/${morador.uuid}`));
      expect(perfil.status).toBe(403);
      expect(perfil.body).toEqual(CORPO_TROCA_OBRIGATORIA);
    });

    it('App antigo com senha provisória (sem o header): a API atende normalmente', async () => {
      const morador = await moradorDoAdminB('appantigo');
      const login = await entrar(morador.email, morador.senha);
      expect(login.status).toBe(200);
      const token = (login.body as { access_token: string }).access_token;

      await http()
        .get('/encomendas')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      await http()
        .get(`/usuarios/${morador.uuid}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
    });

    it('app antigo troca a senha pelo próprio perfil (PATCH com senha): a provisória também é encerrada', async () => {
      const morador = await moradorDoAdminB('patchsenha');
      const token = await tokenDe(morador.email, morador.senha);

      await http()
        .patch(`/usuarios/${morador.uuid}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ senha: 'PeloPerfil@259' })
        .expect(200);

      const linha = await linhaDoUsuario(morador.uuid);
      expect(Number(linha.deve_trocar_senha)).toBe(0);
      expect(linha.senha_provisoria_expira_em).toBeNull();
      await http()
        .get('/encomendas')
        .set('Authorization', `Bearer ${token}`)
        .set('X-App-Version', VERSAO_DO_APP)
        .expect(200);
    });

    it('update-password com a nova senha igual à provisória: 400 e a troca continua pendente (revisão)', async () => {
      const morador = await moradorDoAdminB('mesmasenha');
      const token = await tokenDe(morador.email, morador.senha);
      const comoAppNovo = (req: request.Test) =>
        req
          .set('Authorization', `Bearer ${token}`)
          .set('X-App-Version', VERSAO_DO_APP);

      const res = await comoAppNovo(http().post('/usuarios/update-password'))
        .send({ senha_atual: morador.senha, nova_senha: morador.senha })
        .expect(400);

      expect(res.body).toEqual({
        statusCode: 400,
        error: 'Bad Request',
        message: MENSAGEM_NOVA_SENHA_IGUAL,
      });
      const linha = await linhaDoUsuario(morador.uuid);
      expect(Number(linha.deve_trocar_senha)).toBe(1);
      expect(linha.senha_provisoria_expira_em).not.toBeNull();
      await comoAppNovo(http().get('/encomendas')).expect(403);
    });

    it('validate-token de quem não tem provisória: as chaves de antes mais trocar_senha false', async () => {
      const res = await http()
        .get('/authenticate/validate-token')
        .set('Authorization', `Bearer ${fx.tokens.adminB}`)
        .expect(200);

      expect(Object.keys(res.body as object).sort()).toEqual([
        'trocar_senha',
        'usuario',
        'valid',
      ]);
      expect(res.body).toEqual({
        valid: true,
        usuario: {
          uuid: fx.b.admin.uuid,
          nome: fx.b.admin.nome,
          email: fx.b.admin.email,
          perfil: 'admin',
        },
        trocar_senha: false,
      });
    });

    it('validate-token lê a marca do banco: depois do "Esqueci minha senha" em outro aparelho, a sessão aberta recebe trocar_senha false', async () => {
      const morador = await moradorDoAdminB('outroaparelho');
      const token = await tokenDe(morador.email, morador.senha);
      const validar = () =>
        http()
          .get('/authenticate/validate-token')
          .set('Authorization', `Bearer ${token}`)
          .expect(200);

      expect(
        ((await validar()).body as { trocar_senha: boolean }).trocar_senha,
      ).toBe(true);

      // A redefinição acontece fora desta sessão (o link do e-mail).
      const tokenDeReset = randomBytes(32).toString('hex');
      await knex('usuarios')
        .where({ uuid: morador.uuid })
        .update({
          reset_password_token_hash: createHash('sha256')
            .update(tokenDeReset)
            .digest('hex'),
          reset_password_exp: new Date(Date.now() + 60 * 60 * 1000),
        });
      await http()
        .post('/authenticate/confirm-reset-password')
        .send({ token: tokenDeReset, nova_senha: 'OutroAparelho@259' })
        .expect(200);

      expect(
        ((await validar()).body as { trocar_senha: boolean }).trocar_senha,
      ).toBe(false);
    });

    it('quem não tem senha provisória não é afetado pelo header', async () => {
      await http()
        .get('/usuarios')
        .set('Authorization', `Bearer ${fx.tokens.adminB}`)
        .set('X-App-Version', VERSAO_DO_APP)
        .expect(200);
    });

    it('o preflight do CORS aceita o X-App-Version (o main.ts usa o enableCors padrão)', async () => {
      const res = await http()
        .options('/encomendas')
        .set('Origin', 'https://exemplo.app')
        .set('Access-Control-Request-Method', 'GET')
        .set('Access-Control-Request-Headers', 'authorization,x-app-version');

      expect(res.status).toBe(204);
      expect(
        String(res.headers['access-control-allow-headers']).toLowerCase(),
      ).toContain('x-app-version');
    });
  });
});
