import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { Knex } from 'knex';
import {
  AcessoCondominioService,
  CondominioInativoException,
} from '../../common/tenant/acesso-condominio.service';
import { Perfil } from '../../usuarios/enums/perfil.enum';
import { UsuariosService } from '../../usuarios/usuarios.service';
import { JwtPayload } from '../interfaces/jwt-payload.interface';
import { TrocaDeSenhaObrigatoriaException } from '../troca-de-senha-obrigatoria';
import { JwtStrategy } from './jwt.strategy';

/**
 * Sessão em andamento (specs `validacao-sessao-jwt` e
 * `bloqueio-condominio-inativo`, card #192): o `validate` relê o usuário e o
 * condomínio dele numa consulta só, a cada requisição.
 */
describe('JwtStrategy.validate', () => {
  const MENSAGEM_REVOGADO =
    'Sessão inválida: acesso revogado ou conta removida.';

  const payload = (perfil: Perfil): JwtPayload => ({
    sub: `uuid-${perfil}`,
    nome: 'Usuário Teste',
    email: `${perfil}@teste.com`,
    perfil,
  });

  /** Linha de `findParaSessao`: usuário com o condomínio do LEFT JOIN. */
  const daSessao = (
    perfil: Perfil,
    extra: Partial<{
      uuid_condominio: string | null;
      aproved_at: Date | null;
      condominio_status: string | null;
      condominio_deleted_at: Date | null;
      deve_trocar_senha: boolean | number;
      senha_provisoria_expira_em: Date | null;
    }> = {},
  ) => ({
    uuid: `uuid-${perfil}`,
    perfil,
    uuid_condominio: 'condo-a',
    aproved_at: new Date('2026-01-01T00:00:00Z'),
    // Como o MariaDB devolve: 0/1 e data nula para quem não tem provisória.
    deve_trocar_senha: 0,
    senha_provisoria_expira_em: null,
    condominio_status: 'ativo',
    condominio_deleted_at: null,
    ...extra,
  });

  /**
   * Requisição como o Express a entrega ao strategy. Sem `versao`, é a de um
   * app antigo (1.1.0 a 1.4.4) ou da web 1.4.4, que não mandam o header.
   */
  const requisicao = (
    opcoes: { versao?: string; metodo?: string; url?: string } = {},
  ): Request => {
    const { versao, metodo = 'GET', url = '/encomendas' } = opcoes;
    return {
      method: metodo,
      url,
      originalUrl: url,
      headers: versao === undefined ? {} : { 'x-app-version': versao },
    } as unknown as Request;
  };

  let findParaSessao: jest.Mock;
  let findByIdInterno: jest.Mock;
  let strategy: JwtStrategy;

  beforeEach(() => {
    findParaSessao = jest.fn();
    findByIdInterno = jest.fn();
    const configService = {
      get: jest.fn((chave: string) =>
        chave === 'JWT_SECRET' ? 's'.repeat(32) : undefined,
      ),
    } as unknown as ConfigService;
    // `usuarioBloqueado` não consulta o banco: a conexão fica proibida.
    const acesso = new AcessoCondominioService(
      jest.fn(() => {
        throw new Error('A sessão não deveria fazer consulta extra.');
      }) as unknown as Knex,
    );

    strategy = new JwtStrategy(
      configService,
      { findParaSessao, findByIdInterno } as unknown as UsuariosService,
      acesso,
    );
  });

  /** Exceção do `validate` (falha o teste se ele resolver). */
  async function erroDe(
    token: JwtPayload,
    req: Request = requisicao(),
  ): Promise<Error> {
    const erro = await strategy.validate(req, token).then(
      () => undefined,
      (e: Error) => e,
    );
    if (!erro) {
      throw new Error('Era esperada uma exceção, mas o validate resolveu.');
    }
    return erro;
  }

  it.each([Perfil.ADMIN, Perfil.PORTARIA, Perfil.MORADOR, Perfil.SUPER])(
    '%s aprovado de condomínio ativo: devolve o payload, com uma consulta só por requisição',
    async (perfil) => {
      findParaSessao.mockResolvedValue(daSessao(perfil));

      await expect(
        strategy.validate(requisicao(), payload(perfil)),
      ).resolves.toEqual(payload(perfil));
      expect(findParaSessao).toHaveBeenCalledTimes(1);
      expect(findParaSessao).toHaveBeenCalledWith(`uuid-${perfil}`);
      expect(findByIdInterno).not.toHaveBeenCalled();
    },
  );

  it('revogado (aproved_at nulo): 401 com a mensagem de sempre, sem codigo', async () => {
    findParaSessao.mockResolvedValue(
      daSessao(Perfil.MORADOR, { aproved_at: null }),
    );

    const erro = await erroDe(payload(Perfil.MORADOR));

    expect(erro).toBeInstanceOf(UnauthorizedException);
    expect(erro).not.toBeInstanceOf(CondominioInativoException);
    expect(erro.message).toBe(MENSAGEM_REVOGADO);
  });

  it('removido (soft delete, não encontrado): 401 com a mensagem de sempre', async () => {
    findParaSessao.mockResolvedValue(undefined);

    const erro = await erroDe(payload(Perfil.ADMIN));

    expect(erro).toBeInstanceOf(UnauthorizedException);
    expect(erro).not.toBeInstanceOf(CondominioInativoException);
    expect(erro.message).toBe(MENSAGEM_REVOGADO);
  });

  it('revogado de condomínio suspenso: a mensagem de revogado vem primeiro', async () => {
    findParaSessao.mockResolvedValue(
      daSessao(Perfil.MORADOR, {
        aproved_at: null,
        condominio_status: 'suspenso',
      }),
    );

    const erro = await erroDe(payload(Perfil.MORADOR));

    expect(erro).not.toBeInstanceOf(CondominioInativoException);
    expect(erro.message).toBe(MENSAGEM_REVOGADO);
  });

  it.each([Perfil.ADMIN, Perfil.PORTARIA, Perfil.MORADOR])(
    'Token emitido antes da suspensão (%s): condomínio suspenso dá CondominioInativoException',
    async (perfil) => {
      findParaSessao.mockResolvedValue(
        daSessao(perfil, { condominio_status: 'suspenso' }),
      );

      expect(await erroDe(payload(perfil))).toBeInstanceOf(
        CondominioInativoException,
      );
    },
  );

  it('condomínio excluído dá CondominioInativoException, mesmo com status ativo', async () => {
    findParaSessao.mockResolvedValue(
      daSessao(Perfil.MORADOR, {
        condominio_status: 'ativo',
        condominio_deleted_at: new Date(),
      }),
    );

    expect(await erroDe(payload(Perfil.MORADOR))).toBeInstanceOf(
      CondominioInativoException,
    );
  });

  it('Super gere condomínio suspenso: o super vinculado a condomínio suspenso passa', async () => {
    findParaSessao.mockResolvedValue(
      daSessao(Perfil.SUPER, { condominio_status: 'suspenso' }),
    );

    await expect(
      strategy.validate(requisicao(), payload(Perfil.SUPER)),
    ).resolves.toEqual(payload(Perfil.SUPER));
  });

  it('o perfil que decide é o do cadastro: token com perfil super de um admin de condomínio suspenso é bloqueado', async () => {
    findParaSessao.mockResolvedValue(
      daSessao(Perfil.ADMIN, { condominio_status: 'suspenso' }),
    );

    expect(await erroDe(payload(Perfil.SUPER))).toBeInstanceOf(
      CondominioInativoException,
    );
  });

  it.each([
    [Perfil.ADMIN, Perfil.PORTARIA],
    [Perfil.PORTARIA, Perfil.ADMIN],
    [Perfil.SUPER, Perfil.ADMIN],
    [Perfil.ADMIN, Perfil.MORADOR],
  ])(
    'Perfil efetivo é o do banco (#222): token %s de quem hoje é %s devolve o perfil do banco',
    async (perfilDoToken, perfilDoBanco) => {
      findParaSessao.mockResolvedValue(daSessao(perfilDoBanco));

      await expect(
        strategy.validate(requisicao(), payload(perfilDoToken)),
      ).resolves.toEqual({ ...payload(perfilDoToken), perfil: perfilDoBanco });
    },
  );

  it('usuário sem condomínio passa', async () => {
    findParaSessao.mockResolvedValue(
      daSessao(Perfil.PORTARIA, {
        uuid_condominio: null,
        condominio_status: null,
      }),
    );

    await expect(
      strategy.validate(requisicao(), payload(Perfil.PORTARIA)),
    ).resolves.toEqual(payload(Perfil.PORTARIA));
  });

  /**
   * Troca obrigatória da senha provisória (spec
   * `cadastro-moradores-pelo-admin`, card #259, decisão 5 do design): só para
   * quem manda `X-App-Version`, e com as rotas de troca e de sessão liberadas.
   */
  describe('troca obrigatória (card #259)', () => {
    const CORPO_DO_403 = {
      statusCode: 403,
      error: 'Forbidden',
      message: 'Troque a senha provisória para continuar.',
      codigo: 'TROCA_DE_SENHA_OBRIGATORIA',
    };

    const comProvisoria = (extra: Parameters<typeof daSessao>[1] = {}) =>
      daSessao(Perfil.MORADOR, {
        deve_trocar_senha: 1,
        senha_provisoria_expira_em: new Date(Date.now() + 86_400_000),
        ...extra,
      });

    it('App novo com senha provisória: 403 TROCA_DE_SENHA_OBRIGATORIA, com o corpo do contrato', async () => {
      findParaSessao.mockResolvedValue(comProvisoria());

      const erro = await erroDe(
        payload(Perfil.MORADOR),
        requisicao({ versao: '1.5.0', url: '/encomendas?paginate=true' }),
      );

      expect(erro).toBeInstanceOf(ForbiddenException);
      expect(erro).toBeInstanceOf(TrocaDeSenhaObrigatoriaException);
      expect((erro as ForbiddenException).getResponse()).toEqual(CORPO_DO_403);
      expect(findParaSessao).toHaveBeenCalledTimes(1);
    });

    it('App antigo com senha provisória (sem o header): atende normalmente', async () => {
      findParaSessao.mockResolvedValue(comProvisoria());

      await expect(
        strategy.validate(requisicao(), payload(Perfil.MORADOR)),
      ).resolves.toEqual(payload(Perfil.MORADOR));
    });

    it.each(['', '   '])(
      'header vazio (%j) vale como ausente: atende normalmente',
      async (versao) => {
        findParaSessao.mockResolvedValue(comProvisoria());

        await expect(
          strategy.validate(requisicao({ versao }), payload(Perfil.MORADOR)),
        ).resolves.toEqual(payload(Perfil.MORADOR));
      },
    );

    it('sem troca pendente, o app novo é atendido normalmente', async () => {
      findParaSessao.mockResolvedValue(
        daSessao(Perfil.MORADOR, { deve_trocar_senha: 0 }),
      );

      await expect(
        strategy.validate(
          requisicao({ versao: '1.5.0' }),
          payload(Perfil.MORADOR),
        ),
      ).resolves.toEqual(payload(Perfil.MORADOR));
    });

    it.each([
      ['POST', '/usuarios/update-password'],
      ['GET', '/authenticate/validate-token'],
      ['POST', '/authenticate/refresh-token'],
      ['POST', '/authenticate/check-password'],
      ['POST', '/device-tokens'],
      ['DELETE', '/device-tokens/fcm-token-123'],
      ['GET', '/authenticate/validate-token?origem=boot'],
      ['POST', '/usuarios/update-password/'],
    ])('rota liberada com a troca pendente: %s %s', async (metodo, url) => {
      findParaSessao.mockResolvedValue(comProvisoria());

      await expect(
        strategy.validate(
          requisicao({ versao: '1.5.0', metodo, url }),
          payload(Perfil.MORADOR),
        ),
      ).resolves.toEqual(payload(Perfil.MORADOR));
    });

    it.each([
      ['GET', '/encomendas'],
      ['PATCH', '/usuarios/0b7c7c55-5d8b-4bb0-9d63-6f2d1f0f9a10'],
      ['GET', '/usuarios/update-password'],
      ['POST', '/usuarios/update-password-extra'],
      ['GET', '/device-tokens'],
      ['DELETE', '/device-tokens/a/b'],
      ['POST', '/authenticate/check-password/outra'],
      ['GET', '/modulos/ativos'],
    ])('rota fora da lista: %s %s responde 403', async (metodo, url) => {
      findParaSessao.mockResolvedValue(comProvisoria());

      expect(
        await erroDe(
          payload(Perfil.MORADOR),
          requisicao({ versao: '1.5.0', metodo, url }),
        ),
      ).toBeInstanceOf(TrocaDeSenhaObrigatoriaException);
    });

    it('revogado com a troca pendente: o 401 de revogado vem primeiro', async () => {
      findParaSessao.mockResolvedValue(comProvisoria({ aproved_at: null }));

      const erro = await erroDe(
        payload(Perfil.MORADOR),
        requisicao({ versao: '1.5.0' }),
      );

      expect(erro).toBeInstanceOf(UnauthorizedException);
      expect(erro.message).toBe(MENSAGEM_REVOGADO);
    });

    it('condomínio suspenso com a troca pendente: o 401 CONDOMINIO_INATIVO vem primeiro', async () => {
      findParaSessao.mockResolvedValue(
        comProvisoria({ condominio_status: 'suspenso' }),
      );

      expect(
        await erroDe(payload(Perfil.MORADOR), requisicao({ versao: '1.5.0' })),
      ).toBeInstanceOf(CondominioInativoException);
    });

    it('provisória vencida não derruba a sessão aberta do app antigo (fora do escopo)', async () => {
      findParaSessao.mockResolvedValue(
        comProvisoria({ senha_provisoria_expira_em: new Date(0) }),
      );

      await expect(
        strategy.validate(requisicao(), payload(Perfil.MORADOR)),
      ).resolves.toEqual(payload(Perfil.MORADOR));
    });
  });
});
