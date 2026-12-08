import { readdirSync } from 'fs';
import { join } from 'path';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { Knex } from 'knex';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { KNEX_CONNECTION } from '../src/database/database.constants';
import {
  criarFixtureDoisCondominios,
  FixtureDoisCondominios,
  inserirUsuarioFixture,
  removerFixtureDoisCondominios,
  tokenDoUsuarioFixture,
  UsuarioFixture,
} from './utils/e2e-dois-condominios';

const DIRETORIO_MIGRATIONS = './src/database/migrations';
const SUFIXO_MIGRACAO = '_alter_usuarios_add_vinculo.ts';

const MENSAGEM_403_PERFIL =
  'Recurso não permitido para o seu perfil de usuário.';
const MENSAGEM_403_CONDOMINIO =
  'Seu perfil não possui permissão para acessar este usuário.';
const MENSAGEM_400_ALVO = 'O vínculo só pode ser definido para moradores.';
const MENSAGEM_400_VALOR =
  'O vínculo deve ser proprietario, locatario ou nulo.';

function nomeDaMigracao(): string | undefined {
  return readdirSync(join(process.cwd(), DIRETORIO_MIGRATIONS)).find(
    (arquivo) => arquivo.endsWith(SUFIXO_MIGRACAO),
  );
}

/**
 * Vínculo do morador (change `reservas-de-espacos`, tarefa 1.4, spec
 * `vinculo-morador`): coluna aditiva `usuarios.vinculo`, endpoint próprio
 * `PATCH /usuarios/:id/vinculo` (admin no próprio condomínio e super, só para
 * alvo morador, com auditoria) e o campo nas respostas de usuário para admin e
 * super. Os contratos de `PATCH /usuarios/:id` e de `aprove-user` não mudam.
 */
describe('Usuários: vínculo do morador (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let jwtService: JwtService;
  let configService: ConfigService;
  let fx: FixtureDoisCondominios;

  /** Morador dedicado do condomínio A (não mexe no morador do seed). */
  let moradorA: UsuarioFixture;
  let moradorAToken: string;

  const http = () => request(app.getHttpServer());
  const comToken = (token: string, req: request.Test) =>
    req.set('Authorization', `Bearer ${token}`);

  const patchVinculo = (token: string, uuid: string, corpo: unknown) =>
    comToken(
      token,
      http()
        .patch(`/usuarios/${uuid}/vinculo`)
        .send(corpo as object),
    );

  const vinculoNoBanco = async (uuid: string) =>
    (
      await knex('usuarios')
        .where({ uuid })
        .first<{ vinculo: string | null }>('vinculo')
    ).vinculo;

  const auditoriasDoVinculo = (uuid: string) =>
    knex('auditoria')
      .where({ method: 'PATCH', route: `/usuarios/${uuid}/vinculo` })
      .orderBy('created_at', 'asc')
      .select<{ user_mail: string; description: string }[]>(
        'user_mail',
        'description',
      );

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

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

    moradorA = await inserirUsuarioFixture(knex, fx, {
      perfil: 'morador',
      condominio: fx.condominioA,
      aprovado: true,
      rotulo: 'vinculoa',
    });
    moradorAToken = tokenDoUsuarioFixture(jwtService, configService, moradorA);
  });

  afterAll(async () => {
    // `fx` fica indefinido se a criação falhou (ela já desfaz o que inseriu).
    if (fx) {
      await removerFixtureDoisCondominios(knex, fx);
    }
    await app.close();
    await knex.destroy();
  });

  describe('migration', () => {
    it('existe a migration desta change', () => {
      expect(nomeDaMigracao()).toBeDefined();
    });

    it('cria vinculo ENUM(proprietario, locatario) nulo, e os usuários do seed ficam com vínculo nulo', async () => {
      const [linhas] = (await knex.raw(
        `SELECT COLUMN_TYPE AS tipo, IS_NULLABLE AS nula
           FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'usuarios'
            AND COLUMN_NAME = 'vinculo'`,
      )) as [Array<{ tipo: string; nula: string }>, unknown];

      expect(linhas).toEqual([
        { tipo: "enum('proprietario','locatario')", nula: 'YES' },
      ]);
      expect(
        await knex('usuarios')
          .where({ created_by: 'seed' })
          .whereNotNull('vinculo')
          .pluck('email'),
      ).toEqual([]);
    });
  });

  describe('PATCH /usuarios/:id/vinculo', () => {
    it('Admin marca locatário: 200 com o vínculo atualizado, gravado e auditado', async () => {
      const res = await patchVinculo(fx.tokens.adminA, moradorA.uuid, {
        vinculo: 'locatario',
      }).expect(200);

      expect(res.body).toMatchObject({
        uuid: moradorA.uuid,
        perfil: 'morador',
        vinculo: 'locatario',
      });
      expect(await vinculoNoBanco(moradorA.uuid)).toBe('locatario');
      expect(await auditoriasDoVinculo(moradorA.uuid)).toEqual([
        {
          user_mail: fx.a.admin.email,
          description: `Vínculo do morador alterado de não informado para locatario. (uuid: ${moradorA.uuid})`,
        },
      ]);
    });

    it('Admin volta o vínculo para nulo (vale como proprietário): 200 e nulo no banco', async () => {
      await knex('usuarios')
        .where({ uuid: moradorA.uuid })
        .update({ vinculo: 'locatario' });

      const res = await patchVinculo(fx.tokens.adminA, moradorA.uuid, {
        vinculo: null,
      }).expect(200);

      expect(res.body.vinculo).toBeNull();
      expect(await vinculoNoBanco(moradorA.uuid)).toBeNull();
    });

    it('Super define o vínculo de um morador de qualquer condomínio: 200', async () => {
      const res = await patchVinculo(fx.tokens.super, fx.b.moradorAtivo.uuid, {
        vinculo: 'proprietario',
      }).expect(200);

      expect(res.body.vinculo).toBe('proprietario');
      expect(await vinculoNoBanco(fx.b.moradorAtivo.uuid)).toBe('proprietario');

      await knex('usuarios')
        .where({ uuid: fx.b.moradorAtivo.uuid })
        .update({ vinculo: null });
    });

    it('Admin de outro condomínio: 403 e nada muda', async () => {
      const res = await patchVinculo(fx.tokens.adminB, moradorA.uuid, {
        vinculo: 'locatario',
      }).expect(403);

      expect(res.body.message).toBe(MENSAGEM_403_CONDOMINIO);
      expect(await vinculoNoBanco(moradorA.uuid)).toBeNull();
    });

    it.each<[string, () => UsuarioFixture, () => string]>([
      [
        'admin define o de uma portaria',
        () => fx.a.portaria,
        () => fx.tokens.adminA,
      ],
      ['super define o de um admin', () => fx.b.admin, () => fx.tokens.super],
    ])(
      'Alvo não é morador (%s): 400 e nada muda',
      async (_rotulo, alvo, token) => {
        const res = await patchVinculo(token(), alvo().uuid, {
          vinculo: 'locatario',
        }).expect(400);

        expect(res.body.message).toBe(MENSAGEM_400_ALVO);
        expect(await vinculoNoBanco(alvo().uuid)).toBeNull();
      },
    );

    it.each<[string, () => string]>([
      ['morador (o próprio)', () => moradorAToken],
      ['portaria', () => fx.tokens.portariaA],
    ])('%s chamando: 403 e nada muda', async (_rotulo, token) => {
      const res = await patchVinculo(token(), moradorA.uuid, {
        vinculo: 'locatario',
      }).expect(403);

      expect(res.body.message).toBe(MENSAGEM_403_PERFIL);
      expect(await vinculoNoBanco(moradorA.uuid)).toBeNull();
    });

    it.each<[string, unknown, string[]]>([
      ['valor desconhecido', { vinculo: 'inquilino' }, [MENSAGEM_400_VALOR]],
      ['corpo sem o campo', {}, [MENSAGEM_400_VALOR]],
      [
        'campo fora do contrato',
        { vinculo: 'locatario', perfil: 'admin' },
        ['property perfil should not exist'],
      ],
    ])('%s: 400 e nada muda', async (_rotulo, corpo, mensagens) => {
      const res = await patchVinculo(
        fx.tokens.adminA,
        moradorA.uuid,
        corpo,
      ).expect(400);

      expect(res.body.message).toEqual(mensagens);
      expect(await vinculoNoBanco(moradorA.uuid)).toBeNull();
    });

    it('usuário inexistente: 404', async () => {
      await patchVinculo(
        fx.tokens.adminA,
        '00000000-0000-4000-8000-000000000000',
        { vinculo: 'locatario' },
      ).expect(404);
    });
  });

  describe('contratos existentes inalterados', () => {
    it('Morador manda vinculo no próprio perfil (PATCH /usuarios/:id): 400, como qualquer campo desconhecido', async () => {
      const res = await comToken(
        moradorAToken,
        http()
          .patch(`/usuarios/${moradorA.uuid}`)
          .send({ vinculo: 'proprietario' }),
      ).expect(400);

      expect(res.body.message).toEqual(['property vinculo should not exist']);
      expect(await vinculoNoBanco(moradorA.uuid)).toBeNull();
    });

    it('Web 1.4.8 aprova morador sem mandar vínculo: aprove-user sem corpo continua 200, e o vínculo continua nulo', async () => {
      const pendente = await inserirUsuarioFixture(knex, fx, {
        perfil: 'morador',
        condominio: fx.condominioB,
        aprovado: false,
        rotulo: 'pendvinc',
      });

      const res = await comToken(
        fx.tokens.adminB,
        http().patch(`/usuarios/${pendente.uuid}/aprove-user`),
      ).expect(200);

      expect(res.body.aproved_at).not.toBeNull();
      expect(res.body.vinculo).toBeNull();
      expect(await vinculoNoBanco(pendente.uuid)).toBeNull();
    });
  });

  describe('vinculo nas respostas de usuário', () => {
    beforeAll(async () => {
      await knex('usuarios')
        .where({ uuid: moradorA.uuid })
        .update({ vinculo: 'locatario' });
    });

    afterAll(async () => {
      await knex('usuarios')
        .where({ uuid: moradorA.uuid })
        .update({ vinculo: null });
    });

    it('admin e super recebem vinculo em GET /usuarios/:id e nas listas', async () => {
      for (const token of [fx.tokens.adminA, fx.tokens.super]) {
        const porId = await comToken(
          token,
          http().get(`/usuarios/${moradorA.uuid}`),
        ).expect(200);
        expect(porId.body.vinculo).toBe('locatario');

        const moradores = await comToken(
          token,
          http().get('/usuarios/moradores'),
        ).expect(200);
        const naLista = (
          moradores.body as Array<{ uuid: string; vinculo?: unknown }>
        ).find((u) => u.uuid === moradorA.uuid);
        expect(naLista?.vinculo).toBe('locatario');
      }
    });

    it('portaria e morador não recebem vinculo: a lista da portaria e o próprio perfil do morador ficam como antes', async () => {
      const daPortaria = await comToken(
        fx.tokens.portariaA,
        http().get('/usuarios/moradores'),
      ).expect(200);
      const naLista = (daPortaria.body as Array<Record<string, unknown>>).find(
        (u) => u.uuid === moradorA.uuid,
      );
      expect(naLista).toBeDefined();
      expect(naLista).not.toHaveProperty('vinculo');

      const proprio = await comToken(
        moradorAToken,
        http().get(`/usuarios/${moradorA.uuid}`),
      ).expect(200);
      expect(proprio.body).not.toHaveProperty('vinculo');
    });
  });
});
