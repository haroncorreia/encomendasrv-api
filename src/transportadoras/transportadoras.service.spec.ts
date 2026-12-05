import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Knex } from 'knex';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { privacidadeSemMascara } from '../../test/utils/privacidade-sem-mascara';
import {
  EscopoCondominio,
  EscopoCondominioService,
} from '../common/tenant/escopo-condominio.service';
import { Perfil } from '../usuarios/enums/perfil.enum';
import { TransportadorasService } from './transportadoras.service';

/**
 * Escopo de condomínio nas escritas de transportadora (spec
 * `isolamento-multitenant-transportadoras`, card #220): a ordem 404 e depois
 * 403, antes de qualquer escrita, e a unicidade do nome no condomínio da
 * transportadora, com o `ER_DUP_ENTRY` do índice composto virando o mesmo 409.
 * O banco é uma tabela `transportadoras` em memória; o `resolver` do helper é
 * simulado e o `assertMesmoCondominio` é o real.
 */
describe('TransportadorasService: escopo e unicidade nas escritas', () => {
  type Linha = Record<string, unknown>;

  interface Chamada {
    tabela: string;
    metodo: string;
    args: unknown[];
  }

  const CONDOMINIO_A = 'condo-a';
  const CONDOMINIO_B = 'condo-b';
  const ATIVA_A = 'ativa-a';
  const OUTRA_A = 'outra-a';
  const EXCLUIDA_A = 'excluida-a';
  const ATIVA_B = 'ativa-b';
  const INEXISTENTE = 'inexistente';

  const MENSAGEM_403 =
    'Seu perfil não possui permissão para acessar transportadoras de outro condomínio.';
  const MENSAGEM_409 = 'Já existe uma transportadora com este nome.';

  const transportadora = (
    uuid: string,
    uuidCondominio: string,
    nome: string,
    excluida = false,
  ): Linha => ({
    uuid,
    uuid_condominio: uuidCondominio,
    nome,
    created_at: new Date('2026-01-01T00:00:00Z'),
    created_by: 'seed',
    updated_at: new Date('2026-01-01T00:00:00Z'),
    updated_by: 'seed',
    deleted_at: excluida ? new Date('2026-02-01T00:00:00Z') : null,
    deleted_by: excluida ? 'seed' : null,
  });

  const chamador = (perfil: Perfil): JwtPayload => ({
    sub: `uuid-${perfil}`,
    nome: 'Chamador Teste',
    email: `${perfil}@teste.com`,
    perfil,
  });

  const duplicado = (indice: string) =>
    Object.assign(
      new Error(
        `insert into \`transportadoras\` - Duplicate entry 'x' for key '${indice}'`,
      ),
      {
        code: 'ER_DUP_ENTRY',
        errno: 1062,
        sqlMessage: `Duplicate entry 'x' for key '${indice}'`,
      },
    );

  let tabela: Linha[];
  let chamadas: Chamada[];
  let trx: jest.Mock;
  let knexForaDaTrx: jest.Mock;
  let escopoCondominio: EscopoCondominioService;
  let resolver: jest.SpyInstance;
  let service: TransportadorasService;
  /** Quando definido, todo INSERT ou UPDATE rejeita com este erro. */
  let falhaNaEscrita: Error | undefined;

  /**
   * Conexão em memória com o subconjunto do query builder usado pelo
   * service. Anota cada chamada, para conferir o que foi enviado ao banco.
   */
  /**
   * Ordenação estável por várias chaves, como o `ORDER BY` encadeado: a
   * primeira manda, as seguintes desempatam. Sem desempate, os empates ficam
   * na ordem da tabela em memória, como o banco os devolveria na ordem de
   * leitura.
   */
  function ordenar(
    linhas: Linha[],
    ordens: Array<[string, 'asc' | 'desc']>,
  ): Linha[] {
    const valor = (v: unknown) =>
      (v instanceof Date ? v.getTime() : v) as number | string;

    return [...linhas].sort((x, y) => {
      for (const [coluna, direcao] of ordens) {
        const a = valor(x[coluna]);
        const b = valor(y[coluna]);
        if (a !== b) {
          const sinal = direcao === 'desc' ? -1 : 1;
          return a < b ? -sinal : sinal;
        }
      }
      return 0;
    });
  }

  function bancoEmMemoria(): jest.Mock {
    return jest.fn((nomeTabela: string) => {
      let resultado = nomeTabela === 'transportadoras' ? [...tabela] : [];
      const ordens: Array<[string, 'asc' | 'desc']> = [];
      const anotar = (metodo: string, args: unknown[]) =>
        chamadas.push({ tabela: nomeTabela, metodo, args });
      const atende = (linha: Linha, criterio: Linha) =>
        Object.entries(criterio).every(([coluna, valor]) =>
          valor === null ? linha[coluna] == null : linha[coluna] === valor,
        );

      const builder = {
        where: (criterio: Linha | string, valor?: unknown) => {
          anotar('where', [criterio, valor]);
          const filtro =
            typeof criterio === 'string' ? { [criterio]: valor } : criterio;
          resultado = resultado.filter((linha) => atende(linha, filtro));
          return builder;
        },
        whereNot: (criterio: Linha) => {
          anotar('whereNot', [criterio]);
          resultado = resultado.filter((linha) => !atende(linha, criterio));
          return builder;
        },
        whereNull: (coluna: string) => {
          anotar('whereNull', [coluna]);
          resultado = resultado.filter((linha) => linha[coluna] == null);
          return builder;
        },
        whereNotNull: (coluna: string) => {
          anotar('whereNotNull', [coluna]);
          resultado = resultado.filter((linha) => linha[coluna] != null);
          return builder;
        },
        modify: (funcao: (qb: unknown) => void) => {
          funcao(builder);
          return builder;
        },
        orderBy: (coluna: string, direcao: 'asc' | 'desc' = 'asc') => {
          anotar('orderBy', [coluna, direcao]);
          ordens.push([coluna, direcao]);
          return builder;
        },
        /** Lista: as linhas filtradas, na ordem pedida (sem projeção). */
        select: (...colunas: string[]) => {
          anotar('select', colunas);
          return Promise.resolve(ordenar(resultado, ordens));
        },
        first: () => Promise.resolve(resultado[0]),
        insert: (linha: Linha) => {
          anotar('insert', [linha]);
          if (falhaNaEscrita !== undefined) {
            return Promise.reject(falhaNaEscrita);
          }
          tabela.push({
            created_at: new Date(),
            updated_at: new Date(),
            deleted_at: null,
            deleted_by: null,
            ...linha,
          });
          return Promise.resolve([0]);
        },
        update: (payload: Linha) => {
          anotar('update', [payload]);
          if (falhaNaEscrita !== undefined) {
            return Promise.reject(falhaNaEscrita);
          }
          resultado.forEach((linha) => Object.assign(linha, payload));
          return Promise.resolve(resultado.length);
        },
      };
      return builder;
    });
  }

  function montar(escopo: EscopoCondominio): void {
    tabela = [
      transportadora(ATIVA_A, CONDOMINIO_A, 'Correios'),
      transportadora(OUTRA_A, CONDOMINIO_A, 'Amazon'),
      transportadora(EXCLUIDA_A, CONDOMINIO_A, 'Jadlog', true),
      transportadora(ATIVA_B, CONDOMINIO_B, 'Loggi'),
    ];
    chamadas = [];
    falhaNaEscrita = undefined;
    trx = bancoEmMemoria();
    knexForaDaTrx = jest.fn(() => {
      throw new Error('Consulta fora da transação.');
    });
    escopoCondominio = new EscopoCondominioService(
      jest.fn(() => {
        throw new Error('O helper não deveria consultar o banco.');
      }) as unknown as Knex,
    );
    resolver = jest
      .spyOn(escopoCondominio, 'resolver')
      .mockResolvedValue(escopo);
    service = new TransportadorasService(
      knexForaDaTrx as unknown as Knex,
      escopoCondominio,
      privacidadeSemMascara,
    );
  }

  const naTrx = () => trx as unknown as Knex.Transaction;
  const escreveu = () =>
    chamadas.some((c) => c.metodo === 'update' || c.metodo === 'insert');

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

  afterEach(() => {
    expect(knexForaDaTrx).not.toHaveBeenCalled();
  });

  const adminB = chamador(Perfil.ADMIN);

  /** As três escritas por id, com o alvo e quem chama. */
  const escritas: Array<
    [string, (uuid: string, user: JwtPayload) => Promise<unknown>]
  > = [
    [
      'update',
      (uuid, user) => service.update(uuid, { nome: 'Novo' }, user, naTrx()),
    ],
    ['remove', (uuid, user) => service.remove(uuid, user, naTrx())],
    ['restore', (uuid, user) => service.restore(uuid, user, naTrx())],
  ];

  describe('ordem das checagens: 404 → 403 de escopo → 409 → escrita', () => {
    it.each(escritas)(
      '1º 404: %s de uuid inexistente pelo admin de outro condomínio responde 404, não 403',
      async (_metodo, escrever) => {
        montar(CONDOMINIO_B);

        const erro = await erroDe(escrever(INEXISTENTE, adminB));

        expect(erro).toBeInstanceOf(NotFoundException);
        expect(escreveu()).toBe(false);
      },
    );

    it.each([
      ['update', ATIVA_A],
      ['remove', ATIVA_A],
      ['restore', EXCLUIDA_A],
    ])(
      '2º 403: %s do admin do B numa transportadora do A responde 403 com a mensagem, antes de qualquer escrita',
      async (metodo, alvo) => {
        montar(CONDOMINIO_B);
        const [, escrever] = escritas.find(([m]) => m === metodo)!;
        const antes = JSON.stringify(tabela);

        const erro = await erroDe(escrever(alvo, adminB));

        expect(erro).toBeInstanceOf(ForbiddenException);
        expect(erro.message).toBe(MENSAGEM_403);
        expect(escreveu()).toBe(false);
        expect(JSON.stringify(tabela)).toBe(antes);
      },
    );

    it('o 403 vem antes do 409: o admin do B renomeando uma do A para um nome que o A já usa recebe 403, e a unicidade nem é consultada', async () => {
      montar(CONDOMINIO_B);

      const erro = await erroDe(
        service.update(ATIVA_A, { nome: 'Amazon' }, adminB, naTrx()),
      );

      expect(erro).toBeInstanceOf(ForbiddenException);
      expect(
        chamadas.filter(
          ({ metodo, args: [criterio] }) =>
            metodo === 'where' &&
            typeof criterio === 'object' &&
            criterio !== null &&
            'nome' in criterio,
        ),
      ).toEqual([]);
    });

    it('o escopo é resolvido com o trx da escrita, e o alvo é lido nele', async () => {
      montar(CONDOMINIO_A);
      const adminA = chamador(Perfil.ADMIN);

      await service.remove(ATIVA_A, adminA, naTrx());

      expect(resolver).toHaveBeenCalledWith(adminA, trx);
      expect(trx).toHaveBeenCalledWith('transportadoras');
    });

    it('3º 409: renomear no próprio condomínio para um nome do mesmo condomínio responde 409, sem UPDATE', async () => {
      montar(CONDOMINIO_A);

      const erro = await erroDe(
        service.update(
          ATIVA_A,
          { nome: 'Amazon' },
          chamador(Perfil.ADMIN),
          naTrx(),
        ),
      );

      expect(erro).toBeInstanceOf(ConflictException);
      expect(erro.message).toBe(MENSAGEM_409);
      expect(escreveu()).toBe(false);
    });
  });

  describe('unicidade no condomínio da transportadora', () => {
    it('o super renomeando uma do B procura o nome no B, não na base inteira: o nome de uma do A é aceito', async () => {
      montar(null);

      const atualizada = await service.update(
        ATIVA_B,
        { nome: 'Correios' },
        chamador(Perfil.SUPER),
        naTrx(),
      );

      expect(atualizada).toMatchObject({
        uuid: ATIVA_B,
        uuid_condominio: CONDOMINIO_B,
        nome: 'Correios',
      });
      expect(
        chamadas.some(
          ({ metodo, args: [criterio] }) =>
            metodo === 'where' &&
            typeof criterio === 'object' &&
            criterio !== null &&
            (criterio as Linha).nome === 'Correios' &&
            (criterio as Linha).uuid_condominio === CONDOMINIO_B,
        ),
      ).toBe(true);
    });

    it('restaurar procura o nome no condomínio da transportadora, contando as excluídas', async () => {
      montar(CONDOMINIO_A);
      // Outra do A com o nome da excluída (estado que o índice composto
      // impede no banco): a checagem do service recusa sozinha.
      tabela.push(transportadora('repetida-a', CONDOMINIO_A, 'Jadlog'));

      const erro = await erroDe(
        service.restore(EXCLUIDA_A, chamador(Perfil.ADMIN), naTrx()),
      );

      expect(erro).toBeInstanceOf(ConflictException);
      expect(erro.message).toBe(MENSAGEM_409);
      expect(escreveu()).toBe(false);
    });
  });

  describe('findRemoved: ordem', () => {
    /**
     * Excluídas do A no mesmo segundo (TIMESTAMP sem frações), na ordem em
     * que o banco as leria pelo índice composto (por nome), que é a inversa
     * da dos uuids.
     */
    const MESMO_SEGUNDO = new Date('2026-03-01T10:00:00Z');
    const empatada = (uuid: string, nome: string): Linha => ({
      ...transportadora(uuid, CONDOMINIO_A, nome, true),
      deleted_at: MESMO_SEGUNDO,
    });

    it.each<[string, EscopoCondominio, Perfil]>([
      ['admin do A', CONDOMINIO_A, Perfil.ADMIN],
      ['super', null, Perfil.SUPER],
    ])(
      '%s: ordena por deleted_at desc e desempata pelo uuid asc, como a lista ativa',
      async (_rotulo, escopo, perfil) => {
        montar(escopo);
        tabela.push(
          empatada('f-empatada', 'AAA'),
          empatada('8-empatada', 'MMM'),
          empatada('0-empatada', 'ZZZ'),
        );
        const leitura = new TransportadorasService(
          bancoEmMemoria() as unknown as Knex,
          escopoCondominio,
          privacidadeSemMascara,
        );

        const removidas = await leitura.findRemoved(chamador(perfil));

        expect(removidas.map((t) => t.uuid)).toEqual([
          '0-empatada',
          '8-empatada',
          'f-empatada',
          EXCLUIDA_A,
        ]);
      },
    );
  });

  describe('corrida: ER_DUP_ENTRY do índice composto', () => {
    it('no INSERT da criação vira 409 com a mensagem de sempre', async () => {
      montar(CONDOMINIO_A);
      falhaNaEscrita = duplicado('transportadoras_uuid_condominio_nome_unique');

      const erro = await erroDe(
        service.create({ nome: 'Nova' }, chamador(Perfil.ADMIN), naTrx()),
      );

      expect(erro).toBeInstanceOf(ConflictException);
      expect(erro.message).toBe(MENSAGEM_409);
    });

    it('no UPDATE do nome vira 409 com a mensagem de sempre', async () => {
      montar(CONDOMINIO_A);
      falhaNaEscrita = duplicado('transportadoras_uuid_condominio_nome_unique');

      const erro = await erroDe(
        service.update(
          ATIVA_A,
          { nome: 'Nova' },
          chamador(Perfil.ADMIN),
          naTrx(),
        ),
      );

      expect(erro).toBeInstanceOf(ConflictException);
      expect(erro.message).toBe(MENSAGEM_409);
    });

    it('ER_DUP_ENTRY em outra chave (PRIMARY) é repassado sem virar 409', async () => {
      montar(CONDOMINIO_A);
      const falha = duplicado('PRIMARY');
      falhaNaEscrita = falha;

      await expect(
        service.create({ nome: 'Nova' }, chamador(Perfil.ADMIN), naTrx()),
      ).rejects.toBe(falha);
    });
  });
});
