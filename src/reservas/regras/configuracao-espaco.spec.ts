import { LimiteTipo } from '../enums/limite-tipo.enum';
import { ModoEspaco } from '../enums/modo-espaco.enum';
import { QuemPodeReservar } from '../enums/quem-pode-reservar.enum';
import {
  ConfiguracaoEspaco,
  erroDaTaxaDoPrazo,
  errosDaConfiguracao,
  MENSAGENS_CONFIGURACAO as M,
  normalizarConfiguracao,
} from './configuracao-espaco';

/**
 * Regras de configuração de um espaço por modo (change `reservas-de-espacos`,
 * tarefa 2.2, spec `espacos-reservaveis`): o que cada modo exige, e o que ele
 * ignora. Função pura, aplicada ao estado final do espaço (o corpo do `POST`,
 * ou o espaço gravado com o `PATCH` por cima).
 */
describe('Configuração de espaço por modo', () => {
  const regras = {
    antecedencia_min_dias: 1,
    antecedencia_max_dias: 30,
    limite_tipo: LimiteTipo.HORAS_POR_DIA,
    limite_valor: 1,
    quem_pode_reservar: QuemPodeReservar.PROPRIETARIO,
    requer_aprovacao: false,
  };

  const semNada: ConfiguracaoEspaco = {
    modo: ModoEspaco.LIVRE,
    hora_abertura: null,
    hora_fechamento: null,
    duracao_bloco_minutos: null,
    antecedencia_min_dias: null,
    antecedencia_max_dias: null,
    limite_tipo: null,
    limite_valor: null,
    quem_pode_reservar: null,
    requer_aprovacao: false,
  };

  const quadra: ConfiguracaoEspaco = {
    ...semNada,
    ...regras,
    modo: ModoEspaco.HORARIO,
    hora_abertura: '06:00',
    hora_fechamento: '22:00',
    duracao_bloco_minutos: 60,
  };

  const salao: ConfiguracaoEspaco = {
    ...semNada,
    ...regras,
    modo: ModoEspaco.DIA_INTEIRO,
    antecedencia_min_dias: 2,
    antecedencia_max_dias: 150,
    limite_tipo: LimiteTipo.RESERVAS_ATIVAS,
    quem_pode_reservar: QuemPodeReservar.PROPRIETARIO_E_LOCATARIO,
  };

  describe('errosDaConfiguracao', () => {
    it.each<[string, ConfiguracaoEspaco]>([
      ['horário completo (quadra)', quadra],
      ['dia inteiro sem horário (salão)', salao],
      ['livre sem regras (academia)', semNada],
      [
        'exatamente um bloco (06:00 às 07:00, 60 min)',
        { ...quadra, hora_fechamento: '07:00' },
      ],
      [
        'fechamento à meia-noite (24:00)',
        { ...quadra, hora_abertura: '22:00', hora_fechamento: '24:00' },
      ],
      [
        'antecedência mínima igual à máxima',
        { ...quadra, antecedencia_min_dias: 5, antecedencia_max_dias: 5 },
      ],
      [
        'antecedência mínima zero (reserva no mesmo dia)',
        { ...quadra, antecedencia_min_dias: 0 },
      ],
      [
        'horário em HH:MM:SS, como o banco devolve',
        { ...quadra, hora_abertura: '06:00:00', hora_fechamento: '22:00:00' },
      ],
    ])('válida: %s', (_rotulo, config) => {
      expect(errosDaConfiguracao(config)).toEqual([]);
    });

    it('Modo horário sem horário de funcionamento: uma mensagem para cada campo que falta', () => {
      expect(
        errosDaConfiguracao({
          ...quadra,
          hora_abertura: null,
          hora_fechamento: null,
          duracao_bloco_minutos: null,
        }),
      ).toEqual([
        M.horaAberturaObrigatoria,
        M.horaFechamentoObrigatoria,
        M.duracaoBlocoObrigatoria,
      ]);
    });

    it.each<[string, Partial<ConfiguracaoEspaco>]>([
      ['fechamento igual à abertura', { hora_fechamento: '06:00' }],
      [
        'fechamento antes da abertura',
        { hora_abertura: '22:00', hora_fechamento: '06:00' },
      ],
    ])('%s: fechamento tem de ser posterior', (_rotulo, mudanca) => {
      expect(errosDaConfiguracao({ ...quadra, ...mudanca })).toEqual([
        M.fechamentoAntesDaAbertura,
      ]);
    });

    it('intervalo que não comporta um bloco: 06:00 às 06:30 com blocos de 60 min', () => {
      expect(
        errosDaConfiguracao({ ...quadra, hora_fechamento: '06:30' }),
      ).toEqual([M.semBlocoNoHorario]);
    });

    it.each([ModoEspaco.HORARIO, ModoEspaco.DIA_INTEIRO])(
      'modo %s sem as regras de reserva: uma mensagem para cada regra que falta',
      (modo) => {
        const base = modo === ModoEspaco.HORARIO ? quadra : salao;
        expect(
          errosDaConfiguracao({
            ...base,
            antecedencia_min_dias: null,
            antecedencia_max_dias: null,
            limite_tipo: null,
            limite_valor: null,
            quem_pode_reservar: null,
          }),
        ).toEqual([
          M.antecedenciaMinObrigatoria,
          M.antecedenciaMaxObrigatoria,
          M.limiteTipoObrigatorio,
          M.limiteValorObrigatorio,
          M.quemPodeReservarObrigatorio,
        ]);
      },
    );

    it('Antecedência mínima maior que a máxima (10 e 5): 400', () => {
      expect(
        errosDaConfiguracao({
          ...quadra,
          antecedencia_min_dias: 10,
          antecedencia_max_dias: 5,
        }),
      ).toEqual([M.antecedenciaMinMaiorQueMax]);
    });

    it('dia inteiro com limite em horas por dia: recusado, porque a reserva do dia inteiro não tem horas', () => {
      expect(
        errosDaConfiguracao({
          ...salao,
          limite_tipo: LimiteTipo.HORAS_POR_DIA,
        }),
      ).toEqual([M.diaInteiroSoComReservasAtivas]);
    });

    it('livre ignora regras e horários enviados: nada é exigido nem recusado', () => {
      expect(
        errosDaConfiguracao({
          ...quadra,
          modo: ModoEspaco.LIVRE,
          hora_fechamento: '06:00',
          antecedencia_min_dias: 10,
          antecedencia_max_dias: 5,
        }),
      ).toEqual([]);
    });

    it('dia inteiro ignora o horário enviado, mesmo inválido', () => {
      expect(
        errosDaConfiguracao({
          ...salao,
          hora_abertura: '22:00',
          hora_fechamento: '06:00',
          duracao_bloco_minutos: 60,
        }),
      ).toEqual([]);
    });
  });

  describe('normalizarConfiguracao', () => {
    it('horário: mantém tudo, com as horas em HH:MM', () => {
      expect(
        normalizarConfiguracao({
          ...quadra,
          hora_abertura: '06:00:00',
          hora_fechamento: '22:00:00',
        }),
      ).toEqual(quadra);
    });

    it('dia inteiro: zera os campos de horário', () => {
      expect(
        normalizarConfiguracao({
          ...salao,
          hora_abertura: '08:00',
          hora_fechamento: '20:00',
          duracao_bloco_minutos: 60,
        }),
      ).toEqual(salao);
    });

    it('livre: zera horário e regras, e a aprovação fica desligada', () => {
      expect(
        normalizarConfiguracao({
          ...quadra,
          modo: ModoEspaco.LIVRE,
          requer_aprovacao: true,
        }),
      ).toEqual(semNada);
    });
  });
});

/**
 * Taxa obrigatória com prazo de cancelamento (card #306, change
 * `exigir-taxa-com-prazo-de-cancelamento`): o prazo exige taxa maior que
 * zero; a taxa sem prazo continua válida. O MariaDB devolve o DECIMAL como
 * texto ("273.00"), por isso o valor gravado também é aceito como texto.
 */
describe('Taxa obrigatória com prazo de cancelamento', () => {
  it.each<[string, number | string | null, number | null]>([
    ['prazo sem taxa', null, 21],
    ['prazo com taxa 0', 0, 21],
    ['prazo com taxa gravada "0.00"', '0.00', 21],
    ['prazo 0 sem taxa', null, 0],
  ])('%s: erro', (_rotulo, taxa, prazo) => {
    expect(erroDaTaxaDoPrazo(taxa, prazo)).toBe(M.taxaComPrazo);
  });

  it.each<[string, number | string | null, number | null]>([
    ['prazo com taxa', 273, 21],
    ['prazo com taxa gravada "273.00"', '273.00', 21],
    ['taxa sem prazo', 150, null],
    ['taxa 0 sem prazo', 0, null],
    ['sem taxa e sem prazo', null, null],
  ])('%s: válido', (_rotulo, taxa, prazo) => {
    expect(erroDaTaxaDoPrazo(taxa, prazo)).toBeNull();
  });

  it('a mensagem diz o que preencher', () => {
    expect(M.taxaComPrazo).toBe(
      'Informe uma taxa de uso maior que zero para definir o prazo de cancelamento sem taxa.',
    );
  });
});
