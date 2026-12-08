import { VinculoMorador } from '../../usuarios/enums/vinculo-morador.enum';
import { LimiteTipo } from '../enums/limite-tipo.enum';
import { ModoEspaco } from '../enums/modo-espaco.enum';
import { QuemPodeReservar } from '../enums/quem-pode-reservar.enum';
import { CodigoRecusaReserva } from '../reservas.constants';
import { BloqueioRegra } from './bloqueio';
import {
  avaliarPedido,
  blocosDoDia,
  ContextoPedido,
  EspacoRegra,
  formatarData,
  jaComecou,
  jaTerminou,
  PeriodoReserva,
  periodoDoPedido,
  recusaDeAntecedencia,
  recusaDeBloqueio,
  recusaDeDias,
  recusaDeEspaco,
  recusaDeLimite,
  recusaDeSobreposicao,
  recusaDeVinculo,
} from './regras-reserva';

/**
 * Regras de reserva, sem banco (change `reservas-de-espacos`, tarefa 3.2,
 * spec `reservas-de-espacos`). O "agora" é sempre a data e a hora locais do
 * condomínio, já convertidas (design D1).
 */
describe('Regras de reserva', () => {
  const QUADRA: EspacoRegra = {
    uuid: 'quadra-tenis',
    nome: 'Quadra de tênis',
    ativo: true,
    modo: ModoEspaco.HORARIO,
    hora_abertura: '06:00:00',
    hora_fechamento: '22:00:00',
    duracao_bloco_minutos: 60,
    antecedencia_min_dias: 1,
    antecedencia_max_dias: 30,
    limite_tipo: LimiteTipo.HORAS_POR_DIA,
    limite_valor: 1,
    quem_pode_reservar: QuemPodeReservar.PROPRIETARIO,
  };

  const SALAO: EspacoRegra = {
    uuid: 'salao',
    nome: 'Salão de festas',
    ativo: true,
    modo: ModoEspaco.DIA_INTEIRO,
    hora_abertura: null,
    hora_fechamento: null,
    duracao_bloco_minutos: null,
    antecedencia_min_dias: 2,
    antecedencia_max_dias: 150,
    limite_tipo: LimiteTipo.RESERVAS_ATIVAS,
    limite_valor: 1,
    quem_pode_reservar: QuemPodeReservar.PROPRIETARIO_E_LOCATARIO,
  };

  /** 22:30 de 10/03 em Rio Branco (03:30 de 11/03 em UTC). */
  const AGORA = { data: '2027-03-10', hora: '22:30' };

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

  describe('formatarData', () => {
    it('AAAA-MM-DD vira DD/MM/AAAA', () => {
      expect(formatarData('2027-12-25')).toBe('25/12/2027');
    });
  });

  describe('blocosDoDia', () => {
    it('quadra das 06:00 às 22:00, blocos de 60 min: 16 blocos', () => {
      const blocos = blocosDoDia(QUADRA);
      expect(blocos).toHaveLength(16);
      expect(blocos[0]).toEqual({ hora_inicio: '06:00', hora_fim: '07:00' });
      expect(blocos[15]).toEqual({ hora_inicio: '21:00', hora_fim: '22:00' });
    });

    it('blocos de 90 min: o último termina até o fechamento', () => {
      const blocos = blocosDoDia({ ...QUADRA, duracao_bloco_minutos: 90 });
      expect(blocos).toHaveLength(10);
      expect(blocos[9]).toEqual({ hora_inicio: '19:30', hora_fim: '21:00' });
    });

    it('fechamento 24:00: o último bloco termina à meia-noite', () => {
      const blocos = blocosDoDia({ ...QUADRA, hora_fechamento: '24:00:00' });
      expect(blocos[blocos.length - 1]).toEqual({
        hora_inicio: '23:00',
        hora_fim: '24:00',
      });
    });

    it('dia inteiro não tem blocos', () => {
      expect(blocosDoDia(SALAO)).toEqual([]);
    });
  });

  describe('periodoDoPedido (bloco alinhado ao funcionamento)', () => {
    it('08:00 na quadra: o bloco das 08:00 às 09:00', () => {
      expect(
        periodoDoPedido(QUADRA, { data: '2027-03-11', hora_inicio: '08:00' }),
      ).toEqual({ ok: true, periodo: bloco('2027-03-11', '08:00', '09:00') });
    });

    it('o último bloco do dia é aceito', () => {
      expect(
        periodoDoPedido(QUADRA, { data: '2027-03-11', hora_inicio: '21:00' }),
      ).toEqual({ ok: true, periodo: bloco('2027-03-11', '21:00', '22:00') });
    });

    it.each([
      ['Hora quebrada', '08:30'],
      ['antes da abertura', '05:00'],
      ['bloco que passaria do fechamento', '22:00'],
    ])('%s: 400 com os inícios permitidos', (_rotulo, hora) => {
      expect(
        periodoDoPedido(QUADRA, { data: '2027-03-11', hora_inicio: hora }),
      ).toEqual({
        ok: false,
        recusa: {
          status: 400,
          mensagem:
            'Escolha um horário de início entre 06:00 e 21:00, a cada 60 minutos.',
        },
      });
    });

    it('sem hora no modo horário: 400', () => {
      expect(periodoDoPedido(QUADRA, { data: '2027-03-11' })).toEqual({
        ok: false,
        recusa: {
          status: 400,
          mensagem: 'Informe a hora de início (HH:MM) da reserva.',
        },
      });
    });

    it('dia inteiro: sem horas, mesmo que a hora venha no pedido', () => {
      expect(
        periodoDoPedido(SALAO, { data: '2027-05-01', hora_inicio: '08:00' }),
      ).toEqual({ ok: true, periodo: diaInteiro('2027-05-01') });
    });
  });

  describe('jaComecou e jaTerminou', () => {
    it.each<[string, PeriodoReserva, boolean, boolean]>([
      ['bloco de ontem', bloco('2027-03-09', '23:00', '24:00'), true, true],
      [
        'bloco de hoje já encerrado',
        bloco('2027-03-10', '21:00', '22:00'),
        true,
        true,
      ],
      [
        'bloco de hoje em andamento',
        bloco('2027-03-10', '22:00', '23:00'),
        true,
        false,
      ],
      [
        'bloco que começa agora',
        bloco('2027-03-10', '22:30', '23:00'),
        true,
        false,
      ],
      [
        'bloco de hoje mais tarde',
        bloco('2027-03-10', '23:00', '24:00'),
        false,
        false,
      ],
      [
        'bloco de amanhã cedo',
        bloco('2027-03-11', '00:00', '01:00'),
        false,
        false,
      ],
      ['dia inteiro de hoje', diaInteiro('2027-03-10'), true, false],
      ['dia inteiro de amanhã', diaInteiro('2027-03-11'), false, false],
      ['dia inteiro de ontem', diaInteiro('2027-03-09'), true, true],
    ])('%s', (_rotulo, periodo, comecou, terminou) => {
      expect(jaComecou(periodo, AGORA)).toBe(comecou);
      expect(jaTerminou(periodo, AGORA)).toBe(terminou);
    });
  });

  describe('recusaDeEspaco', () => {
    it('Espaço desativado: 400', () => {
      expect(recusaDeEspaco({ ...QUADRA, ativo: false })).toEqual({
        status: 400,
        mensagem:
          'O espaço "Quadra de tênis" não está disponível para reservas.',
      });
    });

    it('espaço de uso livre: 400', () => {
      expect(
        recusaDeEspaco({ ...QUADRA, nome: 'Academia', modo: ModoEspaco.LIVRE }),
      ).toEqual({
        status: 400,
        mensagem: 'O espaço "Academia" é de uso livre e não aceita reservas.',
      });
    });

    it('ativo e reservável: nenhuma recusa', () => {
      expect(recusaDeEspaco(QUADRA)).toBeNull();
      expect(recusaDeEspaco(SALAO)).toBeNull();
    });
  });

  describe('recusaDeVinculo (quem pode reservar)', () => {
    it('Locatário tenta reservar a quadra: 403 VINCULO_NAO_PERMITIDO', () => {
      expect(recusaDeVinculo(QUADRA, VinculoMorador.LOCATARIO)).toEqual({
        status: 403,
        codigo: CodigoRecusaReserva.VINCULO_NAO_PERMITIDO,
        mensagem:
          'O espaço "Quadra de tênis" só pode ser reservado por proprietários.',
      });
    });

    it('Locatário reserva o salão (proprietário e locatário)', () => {
      expect(recusaDeVinculo(SALAO, VinculoMorador.LOCATARIO)).toBeNull();
    });

    it('sem vínculo definido conta como proprietário', () => {
      expect(recusaDeVinculo(QUADRA, null)).toBeNull();
      expect(recusaDeVinculo(QUADRA, VinculoMorador.PROPRIETARIO)).toBeNull();
    });
  });

  describe('recusaDeAntecedencia (dias locais e bloco já começado)', () => {
    const MENSAGEM_QUADRA =
      'O espaço "Quadra de tênis" exige de 1 a 30 dias de antecedência.';

    it('Fim de noite em Rio Branco: às 22:30 de 10/03, amanhã é 11/03 (1 dia)', () => {
      expect(
        recusaDeAntecedencia(
          QUADRA,
          bloco('2027-03-11', '06:00', '07:00'),
          AGORA,
        ),
      ).toBeNull();
    });

    it('Quadra além de 30 dias: 400 FORA_DA_ANTECEDENCIA', () => {
      expect(
        recusaDeAntecedencia(
          QUADRA,
          bloco('2027-04-10', '08:00', '09:00'),
          AGORA,
        ),
      ).toEqual({
        status: 400,
        codigo: CodigoRecusaReserva.FORA_DA_ANTECEDENCIA,
        mensagem: MENSAGEM_QUADRA,
      });
    });

    it('exatamente 30 dias: aceito (limites inclusivos)', () => {
      expect(
        recusaDeAntecedencia(
          QUADRA,
          bloco('2027-04-09', '08:00', '09:00'),
          AGORA,
        ),
      ).toBeNull();
    });

    it('hoje, com mínimo de 1 dia: 400', () => {
      expect(
        recusaDeAntecedencia(
          QUADRA,
          bloco('2027-03-10', '23:00', '24:00'),
          AGORA,
        ),
      ).toMatchObject({ codigo: CodigoRecusaReserva.FORA_DA_ANTECEDENCIA });
    });

    it('data passada: 400', () => {
      expect(
        recusaDeAntecedencia(
          QUADRA,
          bloco('2027-03-01', '08:00', '09:00'),
          AGORA,
        ),
      ).toMatchObject({ status: 400, mensagem: MENSAGEM_QUADRA });
    });

    it('Salão com menos de 2 dias: informa que exige de 2 a 150 dias', () => {
      expect(
        recusaDeAntecedencia(SALAO, diaInteiro('2027-03-11'), AGORA),
      ).toEqual({
        status: 400,
        codigo: CodigoRecusaReserva.FORA_DA_ANTECEDENCIA,
        mensagem:
          'O espaço "Salão de festas" exige de 2 a 150 dias de antecedência.',
      });
    });

    describe('mínimo de 0 dias (reserva no mesmo dia)', () => {
      const MESMO_DIA = {
        ...QUADRA,
        hora_fechamento: '24:00:00',
        antecedencia_min_dias: 0,
      };

      it('bloco de hoje que ainda não começou: aceito', () => {
        expect(
          recusaDeAntecedencia(
            MESMO_DIA,
            bloco('2027-03-10', '23:00', '24:00'),
            AGORA,
          ),
        ).toBeNull();
      });

      it.each([
        ['já começou', '22:00', '23:00'],
        ['começa agora', '22:30', '23:30'],
      ])('bloco que %s: 400 FORA_DA_ANTECEDENCIA', (_rotulo, inicio, fim) => {
        expect(
          recusaDeAntecedencia(
            MESMO_DIA,
            bloco('2027-03-10', inicio, fim),
            AGORA,
          ),
        ).toEqual({
          status: 400,
          codigo: CodigoRecusaReserva.FORA_DA_ANTECEDENCIA,
          mensagem: 'Esse horário já começou. Escolha um horário futuro.',
        });
      });

      it('dia inteiro de hoje já começou: 400', () => {
        expect(
          recusaDeAntecedencia(
            { ...SALAO, antecedencia_min_dias: 0 },
            diaInteiro('2027-03-10'),
            AGORA,
          ),
        ).toEqual({
          status: 400,
          codigo: CodigoRecusaReserva.FORA_DA_ANTECEDENCIA,
          mensagem: 'Esse dia já começou. Escolha uma data futura.',
        });
      });
    });
  });

  describe('recusaDeDias (só a data, para a disponibilidade)', () => {
    it('hoje, com mínimo de 0 dias, não olha a hora', () => {
      expect(
        recusaDeDias(
          { ...QUADRA, antecedencia_min_dias: 0 },
          '2027-03-10',
          AGORA,
        ),
      ).toBeNull();
    });

    it('fora da faixa: a mesma recusa da antecedência', () => {
      expect(recusaDeDias(QUADRA, '2027-03-10', AGORA)).toEqual({
        status: 400,
        codigo: CodigoRecusaReserva.FORA_DA_ANTECEDENCIA,
        mensagem:
          'O espaço "Quadra de tênis" exige de 1 a 30 dias de antecedência.',
      });
    });
  });

  describe('recusaDeBloqueio', () => {
    const natal: BloqueioRegra = {
      uuid_espaco: 'salao',
      data_inicio: '2026-12-25',
      data_fim: '2026-12-25',
      recorrente_anual: true,
      motivo: 'Natal',
    };
    const carnaval: BloqueioRegra = {
      uuid_espaco: null,
      data_inicio: '2027-02-05',
      data_fim: '2027-02-10',
      recorrente_anual: false,
      motivo: 'Carnaval',
    };

    it('Salão no Natal: 400 DATA_BLOQUEADA com o motivo', () => {
      expect(recusaDeBloqueio(SALAO, '2027-12-25', [natal, carnaval])).toEqual({
        status: 400,
        codigo: CodigoRecusaReserva.DATA_BLOQUEADA,
        mensagem:
          'O espaço "Salão de festas" não aceita reservas em 25/12/2027. Motivo: Natal',
      });
    });

    it('bloqueio geral vale para a quadra', () => {
      expect(
        recusaDeBloqueio(QUADRA, '2027-02-08', [natal, carnaval]),
      ).toMatchObject({
        codigo: CodigoRecusaReserva.DATA_BLOQUEADA,
        mensagem: expect.stringContaining('Motivo: Carnaval'),
      });
    });

    it('bloqueio do salão não vale para a quadra', () => {
      expect(
        recusaDeBloqueio(QUADRA, '2027-12-25', [natal, carnaval]),
      ).toBeNull();
    });
  });

  describe('recusaDeSobreposicao', () => {
    const OCUPADO_QUADRA = {
      status: 409,
      codigo: CodigoRecusaReserva.HORARIO_OCUPADO,
      mensagem: 'O horário das 08:00 às 09:00 de 11/03/2027 já está reservado.',
    };

    it('Horário já ocupado: 409 HORARIO_OCUPADO', () => {
      expect(
        recusaDeSobreposicao(QUADRA, bloco('2027-03-11', '08:00', '09:00'), [
          bloco('2027-03-11', '08:00', '09:00'),
        ]),
      ).toEqual(OCUPADO_QUADRA);
    });

    it('blocos vizinhos não se sobrepõem', () => {
      expect(
        recusaDeSobreposicao(QUADRA, bloco('2027-03-11', '08:00', '09:00'), [
          bloco('2027-03-11', '07:00', '08:00'),
          bloco('2027-03-11', '09:00', '10:00'),
        ]),
      ).toBeNull();
    });

    it('sobreposição parcial (blocos de outra duração, de antes de uma mudança)', () => {
      expect(
        recusaDeSobreposicao(QUADRA, bloco('2027-03-11', '08:00', '09:00'), [
          bloco('2027-03-11', '07:30', '08:30'),
        ]),
      ).toEqual(OCUPADO_QUADRA);
    });

    it('reserva de dia inteiro ocupa todos os blocos do dia', () => {
      expect(
        recusaDeSobreposicao(QUADRA, bloco('2027-03-11', '08:00', '09:00'), [
          diaInteiro('2027-03-11'),
        ]),
      ).toEqual(OCUPADO_QUADRA);
    });

    it('dia inteiro: qualquer reserva ativa no dia ocupa o espaço', () => {
      expect(
        recusaDeSobreposicao(SALAO, diaInteiro('2027-05-01'), [
          bloco('2027-05-01', '10:00', '11:00'),
        ]),
      ).toEqual({
        status: 409,
        codigo: CodigoRecusaReserva.HORARIO_OCUPADO,
        mensagem: 'O espaço "Salão de festas" já está reservado em 01/05/2027.',
      });
    });

    it('outro dia não ocupa', () => {
      expect(
        recusaDeSobreposicao(SALAO, diaInteiro('2027-05-01'), [
          diaInteiro('2027-05-02'),
        ]),
      ).toBeNull();
    });
  });

  describe('recusaDeLimite (por unidade, só naquele espaço)', () => {
    describe('horas por dia', () => {
      it('Segunda hora na mesma quadra no mesmo dia: 409 LIMITE_RESERVAS_UNIDADE', () => {
        expect(
          recusaDeLimite(
            QUADRA,
            bloco('2027-03-11', '08:00', '09:00'),
            [bloco('2027-03-11', '06:00', '07:00')],
            AGORA,
          ),
        ).toEqual({
          status: 409,
          codigo: CodigoRecusaReserva.LIMITE_RESERVAS_UNIDADE,
          mensagem:
            'A unidade já atingiu o limite de 1 hora por dia em "Quadra de tênis".',
        });
      });

      it('hora em outro dia não conta', () => {
        expect(
          recusaDeLimite(
            QUADRA,
            bloco('2027-03-11', '08:00', '09:00'),
            [bloco('2027-03-12', '08:00', '09:00')],
            AGORA,
          ),
        ).toBeNull();
      });

      it('limite de 2 horas com 1 hora reservada: aceito; com 2: recusado', () => {
        const DUAS_HORAS = { ...QUADRA, limite_valor: 2 };
        const pedido = bloco('2027-03-11', '08:00', '09:00');

        expect(
          recusaDeLimite(
            DUAS_HORAS,
            pedido,
            [bloco('2027-03-11', '06:00', '07:00')],
            AGORA,
          ),
        ).toBeNull();
        expect(
          recusaDeLimite(
            DUAS_HORAS,
            pedido,
            [
              bloco('2027-03-11', '06:00', '07:00'),
              bloco('2027-03-11', '10:00', '11:00'),
            ],
            AGORA,
          ),
        ).toMatchObject({
          mensagem:
            'A unidade já atingiu o limite de 2 horas por dia em "Quadra de tênis".',
        });
      });

      it('bloco de 90 min com limite de 1 hora: recusado já no primeiro', () => {
        expect(
          recusaDeLimite(
            { ...QUADRA, duracao_bloco_minutos: 90 },
            bloco('2027-03-11', '06:00', '07:30'),
            [],
            AGORA,
          ),
        ).toMatchObject({
          codigo: CodigoRecusaReserva.LIMITE_RESERVAS_UNIDADE,
        });
      });
    });

    describe('reservas ativas', () => {
      it('Segunda reserva ativa do salão: 409 LIMITE_RESERVAS_UNIDADE', () => {
        expect(
          recusaDeLimite(
            SALAO,
            diaInteiro('2027-06-01'),
            [diaInteiro('2027-05-01')],
            AGORA,
          ),
        ).toEqual({
          status: 409,
          codigo: CodigoRecusaReserva.LIMITE_RESERVAS_UNIDADE,
          mensagem:
            'A unidade já atingiu o limite de 1 reserva ativa em "Salão de festas".',
        });
      });

      it('reserva que já terminou não conta', () => {
        expect(
          recusaDeLimite(
            SALAO,
            diaInteiro('2027-06-01'),
            [diaInteiro('2027-03-09')],
            AGORA,
          ),
        ).toBeNull();
      });

      it('reserva de hoje ainda não terminou: conta', () => {
        expect(
          recusaDeLimite(
            SALAO,
            diaInteiro('2027-06-01'),
            [diaInteiro('2027-03-10')],
            AGORA,
          ),
        ).not.toBeNull();
      });

      it('no modo horário, conta o bloco de hoje que ainda não terminou', () => {
        const ATIVAS = {
          ...QUADRA,
          limite_tipo: LimiteTipo.RESERVAS_ATIVAS,
          limite_valor: 2,
        };
        const pedido = bloco('2027-03-12', '08:00', '09:00');

        expect(
          recusaDeLimite(
            ATIVAS,
            pedido,
            [
              bloco('2027-03-10', '21:00', '22:00'),
              bloco('2027-03-11', '08:00', '09:00'),
            ],
            AGORA,
          ),
        ).toBeNull();
        expect(
          recusaDeLimite(
            ATIVAS,
            pedido,
            [
              bloco('2027-03-10', '22:00', '23:00'),
              bloco('2027-03-11', '08:00', '09:00'),
            ],
            AGORA,
          ),
        ).toMatchObject({
          mensagem:
            'A unidade já atingiu o limite de 2 reservas ativas em "Quadra de tênis".',
        });
      });
    });
  });

  describe('avaliarPedido (todas as regras, na ordem)', () => {
    const contexto = (
      mudancas: Partial<ContextoPedido> = {},
    ): ContextoPedido => ({
      espaco: QUADRA,
      pedido: { data: '2027-03-11', hora_inicio: '08:00' },
      vinculo: null,
      agora: AGORA,
      bloqueios: [],
      ocupadasNoDia: [],
      daUnidade: [],
      ...mudancas,
    });

    it('Morador reserva um horário livre: o bloco das 08:00 às 09:00', () => {
      expect(avaliarPedido(contexto())).toEqual({
        ok: true,
        periodo: bloco('2027-03-11', '08:00', '09:00'),
      });
    });

    it('espaço inativo vem antes de tudo', () => {
      expect(
        avaliarPedido(
          contexto({
            espaco: { ...QUADRA, ativo: false },
            vinculo: VinculoMorador.LOCATARIO,
          }),
        ),
      ).toMatchObject({ ok: false, recusa: { status: 400 } });
    });

    it('vínculo vem antes da antecedência e da hora', () => {
      expect(
        avaliarPedido(
          contexto({
            vinculo: VinculoMorador.LOCATARIO,
            pedido: { data: '2027-09-01', hora_inicio: '08:30' },
          }),
        ),
      ).toMatchObject({
        ok: false,
        recusa: { codigo: CodigoRecusaReserva.VINCULO_NAO_PERMITIDO },
      });
    });

    it.each<[string, Partial<ContextoPedido>, CodigoRecusaReserva]>([
      [
        'antecedência',
        { pedido: { data: '2027-05-01', hora_inicio: '08:00' } },
        CodigoRecusaReserva.FORA_DA_ANTECEDENCIA,
      ],
      [
        'bloqueio',
        {
          bloqueios: [
            {
              uuid_espaco: null,
              data_inicio: '2027-03-11',
              data_fim: '2027-03-11',
              recorrente_anual: false,
              motivo: 'Dedetização',
            },
          ],
          ocupadasNoDia: [bloco('2027-03-11', '08:00', '09:00')],
        },
        CodigoRecusaReserva.DATA_BLOQUEADA,
      ],
      [
        'sobreposição antes do limite',
        {
          ocupadasNoDia: [bloco('2027-03-11', '08:00', '09:00')],
          daUnidade: [bloco('2027-03-11', '08:00', '09:00')],
        },
        CodigoRecusaReserva.HORARIO_OCUPADO,
      ],
      [
        'limite',
        { daUnidade: [bloco('2027-03-11', '10:00', '11:00')] },
        CodigoRecusaReserva.LIMITE_RESERVAS_UNIDADE,
      ],
    ])('%s', (_rotulo, mudancas, codigo) => {
      expect(avaliarPedido(contexto(mudancas))).toMatchObject({
        ok: false,
        recusa: { codigo },
      });
    });
  });
});
