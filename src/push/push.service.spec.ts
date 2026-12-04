import { Logger } from '@nestjs/common';
import type admin from 'firebase-admin';
import { Knex } from 'knex';
import { PushPayload } from './interfaces/push-payload.interface';
import { PushService } from './push.service';

/**
 * Quem pode receber push (spec `push-dispositivos`, change
 * `push-somente-para-usuarios-ativos`, Issue #229): só os tokens de usuários
 * com acesso ativo, o mesmo critério do `JwtStrategy` (não excluído e
 * aprovado). O banco é simulado em memória, com `device_tokens` e `usuarios` e
 * só o que o envio consulta (inclusive o erro de coluna ambígua que o MariaDB
 * dá num JOIN com `deleted_at` sem qualificar); o Firebase é falso e guarda o
 * que recebeu. O SQL de verdade é conferido no e2e `push-dispositivos`.
 */
describe('PushService: push só para usuários com acesso ativo', () => {
  type Linha = Record<string, unknown>;
  type Tabelas = Record<string, Linha[]>;

  const AGORA = new Date();

  const PAYLOAD: PushPayload = {
    title: 'Encomenda aguardando retirada',
    body: 'Sua encomenda #12345 está aguardando retirada na portaria.',
    data: { tipo: 'ENCOMENDA_LEMBRETE', deep_link: '/app/encomendas/minhas' },
  };

  const usuario = (
    uuid: string,
    acesso: 'ativo' | 'revogado' | 'excluido' | 'excluido-e-revogado' = 'ativo',
  ): Linha => ({
    uuid,
    aproved_at:
      acesso === 'revogado' || acesso === 'excluido-e-revogado' ? null : AGORA,
    deleted_at:
      acesso === 'excluido' || acesso === 'excluido-e-revogado' ? AGORA : null,
  });

  const dispositivo = (
    uuid: string,
    uuidUsuario: string,
    token: string,
    estado: { invalido?: boolean; removido?: boolean } = {},
  ): Linha => ({
    uuid,
    uuid_usuario: uuidUsuario,
    token,
    invalido_em: estado.invalido ? AGORA : null,
    deleted_at: estado.removido ? AGORA : null,
  });

  interface Alteracao {
    tabela: string;
    uuids: unknown[];
    dados: Linha;
  }

  /**
   * Conexão em memória com o subconjunto do query builder que o envio usa.
   * Cada linha do resultado guarda as linhas de cada tabela da consulta, para
   * resolver `tabela.coluna`; coluna sem tabela que existe em mais de uma
   * tabela da consulta é erro, como no MariaDB.
   */
  function bancoEmMemoria(tabelas: Tabelas, alteracoes: Alteracao[]) {
    return jest.fn((tabelaBase: string) => {
      if (!(tabelaBase in tabelas)) {
        throw new Error(`Tabela não simulada: ${tabelaBase}`);
      }

      const nomes = [tabelaBase];
      let linhas: Record<string, Linha>[] = tabelas[tabelaBase].map(
        (linha) => ({ [tabelaBase]: linha }),
      );
      let colunas: string[] | null = null;
      let alteracao: Linha | null = null;

      const valor = (linha: Record<string, Linha>, coluna: string): unknown => {
        const [tabela, nome] = coluna.includes('.')
          ? coluna.split('.')
          : [null, coluna];
        const donas = tabela
          ? [tabela]
          : nomes.filter((candidata) => nome in linha[candidata]);

        if (donas.length > 1) {
          throw new Error(`Column '${nome}' is ambiguous`);
        }
        if (donas.length === 0 || !(nome in (linha[donas[0]] ?? {}))) {
          throw new Error(`Unknown column '${coluna}'`);
        }
        return linha[donas[0]][nome];
      };

      const builder = {
        join: (outra: string, esquerda: string, direita: string) => {
          nomes.push(outra);
          linhas = linhas.flatMap((linha) =>
            tabelas[outra]
              .map((candidata) => ({ ...linha, [outra]: candidata }))
              .filter(
                (combinada) =>
                  valor(combinada, esquerda) === valor(combinada, direita),
              ),
          );
          return builder;
        },
        whereIn: (coluna: string, valores: unknown[]) => {
          linhas = linhas.filter((linha) =>
            valores.includes(valor(linha, coluna)),
          );
          return builder;
        },
        whereNull: (coluna: string) => {
          linhas = linhas.filter((linha) => valor(linha, coluna) == null);
          return builder;
        },
        whereNotNull: (coluna: string) => {
          linhas = linhas.filter((linha) => valor(linha, coluna) != null);
          return builder;
        },
        select: (...selecionadas: string[]) => {
          colunas = selecionadas;
          return builder;
        },
        update: (dados: Linha) => {
          alteracao = dados;
          return builder;
        },
        // O `await` do query builder do knex também passa por `then`.
        then: (
          resolver: (resultado: unknown) => unknown,
          rejeitar: (erro: unknown) => unknown,
        ) =>
          new Promise((ok) => {
            if (alteracao) {
              alteracoes.push({
                tabela: tabelaBase,
                uuids: linhas.map((linha) => linha[tabelaBase].uuid),
                dados: alteracao,
              });
              linhas.forEach((linha) =>
                Object.assign(linha[tabelaBase], alteracao),
              );
              ok(linhas.length);
              return;
            }
            ok(
              linhas.map((linha) =>
                colunas
                  ? Object.fromEntries(
                      colunas.map((coluna) => [
                        coluna.split('.').pop(),
                        valor(linha, coluna),
                      ]),
                    )
                  : linha[tabelaBase],
              ),
            );
          }).then(resolver, rejeitar),
      };
      return builder;
    });
  }

  let tabelas: Tabelas;
  let alteracoes: Alteracao[];
  let enviar: jest.Mock;
  let erroLogado: jest.SpyInstance;
  let service: PushService;

  const montarService = (knex: unknown) => {
    enviar = jest.fn((mensagem: { tokens: string[] }) =>
      Promise.resolve({
        successCount: mensagem.tokens.length,
        failureCount: 0,
        responses: mensagem.tokens.map(() => ({ success: true })),
      }),
    );
    const firebase = {
      messaging: () => ({ sendEachForMulticast: enviar }),
    } as unknown as admin.app.App;

    return new PushService(knex as Knex, firebase);
  };

  /** Tokens que chegaram ao Firebase, de todas as chamadas. */
  const tokensEnviados = (): string[] =>
    enviar.mock.calls.flatMap(
      ([mensagem]) => (mensagem as { tokens: string[] }).tokens,
    );

  beforeEach(() => {
    tabelas = {
      usuarios: [
        usuario('u-ativo'),
        usuario('u-ativo-2'),
        usuario('u-revogado', 'revogado'),
        usuario('u-excluido', 'excluido'),
        usuario('u-excluido-e-revogado', 'excluido-e-revogado'),
      ],
      device_tokens: [
        dispositivo('d-ativo', 'u-ativo', 'token-ativo'),
        dispositivo('d-ativo-2', 'u-ativo-2', 'token-ativo-2'),
        dispositivo('d-revogado', 'u-revogado', 'token-revogado'),
        dispositivo('d-excluido', 'u-excluido', 'token-excluido'),
        dispositivo(
          'd-excluido-e-revogado',
          'u-excluido-e-revogado',
          'token-excluido-e-revogado',
        ),
        dispositivo('d-ativo-invalido', 'u-ativo', 'token-ativo-invalido', {
          invalido: true,
        }),
        dispositivo('d-ativo-removido', 'u-ativo', 'token-ativo-removido', {
          removido: true,
        }),
      ],
    };
    alteracoes = [];
    service = montarService(bancoEmMemoria(tabelas, alteracoes));

    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    erroLogado = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('Usuário ativo continua recebendo: o token vai ao Firebase com a mensagem de sempre', async () => {
    await service.sendToUsers(['u-ativo'], PAYLOAD);

    expect(enviar).toHaveBeenCalledTimes(1);
    expect(enviar).toHaveBeenCalledWith(
      expect.objectContaining({
        tokens: ['token-ativo'],
        notification: { title: PAYLOAD.title, body: PAYLOAD.body },
        data: PAYLOAD.data,
      }),
    );
  });

  it('Usuário revogado (aproved_at nulo) não recebe, e os ativos pedidos junto continuam recebendo', async () => {
    await service.sendToUsers(['u-ativo', 'u-revogado', 'u-ativo-2'], PAYLOAD);

    expect(tokensEnviados().sort()).toEqual(['token-ativo', 'token-ativo-2']);
  });

  it.each([
    ['excluído (deleted_at preenchido)', 'u-excluido', 'token-excluido'],
    [
      'excluído e revogado',
      'u-excluido-e-revogado',
      'token-excluido-e-revogado',
    ],
  ])(
    'Usuário %s não recebe, e o ativo pedido junto continua recebendo',
    async (_rotulo, uuid, tokenDoUsuario) => {
      await service.sendToUsers(['u-ativo', uuid], PAYLOAD);

      expect(tokensEnviados()).toEqual(['token-ativo']);
      expect(tokensEnviados()).not.toContain(tokenDoUsuario);
    },
  );

  it('Se ninguém dos pedidos tem acesso ativo, o Firebase nem é chamado', async () => {
    await service.sendToUsers(
      ['u-revogado', 'u-excluido', 'u-excluido-e-revogado'],
      PAYLOAD,
    );

    expect(enviar).not.toHaveBeenCalled();
  });

  it('sendToUser (usado pelos avisos de encomenda) também respeita o acesso', async () => {
    await service.sendToUser('u-revogado', PAYLOAD);
    await service.sendToUser('u-excluido', PAYLOAD);
    expect(enviar).not.toHaveBeenCalled();

    await service.sendToUser('u-ativo', PAYLOAD);
    expect(tokensEnviados()).toEqual(['token-ativo']);
  });

  it('Mantém os filtros do token: inválido ou removido não recebe, mesmo de usuário ativo', async () => {
    await service.sendToUsers(['u-ativo'], PAYLOAD);

    expect(tokensEnviados()).toEqual(['token-ativo']);
  });

  it('Não altera dados: o revogado reaprovado volta a receber no mesmo token', async () => {
    await service.sendToUsers(['u-revogado'], PAYLOAD);
    expect(enviar).not.toHaveBeenCalled();

    tabelas.usuarios.find((u) => u.uuid === 'u-revogado')!.aproved_at = AGORA;
    await service.sendToUsers(['u-revogado'], PAYLOAD);

    expect(tokensEnviados()).toEqual(['token-revogado']);
    expect(alteracoes).toEqual([]);
  });

  it('Não altera dados: o excluído restaurado volta a receber no mesmo token', async () => {
    await service.sendToUsers(['u-excluido'], PAYLOAD);
    expect(enviar).not.toHaveBeenCalled();

    tabelas.usuarios.find((u) => u.uuid === 'u-excluido')!.deleted_at = null;
    await service.sendToUsers(['u-excluido'], PAYLOAD);

    expect(tokensEnviados()).toEqual(['token-excluido']);
    expect(alteracoes).toEqual([]);
  });

  it('Token que o FCM recusa como não registrado continua sendo marcado como inválido', async () => {
    enviar.mockResolvedValueOnce({
      successCount: 0,
      failureCount: 1,
      responses: [
        {
          success: false,
          error: {
            code: 'messaging/registration-token-not-registered',
            message: 'Requested entity was not found.',
          },
        },
      ],
    });

    await service.sendToUsers(['u-ativo'], PAYLOAD);

    expect(alteracoes).toEqual([
      {
        tabela: 'device_tokens',
        uuids: ['d-ativo'],
        dados: expect.objectContaining({
          invalido_em: expect.any(Date) as Date,
          updated_by: 'system@push',
        }) as Linha,
      },
    ]);

    // Já marcado como inválido, o token sai do envio seguinte.
    enviar.mockClear();
    await service.sendToUsers(['u-ativo'], PAYLOAD);
    expect(enviar).not.toHaveBeenCalled();
  });

  it('Falha ao consultar os tokens: registra o erro, não propaga e não chama o Firebase', async () => {
    service = montarService(
      jest.fn(() => {
        throw new Error('banco fora do ar');
      }),
    );

    await expect(
      service.sendToUsers(['u-ativo'], PAYLOAD),
    ).resolves.toBeUndefined();

    expect(enviar).not.toHaveBeenCalled();
    expect(erroLogado).toHaveBeenCalledWith(
      'Falha ao buscar device_tokens para envio de push.',
      expect.any(String),
    );
  });
});
