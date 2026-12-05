import { Logger } from '@nestjs/common';
import { Knex } from 'knex';
import { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { privacidadeSemMascara } from '../../test/utils/privacidade-sem-mascara';
import { Perfil } from '../usuarios/enums/perfil.enum';
import { DeviceTokensService } from './device-tokens.service';
import { DeviceTokenPlatform } from './enums/device-token-platform.enum';

/**
 * Dono do token do aparelho (spec `push-dispositivos`, card #67): o token é da
 * instalação do app, então `POST /device-tokens` o transfere para quem chama,
 * sem recusar, e a troca de dono fica registrada no log com o estado anterior
 * do token, sem o token completo. Token que o dono anterior ainda tinha ativo
 * vai em `warn`; já removido (logout) ou invalidado pelo FCM, em `log`. O
 * banco é uma tabela `device_tokens` em memória.
 */
describe('DeviceTokensService.upsert: dono do token e log de reatribuição', () => {
  type Linha = Record<string, unknown>;

  const AGORA = new Date('2026-12-03T12:00:00Z');
  const TOKEN =
    'cXyZ0123456789:APA91bTokenCompletoQueNaoPodeIrParaOLogDeJeitoNenhum';

  const usuario = (sub: string): JwtPayload => ({
    sub,
    nome: `Usuário ${sub}`,
    email: `${sub}@teste.com`,
    perfil: Perfil.MORADOR,
  });
  const USUARIO_A = usuario('uuid-usuario-a');
  const USUARIO_B = usuario('uuid-usuario-b');

  const dto = { token: TOKEN, platform: DeviceTokenPlatform.ANDROID };

  const registroDoUsuarioA = (extra: Linha = {}): Linha => ({
    uuid: 'uuid-da-linha-do-token',
    uuid_usuario: USUARIO_A.sub,
    token: TOKEN,
    platform: DeviceTokenPlatform.ANDROID,
    app_version: '1.3.0',
    ultimo_uso_em: AGORA,
    invalido_em: null,
    deleted_at: null,
    deleted_by: null,
    ...extra,
  });

  let linhas: Linha[];
  /** `Logger.warn`: troca de dono de um token que ainda estava ativo. */
  let aviso: jest.SpyInstance;
  /** `Logger.log`: troca de dono de um token removido ou inválido. */
  let informacao: jest.SpyInstance;
  let service: DeviceTokensService;

  /** Conexão em memória: `where` por objeto, `first`, `update` e `insert`. */
  function bancoEmMemoria(): jest.Mock {
    return jest.fn((tabela: string) => {
      if (tabela !== 'device_tokens') {
        throw new Error(`Tabela não simulada: ${tabela}`);
      }
      let resultado = [...linhas];
      const builder = {
        where: (criterio: Linha) => {
          resultado = resultado.filter((linha) =>
            Object.entries(criterio).every(
              ([coluna, valor]) => linha[coluna] === valor,
            ),
          );
          return builder;
        },
        // Como o banco, devolve uma cópia: o `update` não muda o que já foi lido.
        first: () =>
          Promise.resolve(resultado[0] ? { ...resultado[0] } : undefined),
        update: (dados: Linha) => {
          resultado.forEach((linha) => Object.assign(linha, dados));
          return Promise.resolve(resultado.length);
        },
        insert: (linha: Linha) => {
          linhas.push({ deleted_at: null, deleted_by: null, ...linha });
          return Promise.resolve([1]);
        },
      };
      return builder;
    });
  }

  beforeEach(() => {
    linhas = [];
    service = new DeviceTokensService(
      bancoEmMemoria() as unknown as Knex,
      privacidadeSemMascara,
    );
    aviso = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    informacao = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  /** Todos os textos que o spy de log recebeu. */
  const textosDe = (spy: jest.SpyInstance) =>
    spy.mock.calls.map((chamada) =>
      (chamada as unknown[]).map(String).join(' '),
    );

  it('token novo: grava para quem chama e não gera aviso no log', async () => {
    const registro = await service.upsert(dto, USUARIO_A);

    expect(registro).toMatchObject({
      uuid_usuario: USUARIO_A.sub,
      token: TOKEN,
      platform: DeviceTokenPlatform.ANDROID,
    });
    expect(linhas).toHaveLength(1);
    expect(aviso).not.toHaveBeenCalled();
    expect(informacao).not.toHaveBeenCalled();
  });

  it('re-registro pelo mesmo usuário: atualiza o mesmo registro e não gera aviso no log', async () => {
    linhas.push(registroDoUsuarioA());

    const registro = await service.upsert(
      { ...dto, app_version: '1.4.4' },
      USUARIO_A,
    );

    expect(registro).toMatchObject({
      uuid: 'uuid-da-linha-do-token',
      uuid_usuario: USUARIO_A.sub,
      app_version: '1.4.4',
    });
    expect(linhas).toHaveLength(1);
    expect(aviso).not.toHaveBeenCalled();
    expect(informacao).not.toHaveBeenCalled();
  });

  it('token ativo de outro usuário: passa a quem chama, sem recusar, e o log (warn) traz a linha do token, o estado anterior e os dois usuários, sem o token', async () => {
    linhas.push(registroDoUsuarioA());

    const registro = await service.upsert(dto, USUARIO_B);

    expect(registro).toMatchObject({
      uuid: 'uuid-da-linha-do-token',
      uuid_usuario: USUARIO_B.sub,
      token: TOKEN,
      invalido_em: null,
      deleted_at: null,
    });
    expect(linhas).toHaveLength(1);

    expect(aviso).toHaveBeenCalledTimes(1);
    expect(informacao).not.toHaveBeenCalled();
    const [texto] = textosDe(aviso);
    expect(texto).toContain('uuid-da-linha-do-token');
    expect(texto).toContain('estado anterior: ativo');
    expect(texto).toContain(USUARIO_A.sub);
    expect(texto).toContain(USUARIO_B.sub);
    expect(texto).not.toContain(TOKEN);
    expect(texto).not.toContain(USUARIO_A.email);
    expect(texto).not.toContain(USUARIO_B.email);
  });

  it.each([
    ['removido no logout do dono anterior', 'removido', { deleted_at: AGORA }],
    ['marcado como inválido pelo FCM', 'inválido', { invalido_em: AGORA }],
    [
      'removido e também marcado como inválido',
      'removido',
      { deleted_at: AGORA, invalido_em: AGORA },
    ],
  ])(
    'token %s: o novo dono o reativa e a troca vai para o log (nível log, não warn) com o estado anterior "%s"',
    async (_rotulo, estadoNoLog, estadoDoToken) => {
      linhas.push(registroDoUsuarioA(estadoDoToken));

      const registro = await service.upsert(dto, USUARIO_B);

      expect(registro).toMatchObject({
        uuid_usuario: USUARIO_B.sub,
        invalido_em: null,
        deleted_at: null,
        deleted_by: null,
      });
      expect(aviso).not.toHaveBeenCalled();
      expect(informacao).toHaveBeenCalledTimes(1);
      const [texto] = textosDe(informacao);
      expect(texto).toContain('uuid-da-linha-do-token');
      expect(texto).toContain(`estado anterior: ${estadoNoLog}`);
      expect(texto).toContain(USUARIO_A.sub);
      expect(texto).toContain(USUARIO_B.sub);
      expect(texto).not.toContain(TOKEN);
      expect(texto).not.toContain(USUARIO_A.email);
      expect(texto).not.toContain(USUARIO_B.email);
    },
  );
});
