import { Knex } from 'knex';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { Perfil } from '../../usuarios/enums/perfil.enum';
import { AUTORIA_PLATAFORMA } from './privacidade.constants';
import { PrivacidadeRespostaService } from './privacidade-resposta.service';

/**
 * Autoria do `super` mascarada como plataforma para quem não é `super` (spec
 * `privacidade-dados-em-respostas`, card #239, Issue #230). O banco é uma
 * tabela `usuarios` em memória, que compara texto sem diferenciar maiúsculas,
 * como a collation `utf8mb4_unicode_ci` do MariaDB.
 */
describe('PrivacidadeRespostaService.mascararAutoria', () => {
  type Linha = Record<string, unknown>;

  const SUPER: Linha = {
    uuid: 'uuid-super',
    email: 'dono@plataforma.com',
    perfil: Perfil.SUPER,
    deleted_at: null,
  };
  const SUPER_EXCLUIDO: Linha = {
    uuid: 'uuid-super-excluido',
    email: 'antigo@plataforma.com',
    perfil: Perfil.SUPER,
    deleted_at: new Date('2026-11-01T00:00:00Z'),
  };
  const ADMIN: Linha = {
    uuid: 'uuid-admin',
    email: 'admin@condominio.com',
    perfil: Perfil.ADMIN,
    deleted_at: null,
  };
  const PORTEIRO: Linha = {
    uuid: 'uuid-porteiro',
    email: 'porteiro@condominio.com',
    perfil: Perfil.PORTARIA,
    deleted_at: null,
  };

  const chamador = (
    perfil: Perfil,
    sub = 'uuid-chamador',
    email = 'chamador@condominio.com',
  ): JwtPayload => ({ sub, nome: 'Chamador Teste', email, perfil });

  const igualSemCaixa = (a: unknown, b: unknown) =>
    typeof a === 'string' &&
    typeof b === 'string' &&
    a.toLowerCase() === b.toLowerCase();

  /**
   * Conexão em memória com o subconjunto do query builder que o helper usa:
   * `where` por coluna ou por grupo (`whereIn`/`orWhereIn`), `whereNull` e
   * `select`. Um `whereNull('deleted_at')` seria honrado, e o super excluído
   * sumiria do resultado.
   */
  function bancoEmMemoria(usuarios: Linha[]): jest.Mock {
    return jest.fn((tabela: string) => {
      if (tabela !== 'usuarios') {
        throw new Error(`Tabela não simulada: ${tabela}`);
      }

      const filtros: ((linha: Linha) => boolean)[] = [];
      const where = (
        colunaOuGrupo: string | ((grupo: unknown) => void),
        valor?: unknown,
      ) => {
        if (typeof colunaOuGrupo === 'function') {
          const alternativas: ((linha: Linha) => boolean)[] = [];
          const emLista = (coluna: string, valores: unknown[]) =>
            alternativas.push((linha) =>
              valores.some((v) => igualSemCaixa(linha[coluna], v)),
            );
          const grupo = {
            whereIn: (coluna: string, valores: unknown[]) => {
              emLista(coluna, valores);
              return grupo;
            },
            orWhereIn: (coluna: string, valores: unknown[]) => {
              emLista(coluna, valores);
              return grupo;
            },
          };
          colunaOuGrupo(grupo);
          filtros.push((linha) => alternativas.some((f) => f(linha)));
        } else {
          filtros.push((linha) => linha[colunaOuGrupo] === valor);
        }
        return builder;
      };
      const builder = {
        where,
        andWhere: where,
        whereNull: (coluna: string) => {
          filtros.push((linha) => linha[coluna] == null);
          return builder;
        },
        select: () =>
          Promise.resolve(
            usuarios
              .filter((linha) => filtros.every((f) => f(linha)))
              .map((linha) => ({ email: linha.email, uuid: linha.uuid })),
          ),
      };
      return builder;
    });
  }

  let knex: jest.Mock;
  let service: PrivacidadeRespostaService;

  function montar(
    usuarios: Linha[] = [SUPER, SUPER_EXCLUIDO, ADMIN, PORTEIRO],
  ): void {
    knex = bancoEmMemoria(usuarios);
    service = new PrivacidadeRespostaService(knex as unknown as Knex);
  }

  beforeEach(() => montar());

  const autoria = (
    created_by: string | null,
    updated_by: string | null = created_by,
    deleted_by: string | null = null,
  ) => ({ created_by, updated_by, deleted_by });

  it('(a) super: devolve os registros como estão, sem consultar o banco', async () => {
    const registros = [
      { uuid: 'r1', ...autoria(SUPER.email as string, SUPER.uuid as string) },
    ];

    const resultado = await service.mascararAutoria(
      registros,
      chamador(Perfil.SUPER),
    );

    expect(resultado).toEqual(registros);
    expect(resultado[0]).toBe(registros[0]);
    expect(knex).not.toHaveBeenCalled();
  });

  it.each([Perfil.ADMIN, Perfil.PORTARIA, Perfil.MORADOR])(
    '(b) %s: autor super pelo e-mail vira "plataforma" em created_by, updated_by e deleted_by',
    async (perfil) => {
      const email = SUPER.email as string;

      const [resultado] = await service.mascararAutoria(
        [{ uuid: 'r1', ...autoria(email, email, email) }],
        chamador(perfil),
      );

      expect(resultado).toEqual({
        uuid: 'r1',
        created_by: AUTORIA_PLATAFORMA,
        updated_by: AUTORIA_PLATAFORMA,
        deleted_by: AUTORIA_PLATAFORMA,
      });
    },
  );

  it('(c) autor super pelo uuid, como gravam aprovar e revogar: vira "plataforma"', async () => {
    const [resultado] = await service.mascararAutoria(
      [{ uuid: 'r1', ...autoria('SignUp', SUPER.uuid as string) }],
      chamador(Perfil.ADMIN),
    );

    expect(resultado).toEqual({
      uuid: 'r1',
      created_by: 'SignUp',
      updated_by: AUTORIA_PLATAFORMA,
      deleted_by: null,
    });
  });

  it('(d) super excluído continua mascarado: a consulta não filtra deleted_at', async () => {
    const [porEmail, porUuid] = await service.mascararAutoria(
      [
        { uuid: 'r1', ...autoria(SUPER_EXCLUIDO.email as string) },
        { uuid: 'r2', ...autoria(SUPER_EXCLUIDO.uuid as string) },
      ],
      chamador(Perfil.MORADOR),
    );

    expect(porEmail.created_by).toBe(AUTORIA_PLATAFORMA);
    expect(porEmail.updated_by).toBe(AUTORIA_PLATAFORMA);
    expect(porUuid.created_by).toBe(AUTORIA_PLATAFORMA);
  });

  it('(e) literais de sistema, autoria de admin e porteiro e nulos passam intactos', async () => {
    const registros = [
      { uuid: 'r1', ...autoria('system@cron', 'sistema', null) },
      { uuid: 'r2', ...autoria('seed', 'system', null) },
      {
        uuid: 'r3',
        ...autoria(
          ADMIN.email as string,
          PORTEIRO.email as string,
          ADMIN.email as string,
        ),
      },
      { uuid: 'r4', ...autoria(PORTEIRO.uuid as string, null, null) },
    ];

    const resultado = await service.mascararAutoria(
      registros,
      chamador(Perfil.MORADOR),
    );

    expect(resultado).toEqual(registros);
  });

  it('(e) o e-mail e o uuid de quem chama nunca são mascarados, nem com o cadastro já promovido a super', async () => {
    // O token diz admin, mas o cadastro virou super durante a sessão: a
    // portaria e o admin comparam `created_by` com o próprio e-mail no app.
    montar([
      SUPER,
      {
        uuid: 'uuid-promovido',
        email: 'promovido@condominio.com',
        perfil: Perfil.SUPER,
        deleted_at: null,
      },
    ]);
    const quem = chamador(
      Perfil.ADMIN,
      'uuid-promovido',
      'promovido@condominio.com',
    );

    const [resultado] = await service.mascararAutoria(
      [
        {
          uuid: 'r1',
          ...autoria('promovido@condominio.com', 'uuid-promovido', null),
        },
      ],
      quem,
    );

    expect(resultado).toEqual({
      uuid: 'r1',
      created_by: 'promovido@condominio.com',
      updated_by: 'uuid-promovido',
      deleted_by: null,
    });
  });

  it('(e) o próprio e-mail de quem chama não dispara consulta nenhuma', async () => {
    const quem = chamador(Perfil.PORTARIA);

    const resultado = await service.mascararAutoria(
      [{ uuid: 'r1', ...autoria(quem.email, quem.email, null) }],
      quem,
    );

    expect(resultado[0].created_by).toBe(quem.email);
    expect(knex).not.toHaveBeenCalled();
  });

  it('(f) uma lista de N registros dispara exatamente 1 consulta', async () => {
    const registros = Array.from({ length: 25 }, (_, i) => ({
      uuid: `r${i}`,
      ...autoria(
        i % 2 === 0 ? (SUPER.email as string) : (ADMIN.email as string),
        i % 3 === 0 ? (SUPER.uuid as string) : 'system@cron',
      ),
      unidade: { uuid: `u${i}`, ...autoria(PORTEIRO.email as string) },
    }));

    const resultado = await service.mascararAutoria(
      registros,
      chamador(Perfil.ADMIN),
    );

    expect(knex).toHaveBeenCalledTimes(1);
    expect(
      resultado.filter((r) => r.created_by === AUTORIA_PLATAFORMA),
    ).toHaveLength(13);
  });

  it('(g) objetos embutidos (unidade e imagens[]) também são mascarados', async () => {
    const email = SUPER.email as string;

    const [resultado] = await service.mascararAutoria(
      [
        {
          uuid: 'r1',
          ...autoria('e2e', 'e2e'),
          unidade: { uuid: 'u1', unidade: '0303', ...autoria(email) },
          imagens: [
            { uuid: 'i1', ...autoria(email, ADMIN.email as string) },
            { uuid: 'i2', ...autoria('seed') },
          ],
          condominio: null,
        },
      ],
      chamador(Perfil.MORADOR),
    );

    expect(resultado).toEqual({
      uuid: 'r1',
      ...autoria('e2e', 'e2e'),
      unidade: {
        uuid: 'u1',
        unidade: '0303',
        ...autoria(AUTORIA_PLATAFORMA),
      },
      imagens: [
        {
          uuid: 'i1',
          ...autoria(AUTORIA_PLATAFORMA, ADMIN.email as string),
        },
        { uuid: 'i2', ...autoria('seed') },
      ],
      condominio: null,
    });
  });

  it('não altera os objetos recebidos', async () => {
    const email = SUPER.email as string;
    const registro = {
      uuid: 'r1',
      ...autoria(email),
      unidade: { uuid: 'u1', ...autoria(email) },
    };
    const copia = structuredClone(registro);

    await service.mascararAutoria([registro], chamador(Perfil.ADMIN));

    expect(registro).toEqual(copia);
  });

  it('reconhece o e-mail do super com caixa diferente da gravada, como o MariaDB', async () => {
    const [resultado] = await service.mascararAutoria(
      [{ uuid: 'r1', ...autoria('Dono@Plataforma.COM') }],
      chamador(Perfil.ADMIN),
    );

    expect(resultado.created_by).toBe(AUTORIA_PLATAFORMA);
  });

  it('sem autoria a conferir (lista vazia ou campos ausentes): nenhuma consulta', async () => {
    await service.mascararAutoria([], chamador(Perfil.ADMIN));
    const semAutoria = await service.mascararAutoria(
      [{ uuid: 't1', nome: 'Correios' }],
      chamador(Perfil.PORTARIA),
    );

    expect(semAutoria).toEqual([{ uuid: 't1', nome: 'Correios' }]);
    expect(knex).not.toHaveBeenCalled();
  });

  it('usa a transação recebida para a consulta', async () => {
    const trx = bancoEmMemoria([SUPER]);

    const [resultado] = await service.mascararAutoria(
      [{ uuid: 'r1', ...autoria(SUPER.email as string) }],
      chamador(Perfil.ADMIN),
      trx as unknown as Knex.Transaction,
    );

    expect(resultado.created_by).toBe(AUTORIA_PLATAFORMA);
    expect(trx).toHaveBeenCalledTimes(1);
    expect(knex).not.toHaveBeenCalled();
  });

  it('mascararAutoriaDe: um registro só, com a mesma regra', async () => {
    const resultado = await service.mascararAutoriaDe(
      { uuid: 'r1', ...autoria(SUPER.uuid as string) },
      chamador(Perfil.MORADOR),
    );

    expect(resultado.created_by).toBe(AUTORIA_PLATAFORMA);
  });
});
