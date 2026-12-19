import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { CreateReservaEmNomeDeMoradorDto } from './create-reserva-em-nome-de-morador.dto';

/**
 * Corpo de `POST /reservas/em-nome-de-morador` (change
 * `reserva-pela-administracao`, tarefa 2.2, design D1): os campos do
 * `POST /reservas` mais o `uuid_morador`, validados pelo mesmo
 * `ValidationPipe` do `main.ts`.
 */
describe('CreateReservaEmNomeDeMoradorDto', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  const corpo = {
    uuid_morador: '6b0d3f0e-2c1a-4f7e-9a51-0d6f1c9b8e21',
    uuid_espaco: '0f1e2d3c-4b5a-4968-8776-655443322110',
    data: '2031-03-11',
    hora_inicio: '08:00',
  };

  const validar = (dados: unknown) =>
    pipe.transform(dados, {
      type: 'body',
      metatype: CreateReservaEmNomeDeMoradorDto,
    }) as Promise<CreateReservaEmNomeDeMoradorDto>;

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

  it('payload completo é aceito', async () => {
    await expect(validar(corpo)).resolves.toMatchObject(corpo);
  });

  it('no dia inteiro, sem hora_inicio, também é aceito', async () => {
    const { hora_inicio: _semHora, ...diaInteiro } = corpo;
    await expect(validar(diaInteiro)).resolves.toMatchObject(diaInteiro);
  });

  it.each<[string, Record<string, unknown>]>([
    ['sem uuid_morador', { uuid_morador: undefined }],
    ['uuid_morador inválido', { uuid_morador: 'abc' }],
    ['uuid_morador numérico', { uuid_morador: 123 }],
  ])('%s: 400 com a mensagem do morador', async (_rotulo, mudanca) => {
    expect(await mensagensDo400({ ...corpo, ...mudanca })).toEqual([
      'Informe o morador (uuid_morador) da reserva.',
    ]);
  });

  it.each<[string, Record<string, unknown>, string]>([
    [
      'sem espaço',
      { uuid_espaco: undefined },
      'Informe o espaço (uuid_espaco) da reserva.',
    ],
    [
      'data inexistente',
      { data: '2031-02-30' },
      'A data deve ser uma data válida (AAAA-MM-DD).',
    ],
    [
      'hora fora do formato',
      { hora_inicio: '8h' },
      'A hora de início deve estar no formato HH:MM.',
    ],
  ])(
    '%s: 400 com a mesma mensagem do POST /reservas',
    async (_rotulo, mudanca, mensagem) => {
      expect(await mensagensDo400({ ...corpo, ...mudanca })).toEqual([
        mensagem,
      ]);
    },
  );

  it('campo desconhecido (uuid_unidade): 400, a unidade é a do morador', async () => {
    expect(
      await mensagensDo400({
        ...corpo,
        uuid_unidade: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
      }),
    ).toEqual(['property uuid_unidade should not exist']);
  });

  /**
   * Card #308 (change `ciencia-da-taxa-na-reserva`, design D5, spec
   * `reservas-de-espacos`, "Reservas sem ciência"): a ciência da taxa é só do
   * `POST /reservas`. A reserva pela administração continua sem o campo.
   */
  it.each([true, false])(
    'ciente_taxa %s: 400, a reserva da administração não leva ciência',
    async (valor) => {
      expect(await mensagensDo400({ ...corpo, ciente_taxa: valor })).toEqual([
        'property ciente_taxa should not exist',
      ]);
    },
  );
});
