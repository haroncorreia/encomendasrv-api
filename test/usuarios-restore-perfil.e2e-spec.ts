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
import { PerfilE2E } from './utils/e2e-usuarios';

const MENSAGEM_SEM_PERMISSAO_RESTAURAR =
  'Seu perfil não possui permissão para restaurar este usuário.';

/**
 * Restaurar usuário segue a regra de perfil de excluir (spec
 * `isolamento-multitenant-usuarios`, change
 * `admins-e-moradores-por-condominio`, card #259, Issue #221): o `super`
 * restaura qualquer perfil, exceto `super`; o `admin`, só `portaria` e
 * `morador` do próprio condomínio. Os alvos são excluídos do condomínio B.
 */
describe('PATCH /usuarios/:id/restore: regra de perfil da exclusão (#221, e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let jwtService: JwtService;
  let configService: ConfigService;
  let fx: FixtureDoisCondominios;

  const http = () => request(app.getHttpServer());

  /** Usuário excluído no condomínio B (ou sem condomínio). */
  const excluidoNoB = (
    perfil: PerfilE2E,
    rotulo: string,
    semCondominio = false,
  ) =>
    inserirUsuarioFixture(knex, fx, {
      perfil,
      condominio: semCondominio ? null : fx.condominioB,
      aprovado: true,
      excluido: true,
      rotulo,
    });

  const restaurar = (alvo: UsuarioFixture, token: string) =>
    http()
      .patch(`/usuarios/${alvo.uuid}/restore`)
      .set('Authorization', `Bearer ${token}`);

  const continuaExcluido = async (alvo: UsuarioFixture) =>
    (
      await knex('usuarios')
        .where({ uuid: alvo.uuid })
        .first<{ deleted_at: Date | null }>('deleted_at')
    ).deleted_at !== null;

  /** Restaurações auditadas deste alvo. */
  const auditadas = async (alvo: UsuarioFixture) => {
    const [{ total }] = await knex('auditoria')
      .where({ method: 'PATCH', route: `/usuarios/${alvo.uuid}/restore` })
      .count<{ total: number }[]>({ total: '*' });
    return Number(total);
  };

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
  });

  afterAll(async () => {
    // `fx` fica indefinido se a criação falhou (ela já desfaz o que inseriu).
    if (fx) {
      await removerFixtureDoisCondominios(knex, fx);
    }
    await app.close();
    await knex.destroy();
  });

  describe('admin', () => {
    it('Admin tenta restaurar admin: 403, o usuário continua excluído e nada é auditado', async () => {
      const alvo = await excluidoNoB('admin', 'restadmin');

      const res = await restaurar(alvo, fx.tokens.adminB);

      expect(res.status).toBe(403);
      expect((res.body as { message: string }).message).toBe(
        MENSAGEM_SEM_PERMISSAO_RESTAURAR,
      );
      expect(await continuaExcluido(alvo)).toBe(true);
      expect(await auditadas(alvo)).toBe(0);
    });

    it('admin tenta restaurar super vinculado ao próprio condomínio: 403 e continua excluído', async () => {
      const alvo = await excluidoNoB('super', 'restsuperb');

      const res = await restaurar(alvo, fx.tokens.adminB);

      expect(res.status).toBe(403);
      expect((res.body as { message: string }).message).toBe(
        MENSAGEM_SEM_PERMISSAO_RESTAURAR,
      );
      expect(await continuaExcluido(alvo)).toBe(true);
    });

    it('admin tenta restaurar super sem condomínio: 403 (fora do escopo) e continua excluído', async () => {
      const alvo = await excluidoNoB('super', 'restsuperglobal', true);

      await restaurar(alvo, fx.tokens.adminB).expect(403);

      expect(await continuaExcluido(alvo)).toBe(true);
    });

    it.each<PerfilE2E>(['portaria', 'morador'])(
      'Admin restaura %s: 204, volta a ficar ativo e a restauração é auditada',
      async (perfil) => {
        const alvo = await excluidoNoB(perfil, `rest${perfil}`);

        await restaurar(alvo, fx.tokens.adminB).expect(204);

        expect(await continuaExcluido(alvo)).toBe(false);
        expect(await auditadas(alvo)).toBe(1);
      },
    );

    it('admin de outro condomínio continua recebendo 403 para a portaria do B', async () => {
      const alvo = await excluidoNoB('portaria', 'restportoutro');

      await restaurar(alvo, fx.tokens.adminA).expect(403);

      expect(await continuaExcluido(alvo)).toBe(true);
    });
  });

  describe('super', () => {
    it('super não restaura super: 403 e continua excluído', async () => {
      const alvo = await excluidoNoB('super', 'superrestsuper', true);

      const res = await restaurar(alvo, fx.tokens.super);

      expect(res.status).toBe(403);
      expect((res.body as { message: string }).message).toBe(
        MENSAGEM_SEM_PERMISSAO_RESTAURAR,
      );
      expect(await continuaExcluido(alvo)).toBe(true);
    });

    it.each<PerfilE2E>(['admin', 'portaria', 'morador'])(
      'super restaura %s: 204 e volta a ficar ativo',
      async (perfil) => {
        const alvo = await excluidoNoB(perfil, `superrest${perfil}`);

        await restaurar(alvo, fx.tokens.super).expect(204);

        expect(await continuaExcluido(alvo)).toBe(false);
      },
    );
  });

  it('a exclusão continua com a mesma regra: admin não exclui admin, exclui portaria; super não exclui super', async () => {
    const adminAtivo = await inserirUsuarioFixture(knex, fx, {
      perfil: 'admin',
      condominio: fx.condominioB,
      aprovado: true,
      rotulo: 'deladmin',
    });
    const portariaAtiva = await inserirUsuarioFixture(knex, fx, {
      perfil: 'portaria',
      condominio: fx.condominioB,
      aprovado: true,
      rotulo: 'delportaria',
    });
    const outroSuper = await inserirUsuarioFixture(knex, fx, {
      perfil: 'super',
      condominio: null,
      aprovado: true,
      rotulo: 'delsuper',
    });
    const excluir = (alvo: UsuarioFixture, token: string) =>
      http()
        .delete(`/usuarios/${alvo.uuid}`)
        .set('Authorization', `Bearer ${token}`);

    await excluir(adminAtivo, fx.tokens.adminB).expect(403);
    await excluir(portariaAtiva, fx.tokens.adminB).expect(204);
    await excluir(outroSuper, fx.tokens.super).expect(403);
    // O próprio usuário continua podendo se excluir.
    await excluir(
      adminAtivo,
      tokenDoUsuarioFixture(jwtService, configService, adminAtivo),
    ).expect(204);
  });
});
