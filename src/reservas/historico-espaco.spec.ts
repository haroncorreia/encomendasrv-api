import { Knex } from 'knex';
import {
  informacoesDoEspaco,
  mudouInformacoes,
  registrarHistorico,
} from './historico-espaco';

/**
 * Termos com mais de 2.048 caracteres, o tamanho em que a auditoria corta os
 * valores (`TAMANHO_MAX_VALOR_CHARS`, Issue #291): o histórico não corta.
 */
const TERMOS_LONGOS = `<p>${'Regra do salão. '.repeat(200)}</p>`;

/** O salão como o mysql2 devolve a linha: a taxa (DECIMAL) como texto. */
const SALAO = {
  taxa_valor: '273.00',
  prazo_cancelamento_sem_taxa_dias: 21,
  termos_uso: '<p>Termos do salão</p>',
};

const SEM_INFORMACOES = {
  taxa_valor: null,
  prazo_cancelamento_sem_taxa_dias: null,
  termos_uso: null,
};

/**
 * Histórico das informações do espaço (change `ciencia-da-taxa-na-reserva`,
 * card #308, tarefa 1.1, design D2, spec `espacos-reservaveis`, "Histórico
 * das informações do espaço"): as funções que normalizam e comparam a taxa,
 * o prazo e os termos, sem banco, e o insert do registro.
 */
describe('historico-espaco', () => {
  it('os termos do teste passam dos 2.048 caracteres da auditoria', () => {
    expect(TERMOS_LONGOS.length).toBeGreaterThan(2048);
  });

  describe('informacoesDoEspaco', () => {
    it('a taxa do DECIMAL (texto no mysql2) vira número; o prazo e os termos ficam como estão', () => {
      expect(informacoesDoEspaco(SALAO)).toEqual({
        taxa_valor: 273,
        prazo_cancelamento_sem_taxa_dias: 21,
        termos_uso: '<p>Termos do salão</p>',
      });
    });

    it('taxa numérica continua número', () => {
      expect(
        informacoesDoEspaco({ ...SALAO, taxa_valor: 25.5 }).taxa_valor,
      ).toBe(25.5);
    });

    it('sem taxa, prazo nem termos: tudo nulo', () => {
      expect(informacoesDoEspaco(SEM_INFORMACOES)).toEqual(SEM_INFORMACOES);
    });

    it('termos com mais de 2.048 caracteres saem inteiros', () => {
      expect(
        informacoesDoEspaco({ ...SALAO, termos_uso: TERMOS_LONGOS }).termos_uso,
      ).toBe(TERMOS_LONGOS);
    });

    it('só os três valores, sem nada mais da linha do espaço', () => {
      const linha = {
        ...SALAO,
        uuid: 'espaco-1',
        uuid_condominio: 'cond-a',
        nome: 'Salão de festas',
        updated_by: 'admin@teste.com',
      };

      expect(Object.keys(informacoesDoEspaco(linha)).sort()).toEqual([
        'prazo_cancelamento_sem_taxa_dias',
        'taxa_valor',
        'termos_uso',
      ]);
    });
  });

  describe('mudouInformacoes', () => {
    it('falso com os três valores iguais, inclusive a taxa "273.00" × 273', () => {
      expect(mudouInformacoes(SALAO, { ...SALAO, taxa_valor: 273 })).toBe(
        false,
      );
    });

    it('falso sem taxa, prazo nem termos dos dois lados', () => {
      expect(mudouInformacoes(SEM_INFORMACOES, { ...SEM_INFORMACOES })).toBe(
        false,
      );
    });

    it.each<[string, Partial<typeof SALAO> | Record<string, unknown>]>([
      ['a taxa', { taxa_valor: 300 }],
      ['a taxa para nula', { taxa_valor: null }],
      ['a taxa para zero', { taxa_valor: '0.00' }],
      ['o prazo', { prazo_cancelamento_sem_taxa_dias: 30 }],
      ['o prazo para nulo', { prazo_cancelamento_sem_taxa_dias: null }],
      ['os termos', { termos_uso: '<p>Termos novos</p>' }],
      ['os termos para nulos', { termos_uso: null }],
    ])('verdadeiro quando muda %s', (_rotulo, mudanca) => {
      expect(mudouInformacoes(SALAO, { ...SALAO, ...mudanca })).toBe(true);
    });

    it('verdadeiro quando o espaço sem informações ganha a taxa', () => {
      expect(
        mudouInformacoes(SEM_INFORMACOES, {
          ...SEM_INFORMACOES,
          taxa_valor: '150.00',
        }),
      ).toBe(true);
    });

    it('termos longos: compara o texto inteiro, e a diferença depois do caractere 2.048 conta', () => {
      const outros = TERMOS_LONGOS.replace(/\. <\/p>$/, '! </p>');
      expect(outros).not.toBe(TERMOS_LONGOS);
      expect(outros.slice(0, 2048)).toBe(TERMOS_LONGOS.slice(0, 2048));

      const comTermos = { ...SALAO, termos_uso: TERMOS_LONGOS };
      expect(mudouInformacoes(comTermos, { ...comTermos })).toBe(false);
      expect(
        mudouInformacoes(comTermos, { ...SALAO, termos_uso: outros }),
      ).toBe(true);
    });
  });

  describe('registrarHistorico', () => {
    it('grava o espaço, o condomínio, os três valores (com os termos inteiros) e o autor, e devolve o uuid do registro', async () => {
      const inseridos: Array<{ tabela: string; linha: object }> = [];
      const trx = ((tabela: string) => ({
        insert: (linha: object) => {
          inseridos.push({ tabela, linha });
          return Promise.resolve([1]);
        },
      })) as unknown as Knex.Transaction;

      const uuid = await registrarHistorico(
        trx,
        {
          uuid: 'espaco-1',
          uuid_condominio: 'cond-a',
          ...SALAO,
          termos_uso: TERMOS_LONGOS,
        },
        'admin@teste.com',
      );

      expect(uuid).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
      expect(inseridos).toEqual([
        {
          tabela: 'espaco_historico_informacoes',
          linha: {
            uuid,
            uuid_condominio: 'cond-a',
            uuid_espaco: 'espaco-1',
            taxa_valor: 273,
            prazo_cancelamento_sem_taxa_dias: 21,
            termos_uso: TERMOS_LONGOS,
            created_by: 'admin@teste.com',
          },
        },
      ]);
    });
  });
});
