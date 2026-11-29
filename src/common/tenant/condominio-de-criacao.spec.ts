import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Knex } from 'knex';
import {
  MensagensCondominioDeCriacao,
  resolverCondominioDeCriacao,
} from './condominio-de-criacao';
import { EscopoCondominio, SEM_CONDOMINIO } from './escopo-condominio.service';

/**
 * Condomínio de um registro criado por quem chama: a regra do #167, antes
 * privada em `UsuariosService`, compartilhada com transportadoras (card #220,
 * change `transportadoras-por-condominio`, design decisão 3). O banco é uma
 * tabela `condominios` em memória, com só o que o helper consulta.
 */
describe('resolverCondominioDeCriacao', () => {
  type Linha = Record<string, unknown>;

  const CONDOMINIO_A = 'condo-a';
  const CONDOMINIO_B = 'condo-b';
  const CONDOMINIO_EXCLUIDO = 'condo-excluido';

  const MENSAGENS: MensagensCondominioDeCriacao = {
    semCondominio: 'Mensagem de quem não tem condomínio.',
    outroCondominio: 'Mensagem de outro condomínio.',
  };

  const condominio = (uuid: string, excluido = false): Linha => ({
    uuid,
    deleted_at: excluido ? new Date() : null,
  });

  /** Conexão em memória com o subconjunto do query builder usado pelo helper. */
  function bancoEmMemoria(condominios: Linha[]): jest.Mock {
    return jest.fn((tabela: string) => {
      let resultado = tabela === 'condominios' ? [...condominios] : [];
      let limite: number | undefined;
      const builder = {
        where: (criterio: Linha) => {
          resultado = resultado.filter((linha) =>
            Object.entries(criterio).every(
              ([coluna, valor]) => linha[coluna] === valor,
            ),
          );
          return builder;
        },
        whereNull: (coluna: string) => {
          resultado = resultado.filter((linha) => linha[coluna] == null);
          return builder;
        },
        limit: (n: number) => {
          limite = n;
          return builder;
        },
        first: () => Promise.resolve(resultado[0]),
        pluck: (coluna: string) =>
          Promise.resolve(
            resultado.slice(0, limite).map((linha) => linha[coluna]),
          ),
      };
      return builder;
    });
  }

  const resolver = (
    escopo: EscopoCondominio,
    informado: string | undefined,
    qb: jest.Mock,
  ) =>
    resolverCondominioDeCriacao(
      escopo,
      informado,
      qb as unknown as Knex.Transaction,
      MENSAGENS,
    );

  /** Erro da promessa rejeitada (falha o teste se ela resolver). */
  async function erroDe(promessa: Promise<unknown>): Promise<Error> {
    const resultado = await promessa.then(
      () => undefined,
      (erro: Error) => erro,
    );
    if (!resultado) {
      throw new Error('Era esperada uma exceção, mas a chamada resolveu.');
    }
    return resultado;
  }

  describe('quem não é super (escopo de um condomínio)', () => {
    it('admin sem condomínio: 403 com a mensagem informada, sem consultar o banco', async () => {
      const qb = bancoEmMemoria([condominio(CONDOMINIO_A)]);

      const erro = await erroDe(resolver(SEM_CONDOMINIO, undefined, qb));

      expect(erro).toBeInstanceOf(ForbiddenException);
      expect(erro.message).toBe(MENSAGENS.semCondominio);
      expect(qb).not.toHaveBeenCalled();
    });

    it('admin sem condomínio que informa um condomínio: o mesmo 403', async () => {
      const qb = bancoEmMemoria([condominio(CONDOMINIO_A)]);

      const erro = await erroDe(resolver(SEM_CONDOMINIO, CONDOMINIO_A, qb));

      expect(erro).toBeInstanceOf(ForbiddenException);
      expect(erro.message).toBe(MENSAGENS.semCondominio);
    });

    it('outro condomínio informado: 403 com a mensagem informada, sem consultar o banco', async () => {
      const qb = bancoEmMemoria([
        condominio(CONDOMINIO_A),
        condominio(CONDOMINIO_B),
      ]);

      const erro = await erroDe(resolver(CONDOMINIO_A, CONDOMINIO_B, qb));

      expect(erro).toBeInstanceOf(ForbiddenException);
      expect(erro.message).toBe(MENSAGENS.outroCondominio);
      expect(qb).not.toHaveBeenCalled();
    });

    it('sem informar: o condomínio de quem chama', async () => {
      const qb = bancoEmMemoria([condominio(CONDOMINIO_A)]);

      await expect(resolver(CONDOMINIO_A, undefined, qb)).resolves.toBe(
        CONDOMINIO_A,
      );
      expect(qb).not.toHaveBeenCalled();
    });

    it('o próprio condomínio informado em caixa alta: aceito, e devolve o valor do escopo', async () => {
      const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e';
      const qb = bancoEmMemoria([condominio(uuid)]);

      await expect(resolver(uuid, uuid.toUpperCase(), qb)).resolves.toBe(uuid);
    });
  });

  describe('super (escopo global)', () => {
    it('com o condomínio informado existente: usa esse condomínio', async () => {
      const qb = bancoEmMemoria([
        condominio(CONDOMINIO_A),
        condominio(CONDOMINIO_B),
      ]);

      await expect(resolver(null, CONDOMINIO_B, qb)).resolves.toBe(
        CONDOMINIO_B,
      );
      expect(qb).toHaveBeenCalledWith('condominios');
    });

    it.each([
      ['inexistente', 'condo-inexistente'],
      ['excluído', CONDOMINIO_EXCLUIDO],
    ])(
      'com o condomínio informado %s: 400 "Condomínio \'X\' não encontrado."',
      async (_rotulo, informado) => {
        const qb = bancoEmMemoria([
          condominio(CONDOMINIO_A),
          condominio(CONDOMINIO_EXCLUIDO, true),
        ]);

        const erro = await erroDe(resolver(null, informado, qb));

        expect(erro).toBeInstanceOf(BadRequestException);
        expect(erro.message).toBe(`Condomínio '${informado}' não encontrado.`);
      },
    );

    it('sem informar e com dois condomínios não excluídos: 400 "Informe o condomínio (uuid_condominio)."', async () => {
      const qb = bancoEmMemoria([
        condominio(CONDOMINIO_A),
        condominio(CONDOMINIO_B),
      ]);

      const erro = await erroDe(resolver(null, undefined, qb));

      expect(erro).toBeInstanceOf(BadRequestException);
      expect(erro.message).toBe('Informe o condomínio (uuid_condominio).');
    });

    it('sem informar e sem condomínio não excluído: o mesmo 400', async () => {
      const qb = bancoEmMemoria([condominio(CONDOMINIO_EXCLUIDO, true)]);

      const erro = await erroDe(resolver(null, undefined, qb));

      expect(erro).toBeInstanceOf(BadRequestException);
      expect(erro.message).toBe('Informe o condomínio (uuid_condominio).');
    });

    it('sem informar e com um só não excluído: usa esse, mesmo com excluídos na base', async () => {
      const qb = bancoEmMemoria([
        condominio(CONDOMINIO_EXCLUIDO, true),
        condominio(CONDOMINIO_A),
      ]);

      await expect(resolver(null, undefined, qb)).resolves.toBe(CONDOMINIO_A);
    });
  });
});
