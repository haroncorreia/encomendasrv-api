import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Knex } from 'knex';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { PrivacidadeRespostaService } from '../common/privacidade/privacidade-resposta.service';
import { EscopoCondominioService } from '../common/tenant/escopo-condominio.service';
import { Relogio } from '../common/tempo/relogio';
import { excecaoModuloInativo } from '../modulos/modulo-ativo.guard';
import { ModulosService } from '../modulos/modulos.service';
import { Perfil } from '../usuarios/enums/perfil.enum';
import { CreateReservaEmNomeDeMoradorDto } from './dto/create-reserva-em-nome-de-morador.dto';
import { StatusReserva } from './enums/status-reserva.enum';
import { EspacosService } from './espacos.service';
import { Decisao, ReservasService } from './reservas.service';
import { TempoCondominioService } from './tempo-condominio.service';

type Linha = Record<string, unknown>;

/** Um comando executado na transação, na ordem. */
interface Comando {
  tabela: string;
  filtros: Linha[];
  trava: boolean;
  operacao: 'first' | 'update';
}

/**
 * Transação falsa, em memória, que anota cada comando na ordem em que roda:
 * basta para `decidir`, que só lê por igualdade e grava por uuid.
 */
function transacaoFalsa(tabelas: Record<string, Linha[]>) {
  const comandos: Comando[] = [];

  const trx = (tabela: string) => {
    const filtros: Linha[] = [];
    let trava = false;
    const linhas = () =>
      (tabelas[tabela] ?? []).filter((linha) =>
        filtros.every((filtro) =>
          Object.entries(filtro).every(
            ([coluna, valor]) => (linha[coluna] ?? null) === valor,
          ),
        ),
      );
    const anotar = (operacao: Comando['operacao']) =>
      comandos.push({ tabela, filtros, trava, operacao });

    const builder = {
      where: (filtro: Linha) => {
        filtros.push(filtro);
        return builder;
      },
      whereNull: (coluna: string) => {
        filtros.push({ [coluna]: null });
        return builder;
      },
      forUpdate: () => {
        trava = true;
        return builder;
      },
      first: () => {
        anotar('first');
        return Promise.resolve(linhas()[0]);
      },
      update: (valores: Linha) => {
        anotar('update');
        linhas().forEach((linha) => Object.assign(linha, valores));
        return Promise.resolve(linhas().length);
      },
    };
    return builder;
  };

  return { trx: trx as unknown as Knex.Transaction, comandos };
}

/** Os comandos como `tabela operação [FOR UPDATE]`, na ordem. */
const resumo = (comandos: Comando[]) =>
  comandos.map(({ tabela, trava, operacao }) =>
    [tabela, operacao, trava ? 'FOR UPDATE' : ''].join(' ').trim(),
  );

/**
 * O knex da aplicação: `decidir` e `criarEmNomeDeMorador` só usam a
 * transação recebida.
 */
const knexProibido = (() => {
  throw new Error('o service deve usar só a transação recebida');
}) as unknown as Knex;

/** 10:00 de 10/03/2031 em Rio Branco (UTC-5). */
const AGORA = new Date('2031-03-10T15:00:00Z');

const ADMIN_A: JwtPayload = {
  sub: 'admin-a',
  nome: 'Admin A',
  email: 'admin.a@teste.com',
  perfil: Perfil.ADMIN,
};

const APROVAR: Decisao = { status: StatusReserva.CONFIRMADA };
const RECUSAR: Decisao = { status: StatusReserva.RECUSADA, motivo: 'Lotação' };

/**
 * `decidir` (aprovar ou recusar; change `reservas-de-espacos`, design D4 e
 * spec `reservas-de-espacos`): as travas vêm antes de qualquer leitura sem
 * trava, como no #188 (com `innodb_snapshot_isolation=ON` no MariaDB 11.6.2
 * ou acima, card #200, a leitura com trava de uma linha alterada depois da
 * primeira leitura comum falha). E a pendente que já terminou não é decidida.
 */
describe('ReservasService.decidir', () => {
  let tabelas: Record<string, Linha[]>;

  const reserva = (dados: Linha = {}): Linha => ({
    uuid: 'reserva-1',
    uuid_condominio: 'cond-a',
    uuid_espaco: 'espaco-1',
    uuid_unidade: 'unidade-1',
    uuid_usuario: 'morador-1',
    data: '2031-03-12',
    hora_inicio: '08:00:00',
    hora_fim: '09:00:00',
    status: StatusReserva.PENDENTE,
    motivo: null,
    decidida_por: null,
    decidida_em: null,
    ...dados,
  });

  beforeEach(() => {
    tabelas = {
      reservas: [reserva()],
      espacos: [
        { uuid: 'espaco-1', uuid_condominio: 'cond-a', nome: 'Quadra' },
      ],
      usuarios: [{ uuid: 'admin-a', uuid_condominio: 'cond-a' }],
      condominios: [{ uuid: 'cond-a', fuso_horario: 'America/Rio_Branco' }],
    };
  });

  /** Roda `decidir` como o admin do A; a promessa vai sem `await`. */
  const decidir = (decisao: Decisao, uuid = 'reserva-1') => {
    const { trx, comandos } = transacaoFalsa(tabelas);
    const relogio = { agora: () => AGORA };
    const service = new ReservasService(
      knexProibido,
      new EscopoCondominioService(knexProibido),
      {} as EspacosService,
      new TempoCondominioService(knexProibido, relogio),
      new ModulosService(knexProibido),
    );
    // A resposta usa a consulta com junções; aqui basta o uuid.
    jest
      .spyOn(
        service as unknown as { resposta: () => Promise<unknown> },
        'resposta',
      )
      .mockResolvedValue({ uuid });

    return {
      resultado: service.decidir(uuid, decisao, ADMIN_A, trx),
      comandos,
    };
  };

  it.each([
    ['aprova', APROVAR],
    ['recusa', RECUSAR],
  ])(
    '%s: trava a reserva e depois o espaço dela, como os dois primeiros comandos; só então lê o escopo e o fuso, e grava',
    async (_rotulo, decisao) => {
      const { resultado, comandos } = decidir(decisao);
      await resultado;

      expect(resumo(comandos).slice(0, 2)).toEqual([
        'reservas first FOR UPDATE',
        'espacos first FOR UPDATE',
      ]);
      expect(comandos[0].filtros).toEqual([{ uuid: 'reserva-1' }]);
      expect(comandos[1].filtros).toEqual([{ uuid: 'espaco-1' }]);
      // Nenhuma outra trava depois das duas primeiras.
      expect(comandos.slice(2).filter((c) => c.trava)).toEqual([]);
      expect(resumo(comandos)).toEqual(
        expect.arrayContaining(['usuarios first', 'reservas update']),
      );
      expect(tabelas.reservas[0]).toMatchObject({
        status: decisao.status,
        decidida_por: 'admin-a',
      });
    },
  );

  it('reserva inexistente: 404 sem travar espaço nem gravar', async () => {
    const { resultado, comandos } = decidir(APROVAR, 'nao-existe');

    await expect(resultado).rejects.toThrow(NotFoundException);
    expect(resumo(comandos)).toEqual(['reservas first FOR UPDATE']);
  });

  it('reserva de outro condomínio: 403 depois das travas, sem gravar', async () => {
    tabelas.reservas = [reserva({ uuid_condominio: 'cond-b' })];

    const { resultado, comandos } = decidir(APROVAR);

    await expect(resultado).rejects.toThrow(ForbiddenException);
    expect(resumo(comandos).slice(0, 2)).toEqual([
      'reservas first FOR UPDATE',
      'espacos first FOR UPDATE',
    ]);
    expect(resumo(comandos)).not.toContain('reservas update');
  });

  it('reserva que não está pendente: 400, sem gravar', async () => {
    tabelas.reservas = [reserva({ status: StatusReserva.CONFIRMADA })];

    const { resultado, comandos } = decidir(APROVAR);

    await expect(resultado).rejects.toThrow(
      'Só reservas pendentes podem ser aprovadas ou recusadas.',
    );
    expect(resumo(comandos)).not.toContain('reservas update');
  });

  describe('Pendente que já passou', () => {
    it.each<[string, Decisao, Linha]>([
      ['aprovar a de ontem', APROVAR, { data: '2031-03-09' }],
      ['recusar a de ontem', RECUSAR, { data: '2031-03-09' }],
      [
        'aprovar a que terminou agora (09:00 às 10:00, agora 10:00)',
        APROVAR,
        { data: '2031-03-10', hora_inicio: '09:00:00', hora_fim: '10:00:00' },
      ],
      [
        'aprovar a de dia inteiro de ontem',
        APROVAR,
        { data: '2031-03-09', hora_inicio: null, hora_fim: null },
      ],
    ])('%s: 400, sem alterar a reserva', async (_rotulo, decisao, dados) => {
      tabelas.reservas = [reserva(dados)];

      const { resultado, comandos } = decidir(decisao);

      await expect(resultado).rejects.toThrow(
        new BadRequestException(
          'A reserva já terminou e não pode mais ser aprovada ou recusada.',
        ),
      );
      expect(resumo(comandos)).not.toContain('reservas update');
      expect(tabelas.reservas[0]).toMatchObject({
        status: StatusReserva.PENDENTE,
        motivo: null,
        decidida_por: null,
      });
    });

    it.each<[string, Linha]>([
      [
        'a que já começou e não terminou (10:00 às 11:00)',
        { data: '2031-03-10', hora_inicio: '10:00:00', hora_fim: '11:00:00' },
      ],
      [
        'a de dia inteiro de hoje',
        { data: '2031-03-10', hora_inicio: null, hora_fim: null },
      ],
    ])('%s ainda pode ser aprovada', async (_rotulo, dados) => {
      tabelas.reservas = [reserva(dados)];

      const { resultado } = decidir(APROVAR);
      await resultado;

      expect(tabelas.reservas[0]).toMatchObject({
        status: StatusReserva.CONFIRMADA,
      });
    });
  });
});

const SUPER: JwtPayload = {
  sub: 'super-1',
  nome: 'Super',
  email: 'super@teste.com',
  perfil: Perfil.SUPER,
};

/**
 * `criarEmNomeDeMorador` (change `reserva-pela-administracao`): o
 * `ModuloAtivoGuard` deixa o `super` passar sempre, e o service confere o
 * módulo `reservas` no condomínio do espaço, para todos. A leitura vem logo
 * depois da trava do espaço (a primeira da transação) e antes da do morador,
 * na transação recebida, sem uma segunda conexão do pool.
 */
describe('ReservasService.criarEmNomeDeMorador: módulo no condomínio do espaço', () => {
  const DTO = {
    uuid_morador: 'morador-inexistente',
    uuid_espaco: 'espaco-b',
    data: '2031-03-12',
    hora_inicio: '08:00',
  } as CreateReservaEmNomeDeMoradorDto;

  /** Roda como o `super`, com o módulo do B no estado dado. */
  const criar = (ativo: 0 | 1) => {
    const { trx, comandos } = transacaoFalsa({
      espacos: [
        { uuid: 'espaco-b', uuid_condominio: 'cond-b', nome: 'Quadra' },
      ],
      condominio_modulos: [
        { uuid_condominio: 'cond-b', modulo: 'reservas', ativo },
      ],
      usuarios: [],
    });
    const escopo = new EscopoCondominioService(knexProibido);
    const service = new ReservasService(
      knexProibido,
      escopo,
      new EspacosService(
        knexProibido,
        escopo,
        {} as PrivacidadeRespostaService,
      ),
      new TempoCondominioService(knexProibido, { agora: () => AGORA }),
      new ModulosService(knexProibido),
    );

    return {
      resultado: service.criarEmNomeDeMorador(DTO, SUPER, trx),
      comandos,
    };
  };

  it('desligado: a recusa do guard (403 MODULO_INATIVO) logo depois da trava do espaço, sem ler o morador nem gravar', async () => {
    const { resultado, comandos } = criar(0);

    await expect(resultado).rejects.toBeInstanceOf(ForbiddenException);
    await expect(resultado).rejects.toMatchObject({
      response: excecaoModuloInativo('reservas').getResponse(),
    });
    expect(resumo(comandos)).toEqual([
      'espacos first FOR UPDATE',
      'condominio_modulos first',
    ]);
    expect(comandos[1].filtros).toEqual([
      { uuid_condominio: 'cond-b', modulo: 'reservas' },
    ]);
  });

  it('ligado: segue para o morador escolhido (aqui, o 404 dele)', async () => {
    const { resultado, comandos } = criar(1);

    await expect(resultado).rejects.toThrow(
      new NotFoundException('Morador não encontrado.'),
    );
    expect(resumo(comandos)).toEqual([
      'espacos first FOR UPDATE',
      'condominio_modulos first',
      'usuarios first',
    ]);
  });
});
