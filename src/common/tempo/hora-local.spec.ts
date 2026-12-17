import {
  dataDoBanco,
  agoraLocal,
  dataHoraLocal,
  diaDaSemana,
  diasEntre,
  ehDataValida,
  horaDosMinutos,
  minutosDoDia,
  somarDias,
  somarMeses,
} from './hora-local';
import { Relogio } from './relogio';

/**
 * Hora local do condomínio (change `reservas-de-espacos`, design D1, tarefa
 * 1.1): o único ponto de conversão "agora → data e hora locais". A API roda
 * com `TZ=UTC`, mas o resultado não pode depender do fuso do processo: os
 * casos abaixo valem com qualquer `TZ`.
 */
describe('hora-local', () => {
  /** Relógio parado no instante informado (ISO com `Z`). */
  const relogioEm = (iso: string): Relogio => ({ agora: () => new Date(iso) });

  describe('agoraLocal(fuso, relogio)', () => {
    it('23:30 em Rio Branco é 04:30 UTC do dia seguinte: o "hoje" é o dia de Rio Branco', () => {
      expect(
        agoraLocal('America/Rio_Branco', relogioEm('2026-03-11T04:30:00Z')),
      ).toEqual({ data: '2026-03-10', hora: '23:30' });
    });

    it('22:30 de 10/03 em Rio Branco (03:30 de 11/03 em UTC): hoje é 10/03 (cenário da spec)', () => {
      expect(
        agoraLocal('America/Rio_Branco', relogioEm('2026-03-11T03:30:00Z')),
      ).toEqual({ data: '2026-03-10', hora: '22:30' });
    });

    it('virada de ano: 04:59 UTC de 01/01 ainda é 31/12 em Rio Branco, e 05:00 UTC já é 01/01', () => {
      expect(
        agoraLocal('America/Rio_Branco', relogioEm('2027-01-01T04:59:00Z')),
      ).toEqual({ data: '2026-12-31', hora: '23:59' });
      expect(
        agoraLocal('America/Rio_Branco', relogioEm('2027-01-01T05:00:00Z')),
      ).toEqual({ data: '2027-01-01', hora: '00:00' });
    });

    it('meia-noite sai como 00:00, nunca como 24:00', () => {
      expect(agoraLocal('UTC', relogioEm('2026-03-11T00:00:00Z'))).toEqual({
        data: '2026-03-11',
        hora: '00:00',
      });
    });

    it('horário de verão histórico (São Paulo, 2018): o mesmo instante UTC cai em dias diferentes em 2018 e em 2026', () => {
      // Em 01/12/2018 São Paulo estava em UTC−2 (horário de verão).
      expect(
        agoraLocal('America/Sao_Paulo', relogioEm('2018-12-01T02:30:00Z')),
      ).toEqual({ data: '2018-12-01', hora: '00:30' });
      // Em 2026 não há horário de verão: UTC−3.
      expect(
        agoraLocal('America/Sao_Paulo', relogioEm('2026-12-01T02:30:00Z')),
      ).toEqual({ data: '2026-11-30', hora: '23:30' });
    });

    it('início do horário de verão de 2018 em São Paulo: a meia-noite de 04/11 não existiu, 03:00 UTC já é 01:00', () => {
      expect(
        agoraLocal('America/Sao_Paulo', relogioEm('2018-11-04T02:59:00Z')),
      ).toEqual({ data: '2018-11-03', hora: '23:59' });
      expect(
        agoraLocal('America/Sao_Paulo', relogioEm('2018-11-04T03:00:00Z')),
      ).toEqual({ data: '2018-11-04', hora: '01:00' });
    });

    it('usa o relógio recebido, e não o do processo', () => {
      const relogio = {
        agora: jest.fn(() => new Date('2030-06-15T12:00:00Z')),
      };

      expect(agoraLocal('America/Rio_Branco', relogio)).toEqual({
        data: '2030-06-15',
        hora: '07:00',
      });
      expect(relogio.agora).toHaveBeenCalledTimes(1);
    });

    it('fuso inválido lança erro (a validação do condomínio impede de chegar aqui)', () => {
      expect(() =>
        agoraLocal('Marte/Base', relogioEm('2026-03-11T04:30:00Z')),
      ).toThrow(RangeError);
    });
  });

  describe('dataHoraLocal(instante, fuso)', () => {
    it('converte um instante qualquer, sem relógio', () => {
      expect(
        dataHoraLocal(new Date('2026-12-25T02:00:00Z'), 'America/Rio_Branco'),
      ).toEqual({ data: '2026-12-24', hora: '21:00' });
    });
  });

  describe('Relogio (provider)', () => {
    it('devolve o instante atual', () => {
      const antes = Date.now();
      const agora = new Relogio().agora().getTime();

      expect(agora).toBeGreaterThanOrEqual(antes);
      expect(agora).toBeLessThanOrEqual(Date.now());
    });
  });

  describe('diasEntre(de, ate)', () => {
    it.each<[string, string, number]>([
      ['2026-03-10', '2026-03-10', 0],
      ['2026-03-10', '2026-03-11', 1],
      ['2026-03-11', '2026-03-10', -1],
      ['2026-12-31', '2027-01-01', 1],
      ['2028-02-28', '2028-03-01', 2],
      ['2027-02-28', '2027-03-01', 1],
      ['2026-03-10', '2026-08-07', 150],
      // A mudança de horário de verão não encurta nem alonga o dia: só datas.
      ['2018-11-03', '2018-11-05', 2],
    ])('de %s até %s: %i', (de, ate, esperado) => {
      expect(diasEntre(de, ate)).toBe(esperado);
    });
  });

  describe('somarDias(data, dias)', () => {
    it.each<[string, number, string]>([
      ['2026-03-10', 0, '2026-03-10'],
      ['2026-03-10', 30, '2026-04-09'],
      ['2026-12-31', 1, '2027-01-01'],
      ['2028-02-28', 1, '2028-02-29'],
      ['2026-03-01', -1, '2026-02-28'],
    ])('%s + %i dias = %s', (data, dias, esperado) => {
      expect(somarDias(data, dias)).toBe(esperado);
    });
  });

  describe('ehDataValida(data)', () => {
    it.each(['2026-03-10', '2028-02-29', '2026-12-31'])('aceita %s', (data) => {
      expect(ehDataValida(data)).toBe(true);
    });

    it.each<[string, unknown]>([
      ['dia inexistente', '2026-02-30'],
      ['29/02 de ano não bissexto', '2027-02-29'],
      ['mês 13', '2026-13-01'],
      ['formato brasileiro', '10/03/2026'],
      ['com hora', '2026-03-10T00:00:00Z'],
      ['vazio', ''],
      ['não é texto', 20260310],
    ])('recusa %s', (_rotulo, data) => {
      expect(ehDataValida(data)).toBe(false);
    });
  });

  describe('minutosDoDia(hora) e horaDosMinutos(minutos)', () => {
    it.each<[string, number]>([
      ['00:00', 0],
      ['06:00', 360],
      ['08:30', 510],
      ['22:00:00', 1320],
      ['24:00', 1440],
    ])('%s = %i minutos', (hora, minutos) => {
      expect(minutosDoDia(hora)).toBe(minutos);
    });

    it.each<[number, string]>([
      [0, '00:00'],
      [510, '08:30'],
      [1320, '22:00'],
      [1440, '24:00'],
    ])('%i minutos = %s', (minutos, hora) => {
      expect(horaDosMinutos(minutos)).toBe(hora);
    });
  });
  describe('dataDoBanco(valor)', () => {
    it('DATE do mysql2 (meia-noite local): a data de calendário, em qualquer fuso do processo', () => {
      // O mysql2 cria o DATE com `new Date(ano, mês, dia)`, na hora local.
      expect(dataDoBanco(new Date(2027, 11, 25))).toBe('2027-12-25');
      expect(dataDoBanco(new Date(2027, 0, 1))).toBe('2027-01-01');
    });

    it('texto AAAA-MM-DD passa como está', () => {
      expect(dataDoBanco('2027-02-05')).toBe('2027-02-05');
    });
  });

  describe('somarMeses', () => {
    it.each([
      ['2031-03-10', -12, '2030-03-10'],
      ['2031-01-15', -1, '2030-12-15'],
      ['2030-12-15', 1, '2031-01-15'],
      // Dia que não existe no mês de destino: o último dia dele.
      ['2032-02-29', -12, '2031-02-28'],
      ['2031-03-31', -1, '2031-02-28'],
      ['2032-03-31', -1, '2032-02-29'],
      ['2031-05-31', -1, '2031-04-30'],
      ['2031-03-10', 0, '2031-03-10'],
    ])('%s %i meses = %s', (data, meses, esperado) => {
      expect(somarMeses(data, meses)).toBe(esperado);
    });
  });

  /**
   * Dia da semana de uma data pura (change `bloqueios-recorrentes-por-horario`,
   * card #279, design D3): o bloqueio semanal confere o dia da data local do
   * condomínio, que não pode mudar com o fuso do processo.
   */
  describe('diaDaSemana(data)', () => {
    it.each<[string, number]>([
      ['2027-01-03', 0],
      ['2027-01-04', 1],
      ['2027-01-05', 2],
      ['2027-01-07', 4],
      ['2027-01-09', 6],
      ['2028-02-29', 2],
      ['9999-12-31', 5],
    ])('%s: %i (0 = domingo … 6 = sábado)', (data, esperado) => {
      expect(diaDaSemana(data)).toBe(esperado);
    });

    it.each(['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'America/Rio_Branco'])(
      'com o processo em %s, terça continua terça',
      (fuso) => {
        const original = process.env.TZ;
        process.env.TZ = fuso;
        try {
          expect(diaDaSemana('2027-01-05')).toBe(2);
        } finally {
          if (original === undefined) {
            delete process.env.TZ;
          } else {
            process.env.TZ = original;
          }
        }
      },
    );

    it('data fora do formato AAAA-MM-DD: RangeError', () => {
      expect(() => diaDaSemana('05/01/2027')).toThrow(RangeError);
    });
  });
});
