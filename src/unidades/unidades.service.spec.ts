import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { Knex } from 'knex';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { privacidadeSemMascara } from '../../test/utils/privacidade-sem-mascara';
import {
  EscopoCondominio,
  EscopoCondominioService,
  SEM_CONDOMINIO,
} from '../common/tenant/escopo-condominio.service';
import { Perfil } from '../usuarios/enums/perfil.enum';
import { UnidadesService } from './unidades.service';

/**
 * Criação de unidade, uma por vez (spec `cadastro-unidades`, change
 * `admins-e-moradores-por-condominio`, card #259). O banco é simulado em
 * memória, só com o que a criação usa, e toda consulta tem de passar pela
 * transação recebida.
 */
describe('UnidadesService.create', () => {
  type Linha = Record<string, unknown>;
  type Tabelas = Record<'condominios' | 'unidades', Linha[]>;

  const CONDOMINIO_A = 'condo-a';
  const CONDOMINIO_B = 'condo-b';

  const ator = (perfil: Perfil, email: string): JwtPayload => ({
    sub: `uuid-${email}`,
    nome: 'Ator Teste',
    email,
    perfil,
  });
  const adminA = ator(Perfil.ADMIN, 'admin.a@teste.com');
  const superAtor = ator(Perfil.SUPER, 'super@teste.com');

  let tabelas: Tabelas;
  let trx: jest.Mock;
  let erroNoInsert: Error | undefined;
  let knexForaDaTrx: jest.Mock;
  let resolver: jest.Mock;
  let service: UnidadesService;

  /** Transação em memória com o subconjunto do query builder da criação. */
  function novaTransacao(): jest.Mock {
    return jest.fn((tabela: keyof Tabelas) => {
      const linhas = tabelas[tabela];
      let resultado = [...linhas];
      let limite: number | undefined;
      const builder = {
        where: (criterio: Linha) => {
          resultado = resultado.filter((linha) =>
            Object.entries(criterio).every(([col, v]) => linha[col] === v),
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
        insert: (linha: Linha) => {
          if (erroNoInsert) {
            return Promise.reject(erroNoInsert);
          }
          linhas.push({ deleted_at: null, deleted_by: null, ...linha });
          return Promise.resolve([1]);
        },
      };
      return builder;
    });
  }

  function montar(escopo: EscopoCondominio, unidades: Linha[] = []): void {
    tabelas = {
      condominios: [
        { uuid: CONDOMINIO_A, deleted_at: null },
        { uuid: CONDOMINIO_B, deleted_at: null },
      ],
      unidades,
    };
    erroNoInsert = undefined;
    trx = novaTransacao();
    knexForaDaTrx = jest.fn(() => {
      throw new Error('Consulta fora da transação.');
    });
    resolver = jest.fn().mockResolvedValue(escopo);
    service = new UnidadesService(
      knexForaDaTrx as unknown as Knex,
      { resolver } as unknown as EscopoCondominioService,
      privacidadeSemMascara,
    );
  }

  const criar = (
    quem: JwtPayload,
    corpo: { quadra: string; lote: string; uuid_condominio?: string },
  ) => service.create(corpo, quem, trx as unknown as Knex.Transaction);

  const unidadeExistente = (
    uuidCondominio: string,
    codigo: string,
    excluida = false,
  ): Linha => ({
    uuid: `existente-${uuidCondominio}-${codigo}`,
    uuid_condominio: uuidCondominio,
    unidade: codigo,
    quadra: codigo.slice(0, 2),
    lote: codigo.slice(2),
    deleted_at: excluida ? new Date() : null,
  });

  /** Erro da promessa rejeitada (falha o teste se ela resolver). */
  async function erroDe(promessa: Promise<unknown>): Promise<Error> {
    const erro = await promessa.then(
      () => undefined,
      (e: Error) => e,
    );
    if (!erro) {
      throw new Error('Era esperada uma exceção, mas a unidade foi criada.');
    }
    return erro;
  }

  afterEach(() => {
    expect(knexForaDaTrx).not.toHaveBeenCalled();
  });

  it('Admin cria unidade no próprio condomínio: quadra 3 e lote 7 viram 0307, com a autoria registrada', async () => {
    montar(CONDOMINIO_A);

    const criada = await criar(adminA, { quadra: '3', lote: '7' });

    expect(criada).toMatchObject({
      uuid: expect.any(String) as unknown,
      uuid_condominio: CONDOMINIO_A,
      unidade: '0307',
      quadra: '03',
      lote: '07',
      created_by: adminA.email,
      updated_by: adminA.email,
    });
    expect(tabelas.unidades).toHaveLength(1);
    expect(resolver).toHaveBeenCalledWith(adminA, trx);
  });

  it.each([
    ['1', '2', '0102'],
    ['12', '34', '1234'],
    ['05', '9', '0509'],
  ])('quadra %s e lote %s: código %s', async (quadra, lote, codigo) => {
    montar(CONDOMINIO_A);

    await expect(criar(adminA, { quadra, lote })).resolves.toMatchObject({
      unidade: codigo,
    });
  });

  it('Admin tenta criar em outro condomínio: 403 e nada é criado', async () => {
    montar(CONDOMINIO_A);

    const erro = await erroDe(
      criar(adminA, { quadra: '3', lote: '7', uuid_condominio: CONDOMINIO_B }),
    );

    expect(erro).toBeInstanceOf(ForbiddenException);
    expect(erro.message).toBe(
      'Seu perfil não possui permissão para criar unidades em outro condomínio.',
    );
    expect(tabelas.unidades).toHaveLength(0);
  });

  it('admin sem condomínio: 403 e nada é criado', async () => {
    montar(SEM_CONDOMINIO);

    const erro = await erroDe(criar(adminA, { quadra: '3', lote: '7' }));

    expect(erro).toBeInstanceOf(ForbiddenException);
    expect(erro.message).toBe(
      'Seu perfil não possui permissão para criar unidades sem condomínio vinculado.',
    );
    expect(tabelas.unidades).toHaveLength(0);
  });

  it('Super cria em condomínio informado: a unidade é criada no condomínio B', async () => {
    montar(null);

    await expect(
      criar(superAtor, {
        quadra: '3',
        lote: '7',
        uuid_condominio: CONDOMINIO_B,
      }),
    ).resolves.toMatchObject({
      uuid_condominio: CONDOMINIO_B,
      unidade: '0307',
    });
  });

  it('super sem uuid_condominio, com vários condomínios: 400 pedindo o condomínio', async () => {
    montar(null);

    const erro = await erroDe(criar(superAtor, { quadra: '3', lote: '7' }));

    expect(erro).toBeInstanceOf(BadRequestException);
    expect(erro.message).toBe('Informe o condomínio (uuid_condominio).');
    expect(tabelas.unidades).toHaveLength(0);
  });

  it('Código repetido no mesmo condomínio: 409 e nada é criado', async () => {
    montar(CONDOMINIO_A, [unidadeExistente(CONDOMINIO_A, '0307')]);

    const erro = await erroDe(criar(adminA, { quadra: '3', lote: '7' }));

    expect(erro).toBeInstanceOf(ConflictException);
    expect(erro.message).toBe("A unidade '0307' já existe neste condomínio.");
    expect(tabelas.unidades).toHaveLength(1);
  });

  it('código de unidade excluída no mesmo condomínio: 409 orientando a restauração', async () => {
    montar(CONDOMINIO_A, [unidadeExistente(CONDOMINIO_A, '0307', true)]);

    const erro = await erroDe(criar(adminA, { quadra: '3', lote: '7' }));

    expect(erro).toBeInstanceOf(ConflictException);
    expect(erro.message).toBe(
      "A unidade '0307' já existe neste condomínio, mas está excluída. Restaure-a em vez de cadastrá-la de novo.",
    );
    expect(tabelas.unidades).toHaveLength(1);
  });

  it('Mesmo código em outro condomínio: a unidade é criada', async () => {
    montar(null, [unidadeExistente(CONDOMINIO_A, '0307')]);

    await expect(
      criar(superAtor, {
        quadra: '3',
        lote: '7',
        uuid_condominio: CONDOMINIO_B,
      }),
    ).resolves.toMatchObject({
      uuid_condominio: CONDOMINIO_B,
      unidade: '0307',
    });
    expect(tabelas.unidades).toHaveLength(2);
  });

  it('corrida: o índice único recusa com ER_DUP_ENTRY e vira o mesmo 409', async () => {
    montar(CONDOMINIO_A);
    erroNoInsert = Object.assign(new Error('insert into `unidades` ...'), {
      code: 'ER_DUP_ENTRY',
      sqlMessage:
        "Duplicate entry 'condo-a-0307' for key 'unidades_uuid_condominio_unidade_unique'",
    });

    const erro = await erroDe(criar(adminA, { quadra: '3', lote: '7' }));

    expect(erro).toBeInstanceOf(ConflictException);
    expect(erro.message).toBe("A unidade '0307' já existe neste condomínio.");
  });

  it('outro erro do banco no insert segue como está', async () => {
    montar(CONDOMINIO_A);
    erroNoInsert = Object.assign(new Error('falha de conexão'), {
      code: 'ECONNRESET',
    });

    const erro = await erroDe(criar(adminA, { quadra: '3', lote: '7' }));

    expect(erro).not.toBeInstanceOf(ConflictException);
    expect(erro.message).toBe('falha de conexão');
  });
});
