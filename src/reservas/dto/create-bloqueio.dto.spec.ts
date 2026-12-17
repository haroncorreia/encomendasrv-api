import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { CreateBloqueioDto } from './create-bloqueio.dto';

/**
 * Corpo de `POST /reservas/bloqueios` (change
 * `bloqueios-recorrentes-por-horario`, card #279, tarefa 2.1, design D6),
 * validado pelo mesmo `ValidationPipe` do `main.ts`. Os campos novos
 * (`dias_semana`, `hora_inicio` e `hora_fim`) são opcionais, e o payload que
 * o app 1.5.0 envia continua válido. O que depende do espaço (faixa só em
 * espaço de horário) e a recorrência anual com a semanal ficam no serviço.
 */
describe('CreateBloqueioDto', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  const validar = (dados: unknown) =>
    pipe.transform(dados, {
      type: 'body',
      metatype: CreateBloqueioDto,
    }) as Promise<CreateBloqueioDto>;

  async function mensagensDo400(dados: unknown): Promise<string[]> {
    const erro = await validar(dados).then(
      () => undefined,
      (e: unknown) => e,
    );
    if (!(erro instanceof BadRequestException)) {
      throw new Error(`Era esperado 400, veio: ${String(erro)}`);
    }
    return (erro.getResponse() as { message: string[] }).message;
  }

  /** Payload do app 1.5.0: datas, motivo, espaço e `recorrente_anual`. */
  const PAYLOAD_ANTIGO = {
    data_inicio: '2031-12-25',
    data_fim: '2031-12-25',
    motivo: 'Natal',
    uuid_espaco: '0f1e2d3c-4b5a-4968-8776-655443322110',
    recorrente_anual: true,
  };

  /** Exemplo 2 do cliente: a quadra seg/qua/sex das 08:00 às 10:00. */
  const AULAS = {
    data_inicio: '2031-03-10',
    motivo: 'Aulas das crianças',
    uuid_espaco: '0f1e2d3c-4b5a-4968-8776-655443322110',
    dias_semana: [1, 3, 5],
    hora_inicio: '08:00',
    hora_fim: '10:00',
  };

  const MENSAGEM_DIAS =
    'Os dias da semana devem ser uma lista não vazia, sem repetição, de inteiros de 0 (domingo) a 6 (sábado).';
  const MENSAGEM_FORMATO_INICIO =
    'A hora de início do bloqueio deve estar no formato HH:MM.';
  const MENSAGEM_FORMATO_FIM =
    'A hora de fim do bloqueio deve estar no formato HH:MM (até 24:00).';
  const MENSAGEM_SO_UMA_HORA =
    'Informe a hora de início e a de fim do bloqueio, ou nenhuma das duas.';
  const MENSAGEM_FIM_ANTES_DO_INICIO =
    'A hora de fim do bloqueio deve ser posterior à hora de início.';

  describe('payload antigo', () => {
    it('Payload antigo: datas, motivo, espaço e recorrente_anual são aceitos, sem os campos novos', async () => {
      const dto = await validar(PAYLOAD_ANTIGO);

      expect(dto).toMatchObject(PAYLOAD_ANTIGO);
      expect({
        dias_semana: dto.dias_semana,
        hora_inicio: dto.hora_inicio,
        hora_fim: dto.hora_fim,
      }).toEqual({
        dias_semana: undefined,
        hora_inicio: undefined,
        hora_fim: undefined,
      });
    });

    it('o mínimo (data de início e motivo) continua aceito, com recorrente_anual falso', async () => {
      const dto = await validar({
        data_inicio: '2031-05-01',
        motivo: 'Feriado',
      });
      expect(dto.recorrente_anual).toBe(false);
    });

    it('campo desconhecido continua 400 (forbidNonWhitelisted)', async () => {
      expect(await mensagensDo400({ ...PAYLOAD_ANTIGO, dias: [2] })).toEqual([
        'property dias should not exist',
      ]);
    });
  });

  describe('dias_semana', () => {
    it.each<[string, number[]]>([
      ['ter e qui (Exemplo 1)', [2, 4]],
      ['seg, qua e sex (Exemplo 2)', [1, 3, 5]],
      ['domingo e sábado', [0, 6]],
      ['fora de ordem', [5, 1, 3]],
      ['todos os dias', [0, 1, 2, 3, 4, 5, 6]],
    ])('%s: aceito', async (_rotulo, dias) => {
      await expect(
        validar({
          ...PAYLOAD_ANTIGO,
          recorrente_anual: false,
          dias_semana: dias,
        }),
      ).resolves.toMatchObject({ dias_semana: dias });
    });

    it('nulo vale como ausente (bloqueio que não é semanal)', async () => {
      await expect(
        validar({ ...PAYLOAD_ANTIGO, dias_semana: null }),
      ).resolves.toMatchObject({ dias_semana: null });
    });

    it.each<[string, unknown]>([
      ['vazio', []],
      ['repetido', [2, 2]],
      ['acima de 6', [7]],
      ['negativo', [-1]],
      ['fracionário', [1.5]],
      ['texto', ['2']],
      ['não é lista', 2],
      ['texto no lugar da lista', 'seg'],
    ])('%s: 400 com uma mensagem só', async (_rotulo, dias) => {
      expect(
        await mensagensDo400({ ...PAYLOAD_ANTIGO, dias_semana: dias }),
      ).toEqual([MENSAGEM_DIAS]);
    });
  });

  describe('hora_inicio e hora_fim (faixa de horário)', () => {
    it('Exemplo 2 (seg/qua/sex, 08:00–10:00): aceito', async () => {
      await expect(validar(AULAS)).resolves.toMatchObject(AULAS);
    });

    it.each<[string, string, string]>([
      ['do início do dia', '00:00', '06:00'],
      ['até a meia-noite', '22:00', '24:00'],
      ['de um minuto', '08:00', '08:01'],
    ])('faixa %s: aceita', async (_rotulo, inicio, fim) => {
      await expect(
        validar({ ...AULAS, hora_inicio: inicio, hora_fim: fim }),
      ).resolves.toMatchObject({ hora_inicio: inicio, hora_fim: fim });
    });

    it('as duas nulas valem como ausentes (dia inteiro)', async () => {
      await expect(
        validar({ ...AULAS, hora_inicio: null, hora_fim: null }),
      ).resolves.toMatchObject({ hora_inicio: null, hora_fim: null });
    });

    it.each<[string, Record<string, unknown>, string]>([
      [
        'início fora do formato',
        { hora_inicio: '8h' },
        MENSAGEM_FORMATO_INICIO,
      ],
      [
        'início com segundos',
        { hora_inicio: '08:00:00' },
        MENSAGEM_FORMATO_INICIO,
      ],
      ['início 24:00', { hora_inicio: '24:00' }, MENSAGEM_FORMATO_INICIO],
      ['início numérico', { hora_inicio: 8 }, MENSAGEM_FORMATO_INICIO],
      ['fim fora do formato', { hora_fim: '10h' }, MENSAGEM_FORMATO_FIM],
      ['fim depois da meia-noite', { hora_fim: '24:30' }, MENSAGEM_FORMATO_FIM],
      ['só o início', { hora_fim: undefined }, MENSAGEM_SO_UMA_HORA],
      ['só o fim', { hora_inicio: undefined }, MENSAGEM_SO_UMA_HORA],
      ['fim nulo', { hora_fim: null }, MENSAGEM_SO_UMA_HORA],
      [
        'fim antes do início',
        { hora_inicio: '10:00', hora_fim: '08:00' },
        MENSAGEM_FIM_ANTES_DO_INICIO,
      ],
      [
        'fim igual ao início',
        { hora_inicio: '08:00', hora_fim: '08:00' },
        MENSAGEM_FIM_ANTES_DO_INICIO,
      ],
      [
        'início fora do formato com o fim válido: só o erro do início',
        { hora_inicio: '25:00', hora_fim: '10:00' },
        MENSAGEM_FORMATO_INICIO,
      ],
    ])('%s: 400 com uma mensagem só', async (_rotulo, mudanca, mensagem) => {
      expect(await mensagensDo400({ ...AULAS, ...mudanca })).toEqual([
        mensagem,
      ]);
    });

    it('as duas fora do formato: uma mensagem por campo', async () => {
      expect(
        (
          await mensagensDo400({ ...AULAS, hora_inicio: 'x', hora_fim: 'y' })
        ).sort(),
      ).toEqual([MENSAGEM_FORMATO_FIM, MENSAGEM_FORMATO_INICIO].sort());
    });

    it('faixa sem dias da semana (um dia só, ou a vigência inteira): aceita no DTO', async () => {
      const { dias_semana: _semDias, ...semDias } = AULAS;
      await expect(validar(semDias)).resolves.toMatchObject(semDias);
    });
  });
});
