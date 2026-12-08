import { BloqueioRegra, bloqueioCobreData, bloqueioDaData } from './bloqueio';

/**
 * "Data bloqueada?" (change `reservas-de-espacos`, tarefa 2.3, spec
 * `espacos-reservaveis`, "Bloqueios de datas pelo admin"): datas inclusivas,
 * o bloqueio anual pelo dia e mês (inclusive na virada de ano) e o bloqueio
 * geral, sem espaço, valendo para todos os espaços do condomínio.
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
    motivo: 'Motivo de teste',
    ...extra,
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

  describe('bloqueioDaData', () => {
    const SALAO = 'espaco-salao';
    const QUADRA = 'espaco-quadra';

    it('bloqueio geral (sem espaço) vale para todos os espaços do condomínio', () => {
      const geral = bloqueio('2027-02-05', '2027-02-10', {
        motivo: 'Carnaval',
      });

      expect(bloqueioDaData([geral], SALAO, '2027-02-06')).toBe(geral);
      expect(bloqueioDaData([geral], QUADRA, '2027-02-06')).toBe(geral);
    });

    it('bloqueio de espaço vale só para ele', () => {
      const doSalao = anual('2026-12-25');
      doSalao.uuid_espaco = SALAO;

      expect(bloqueioDaData([doSalao], SALAO, '2027-12-25')).toBe(doSalao);
      expect(bloqueioDaData([doSalao], QUADRA, '2027-12-25')).toBeUndefined();
    });

    it('com o geral e o do espaço na mesma data, vale o do espaço (motivo mais específico)', () => {
      const geral = bloqueio('2027-12-20', '2027-12-31', { motivo: 'Recesso' });
      const doSalao = anual('2026-12-25');
      doSalao.uuid_espaco = SALAO;
      doSalao.motivo = 'Natal';

      expect(
        bloqueioDaData([geral, doSalao], SALAO, '2027-12-25')?.motivo,
      ).toBe('Natal');
      expect(
        bloqueioDaData([geral, doSalao], QUADRA, '2027-12-25')?.motivo,
      ).toBe('Recesso');
    });

    it('data livre: nenhum bloqueio', () => {
      expect(
        bloqueioDaData([bloqueio('2027-02-05')], SALAO, '2027-02-06'),
      ).toBeUndefined();
    });
  });
});
