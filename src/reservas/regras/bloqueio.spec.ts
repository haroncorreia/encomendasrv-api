import { DATA_SEM_TERMINO } from '../reservas.constants';
import {
  BloqueioRegra,
  bloqueioCobreData,
  bloqueioCobrePeriodo,
  bloqueioDoDia,
  bloqueioDoPeriodo,
  descreverPeriodoDoBloqueio,
  diasParaMascara,
  mascaraParaDias,
} from './bloqueio';
import { PeriodoReserva } from './regras-reserva';

/**
 * "Data bloqueada?" (change `reservas-de-espacos`, tarefa 2.3, spec
 * `espacos-reservaveis`, "Bloqueios de datas pelo admin"): datas inclusivas,
 * o bloqueio anual pelo dia e mês (inclusive na virada de ano) e o bloqueio
 * geral, sem espaço, valendo para todos os espaços do condomínio. Com a change
 * `bloqueios-recorrentes-por-horario` (card #279, tarefa 1.2, design D1 e
 * D3), também o bloqueio semanal (`dias_semana`) e o por faixa de horário.
 */
describe('Bloqueios de datas', () => {
  const bloqueio = (
    data_inicio: string,
    data_fim: string = data_inicio,
    extra: Partial<BloqueioRegra> = {},
  ): BloqueioRegra => ({
    uuid_espaco: null,
    data_inicio,
    data_fim,
    recorrente_anual: false,
    dias_semana: null,
    hora_inicio: null,
    hora_fim: null,
    motivo: 'Motivo de teste',
    ...extra,
  });

  const bloco = (
    data: string,
    hora_inicio: string,
    hora_fim: string,
  ): PeriodoReserva => ({ data, hora_inicio, hora_fim });

  const diaInteiro = (data: string): PeriodoReserva => ({
    data,
    hora_inicio: null,
    hora_fim: null,
  });

  const SALAO = 'espaco-salao';
  const QUADRA = 'espaco-quadra';

  /** Exemplo 1 do cliente: o salão às terças e quintas, sem término. */
  const salaoTercaEQuinta = bloqueio('2027-01-05', DATA_SEM_TERMINO, {
    uuid_espaco: SALAO,
    dias_semana: [2, 4],
    motivo: 'Manutenção semanal',
  });

  /** Exemplo 2 do cliente: a quadra seg/qua/sex das 08:00 às 10:00. */
  const aulasNaQuadra = bloqueio('2027-01-04', DATA_SEM_TERMINO, {
    uuid_espaco: QUADRA,
    dias_semana: [1, 3, 5],
    hora_inicio: '08:00',
    hora_fim: '10:00',
    motivo: 'Aulas das crianças',
  });

  describe('diasParaMascara e mascaraParaDias (bit d = dia d, 0 = domingo)', () => {
    it.each<[string, number[], number]>([
      ['seg, qua e sex', [1, 3, 5], 42],
      ['ter e qui', [2, 4], 20],
      ['domingo (bit 0)', [0], 1],
      ['sábado (bit 6)', [6], 64],
      ['todos os dias', [0, 1, 2, 3, 4, 5, 6], 127],
    ])('%s: %j ↔ %i', (_rotulo, dias, mascara) => {
      expect(diasParaMascara(dias)).toBe(mascara);
      expect(mascaraParaDias(mascara)).toEqual(dias);
    });

    it('a ordem da lista não muda a máscara, e a volta sai em ordem crescente', () => {
      expect(diasParaMascara([5, 1, 3])).toBe(42);
      expect(mascaraParaDias(42)).toEqual([1, 3, 5]);
    });

    it('máscara nula (bloqueio que não é semanal): nulo', () => {
      expect(mascaraParaDias(null)).toBeNull();
    });

    it('bits além do sábado são ignorados', () => {
      expect(mascaraParaDias(128 + 4)).toEqual([2]);
    });
  });

  const anual = (data_inicio: string, data_fim: string = data_inicio) =>
    bloqueio(data_inicio, data_fim, { recorrente_anual: true });

  describe('bloqueioCobreData', () => {
    describe('intervalo (sem repetição anual)', () => {
      const carnaval = bloqueio('2027-02-05', '2027-02-10');

      it.each(['2027-02-05', '2027-02-07', '2027-02-10'])(
        'Bloqueio de Carnaval cobre %s (datas inclusivas)',
        (data) => {
          expect(bloqueioCobreData(carnaval, data)).toBe(true);
        },
      );

      it.each(['2027-02-04', '2027-02-11', '2028-02-07', '2026-02-07'])(
        'não cobre %s',
        (data) => {
          expect(bloqueioCobreData(carnaval, data)).toBe(false);
        },
      );

      it('um dia só', () => {
        expect(bloqueioCobreData(bloqueio('2027-03-12'), '2027-03-12')).toBe(
          true,
        );
        expect(bloqueioCobreData(bloqueio('2027-03-12'), '2027-03-13')).toBe(
          false,
        );
      });

      it('intervalo que atravessa o ano, sem repetição: só aquela virada', () => {
        const virada = bloqueio('2026-12-30', '2027-01-02');
        expect(
          ['2026-12-31', '2027-01-01', '2027-12-31', '2028-01-01'].map((d) =>
            bloqueioCobreData(virada, d),
          ),
        ).toEqual([true, true, false, false]);
      });
    });

    describe('anual', () => {
      it.each(['2026-12-25', '2027-12-25', '2035-12-25', '2025-12-25'])(
        'Bloqueio anual de 25/12 cobre %s (qualquer ano)',
        (data) => {
          expect(bloqueioCobreData(anual('2026-12-25'), data)).toBe(true);
        },
      );

      it.each(['2027-12-24', '2027-12-26', '2027-11-25'])(
        'o de 25/12 não cobre %s',
        (data) => {
          expect(bloqueioCobreData(anual('2026-12-25'), data)).toBe(false);
        },
      );

      it('virada de 31/12 a 01/01: cobre os dois dias de qualquer ano, e nada além', () => {
        const virada = anual('2026-12-31', '2027-01-01');
        expect(
          [
            '2030-12-31',
            '2031-01-01',
            '2030-12-30',
            '2031-01-02',
            '2027-06-15',
          ].map((d) => bloqueioCobreData(virada, d)),
        ).toEqual([true, true, false, false, false]);
      });

      it('vários dias no mesmo ano: 24/12 a 26/12', () => {
        const natal = anual('2026-12-24', '2026-12-26');
        expect(
          ['2029-12-24', '2029-12-25', '2029-12-26', '2029-12-27'].map((d) =>
            bloqueioCobreData(natal, d),
          ),
        ).toEqual([true, true, true, false]);
      });

      it('29/02: cobre o dia nos anos bissextos e nada nos outros', () => {
        const bissexto = anual('2028-02-29');
        expect(
          ['2032-02-29', '2027-02-28', '2027-03-01'].map((d) =>
            bloqueioCobreData(bissexto, d),
          ),
        ).toEqual([true, false, false]);
      });

      it('anual de um ano ou mais cobre qualquer data', () => {
        const anoInteiro = anual('2026-03-01', '2027-03-01');
        expect(
          ['2030-02-28', '2030-03-01', '2030-09-15'].map((d) =>
            bloqueioCobreData(anoInteiro, d),
          ),
        ).toEqual([true, true, true]);
      });
    });
  });

  describe('bloqueio semanal (bloqueioCobreData com dias_semana)', () => {
    it('Salão às terças e quintas: cobre terças e quintas e não cobre quartas', () => {
      expect(
        [
          '2027-01-05', // terça
          '2027-01-07', // quinta
          '2027-03-30', // terça
          '2027-01-06', // quarta
          '2027-01-08', // sexta
        ].map((d) => bloqueioCobreData(salaoTercaEQuinta, d)),
      ).toEqual([true, true, true, false, false]);
    });

    it('fora da vigência não cobre: antes do início e depois do fim', () => {
      const ateMarco = { ...salaoTercaEQuinta, data_fim: '2027-03-31' };
      expect(
        [
          '2026-12-31', // quinta, antes do início
          '2027-03-30', // terça, na vigência
          '2027-04-01', // quinta, depois do fim
          '2027-04-06', // terça, depois do fim
        ].map((d) => bloqueioCobreData(ateMarco, d)),
      ).toEqual([false, true, false, false]);
    });

    it('sem término (9999-12-31): cobre as terças de qualquer ano adiante', () => {
      expect(bloqueioCobreData(salaoTercaEQuinta, '2040-01-03')).toBe(true);
      expect(bloqueioCobreData(salaoTercaEQuinta, '9999-12-28')).toBe(true);
    });

    it('não semanal (dias_semana nulo): vale em todos os dias da vigência, como antes', () => {
      const carnaval = bloqueio('2027-02-05', '2027-02-10');
      expect(
        ['2027-02-05', '2027-02-06', '2027-02-07', '2027-02-10'].every((d) =>
          bloqueioCobreData(carnaval, d),
        ),
      ).toBe(true);
    });
  });

  describe('faixa de horário (bloqueioCobrePeriodo)', () => {
    it('Aulas na quadra numa segunda: cobre 08–09 e 09–10, e não 07–08 nem 10–11 (fim exclusivo)', () => {
      expect(
        [
          bloco('2027-01-04', '08:00', '09:00'),
          bloco('2027-01-04', '09:00', '10:00'),
          bloco('2027-01-04', '07:00', '08:00'),
          bloco('2027-01-04', '10:00', '11:00'),
        ].map((p) => bloqueioCobrePeriodo(aulasNaQuadra, p)),
      ).toEqual([true, true, false, false]);
    });

    it('bloco que sobrepõe só parte da faixa: coberto', () => {
      expect(
        bloqueioCobrePeriodo(
          aulasNaQuadra,
          bloco('2027-01-04', '07:30', '08:30'),
        ),
      ).toBe(true);
      expect(
        bloqueioCobrePeriodo(
          aulasNaQuadra,
          bloco('2027-01-04', '09:30', '10:30'),
        ),
      ).toBe(true);
    });

    it('numa terça (dia não marcado), nenhum bloco é coberto', () => {
      expect(
        bloqueioCobrePeriodo(
          aulasNaQuadra,
          bloco('2027-01-05', '08:00', '09:00'),
        ),
      ).toBe(false);
    });

    it('período de dia inteiro (horas nulas) sobre a faixa: coberto', () => {
      expect(
        bloqueioCobrePeriodo(aulasNaQuadra, diaInteiro('2027-01-04')),
      ).toBe(true);
      expect(
        bloqueioCobrePeriodo(aulasNaQuadra, diaInteiro('2027-01-05')),
      ).toBe(false);
    });

    it('faixa com as horas como o banco devolve (HH:MM:SS)', () => {
      const doBanco = {
        ...aulasNaQuadra,
        hora_inicio: '08:00:00',
        hora_fim: '10:00:00',
      };
      expect(
        [
          bloco('2027-01-04', '09:00', '10:00'),
          bloco('2027-01-04', '10:00', '11:00'),
        ].map((p) => bloqueioCobrePeriodo(doBanco, p)),
      ).toEqual([true, false]);
    });

    it('bloqueio sem faixa cobre qualquer período da data, e nenhum de outra data', () => {
      const carnaval = bloqueio('2027-02-05', '2027-02-10');
      expect(
        [
          bloco('2027-02-06', '08:00', '09:00'),
          diaInteiro('2027-02-06'),
          bloco('2027-02-11', '08:00', '09:00'),
        ].map((p) => bloqueioCobrePeriodo(carnaval, p)),
      ).toEqual([true, true, false]);
    });
  });

  describe('bloqueioDoDia e bloqueioDoPeriodo (dia inteiro × faixa)', () => {
    const carnavalGeral = bloqueio('2027-02-01', '2027-02-28', {
      motivo: 'Carnaval',
    });

    it('bloqueioDoDia ignora as faixas: a segunda das aulas não fecha o dia da quadra', () => {
      expect(
        bloqueioDoDia([aulasNaQuadra], QUADRA, '2027-01-04'),
      ).toBeUndefined();
    });

    it('bloqueioDoDia considera o semanal de dia inteiro', () => {
      expect(bloqueioDoDia([salaoTercaEQuinta], SALAO, '2027-01-05')).toBe(
        salaoTercaEQuinta,
      );
      expect(
        bloqueioDoDia([salaoTercaEQuinta], SALAO, '2027-01-06'),
      ).toBeUndefined();
    });

    it('bloqueioDoPeriodo só considera as faixas: o bloqueio de dia inteiro fica com bloqueioDoDia', () => {
      expect(
        bloqueioDoPeriodo(
          [carnavalGeral],
          QUADRA,
          bloco('2027-02-01', '08:00', '09:00'),
        ),
      ).toBeUndefined();
      expect(
        bloqueioDoPeriodo(
          [carnavalGeral, aulasNaQuadra],
          QUADRA,
          bloco('2027-02-01', '08:00', '09:00'),
        ),
      ).toBe(aulasNaQuadra);
    });

    it('bloqueioDoPeriodo: o bloco fora da faixa e a faixa de outro espaço não valem', () => {
      expect(
        bloqueioDoPeriodo(
          [aulasNaQuadra],
          QUADRA,
          bloco('2027-01-04', '10:00', '11:00'),
        ),
      ).toBeUndefined();
      expect(
        bloqueioDoPeriodo(
          [aulasNaQuadra],
          'outra-quadra',
          bloco('2027-01-04', '08:00', '09:00'),
        ),
      ).toBeUndefined();
    });

    it('bloqueioDoPeriodo: com uma faixa geral (gravada fora da API) e a do espaço, vale a do espaço', () => {
      const faixaGeral = {
        ...aulasNaQuadra,
        uuid_espaco: null,
        motivo: 'Geral',
      };

      expect(
        bloqueioDoPeriodo(
          [faixaGeral, aulasNaQuadra],
          QUADRA,
          bloco('2027-01-04', '08:00', '09:00'),
        )?.motivo,
      ).toBe('Aulas das crianças');
    });
  });

  describe('bloqueioDoDia (precedência espaço × geral)', () => {
    it('bloqueio geral (sem espaço) vale para todos os espaços do condomínio', () => {
      const geral = bloqueio('2027-02-05', '2027-02-10', {
        motivo: 'Carnaval',
      });

      expect(bloqueioDoDia([geral], SALAO, '2027-02-06')).toBe(geral);
      expect(bloqueioDoDia([geral], QUADRA, '2027-02-06')).toBe(geral);
    });

    it('bloqueio de espaço vale só para ele', () => {
      const doSalao = anual('2026-12-25');
      doSalao.uuid_espaco = SALAO;

      expect(bloqueioDoDia([doSalao], SALAO, '2027-12-25')).toBe(doSalao);
      expect(bloqueioDoDia([doSalao], QUADRA, '2027-12-25')).toBeUndefined();
    });

    it('com o geral e o do espaço na mesma data, vale o do espaço (motivo mais específico)', () => {
      const geral = bloqueio('2027-12-20', '2027-12-31', { motivo: 'Recesso' });
      const doSalao = anual('2026-12-25');
      doSalao.uuid_espaco = SALAO;
      doSalao.motivo = 'Natal';

      expect(bloqueioDoDia([geral, doSalao], SALAO, '2027-12-25')?.motivo).toBe(
        'Natal',
      );
      expect(
        bloqueioDoDia([geral, doSalao], QUADRA, '2027-12-25')?.motivo,
      ).toBe('Recesso');
    });

    it('data livre: nenhum bloqueio', () => {
      expect(
        bloqueioDoDia([bloqueio('2027-02-05')], SALAO, '2027-02-06'),
      ).toBeUndefined();
    });
  });

  /**
   * Período legível, para a auditoria da criação e da remoção (change
   * `bloqueios-recorrentes-por-horario`, tarefa 2.3, design D8). O bloqueio
   * antigo sai como sempre saiu na remoção ("início a fim").
   */
  describe('descreverPeriodoDoBloqueio', () => {
    it.each<[string, BloqueioRegra, string]>([
      [
        'intervalo, como antes',
        bloqueio('2031-02-21', '2031-02-26'),
        '2031-02-21 a 2031-02-26',
      ],
      [
        'um dia só, como antes',
        bloqueio('2031-05-01'),
        '2031-05-01 a 2031-05-01',
      ],
      [
        'anual',
        bloqueio('2026-12-25', '2026-12-25', { recorrente_anual: true }),
        '2026-12-25 a 2026-12-25, todo ano',
      ],
      [
        'Exemplo 1 (semanal sem término)',
        salaoTercaEQuinta,
        'toda terça e quinta, a partir de 2027-01-05',
      ],
      [
        'Exemplo 2 (semanal com faixa e término)',
        { ...aulasNaQuadra, data_fim: '2027-03-31' },
        'toda segunda, quarta e sexta, 08:00–10:00, de 2027-01-04 a 2027-03-31',
      ],
      [
        'fim de semana',
        bloqueio('2027-01-02', DATA_SEM_TERMINO, { dias_semana: [0, 6] }),
        'todo sábado e domingo, a partir de 2027-01-02',
      ],
      [
        'dias úteis e fim de semana, em ordem de segunda a domingo',
        bloqueio('2027-01-01', DATA_SEM_TERMINO, { dias_semana: [6, 0, 5] }),
        'toda sexta e todo sábado e domingo, a partir de 2027-01-01',
      ],
      [
        'faixa sem dias da semana',
        bloqueio('2031-05-03', '2031-05-03', {
          hora_inicio: '14:00',
          hora_fim: '16:00',
        }),
        '2031-05-03 a 2031-05-03, 14:00–16:00',
      ],
      [
        'faixa com as horas como o banco devolve (HH:MM:SS)',
        { ...aulasNaQuadra, hora_inicio: '08:00:00', hora_fim: '10:00:00' },
        'toda segunda, quarta e sexta, 08:00–10:00, a partir de 2027-01-04',
      ],
    ])('%s', (_rotulo, doBloqueio, esperado) => {
      expect(descreverPeriodoDoBloqueio(doBloqueio)).toBe(esperado);
    });
  });
});
