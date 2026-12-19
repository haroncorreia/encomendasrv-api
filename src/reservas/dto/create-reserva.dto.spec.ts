import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { CreateReservaDto } from './create-reserva.dto';

/**
 * Corpo de `POST /reservas` com a ciência da taxa (change
 * `ciencia-da-taxa-na-reserva`, card #308, tarefa 2.2, design D5): o campo
 * opcional `ciente_taxa`, booleano, validado pelo mesmo `ValidationPipe` do
 * `main.ts`. O corpo do app 1.5.0, sem o campo, continua aceito.
 */
describe('CreateReservaDto', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  const MENSAGEM_CIENTE_TAXA =
    'O campo ciente_taxa deve ser verdadeiro ou falso.';

  /** O corpo que o app 1.5.0 envia. */
  const corpo = {
    uuid_espaco: '0f1e2d3c-4b5a-4968-8776-655443322110',
    data: '2031-03-11',
    hora_inicio: '08:00',
  };

  const validar = (dados: unknown) =>
    pipe.transform(dados, {
      type: 'body',
      metatype: CreateReservaDto,
    }) as Promise<CreateReservaDto>;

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

  it('o corpo do app 1.5.0, sem ciente_taxa, continua aceito, sem o campo', async () => {
    const dto = await validar(corpo);

    expect(dto).toMatchObject(corpo);
    expect(dto.ciente_taxa).toBeUndefined();
  });

  it.each([true, false])('ciente_taxa %s é aceito', async (valor) => {
    await expect(
      validar({ ...corpo, ciente_taxa: valor }),
    ).resolves.toMatchObject({ ...corpo, ciente_taxa: valor });
  });

  it('ciente_taxa nulo é aceito e vale como não enviado (opcional)', async () => {
    await expect(
      validar({ ...corpo, ciente_taxa: null }),
    ).resolves.toMatchObject({ ...corpo, ciente_taxa: null });
  });

  it.each<[string, unknown]>([
    ['o texto "true"', 'true'],
    ['o texto vazio', ''],
    ['o número 1', 1],
    ['o número 0', 0],
    ['um objeto', {}],
  ])(
    'ciente_taxa com %s: 400 com a mensagem do campo',
    async (_rotulo, valor) => {
      expect(await mensagensDo400({ ...corpo, ciente_taxa: valor })).toEqual([
        MENSAGEM_CIENTE_TAXA,
      ]);
    },
  );
});
