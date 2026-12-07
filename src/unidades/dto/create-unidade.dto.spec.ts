import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { CreateUnidadeDto } from './create-unidade.dto';

/**
 * Corpo de `POST /unidades` (spec `cadastro-unidades`, change
 * `admins-e-moradores-por-condominio`, card #259), validado pelo mesmo
 * `ValidationPipe` do `main.ts` (`whitelist`, `forbidNonWhitelisted`,
 * `transform`).
 */
describe('CreateUnidadeDto', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  const validar = (corpo: unknown): Promise<CreateUnidadeDto> =>
    pipe.transform(corpo, {
      type: 'body',
      metatype: CreateUnidadeDto,
    }) as Promise<CreateUnidadeDto>;

  /** Mensagens do 400 (falha o teste se a validação passar). */
  async function mensagensDo400(corpo: unknown): Promise<string[]> {
    const erro = await validar(corpo).then(
      () => undefined,
      (e: unknown) => e,
    );
    if (!(erro instanceof BadRequestException)) {
      throw new Error(`Era esperado 400, veio: ${String(erro)}`);
    }
    return (erro.getResponse() as { message: string[] }).message;
  }

  const UUID_CONDOMINIO = '6f1f7d1e-8c1a-4b7e-9a51-3f5b2a0c9d11';

  it.each([
    [
      { quadra: '3', lote: '7' },
      { quadra: '3', lote: '7' },
    ],
    [
      { quadra: '03', lote: '12' },
      { quadra: '03', lote: '12' },
    ],
    [
      { quadra: ' 3 ', lote: '07 ' },
      { quadra: '3', lote: '07' },
    ],
    [
      { quadra: 3, lote: 12 },
      { quadra: '3', lote: '12' },
    ],
  ])('aceita quadra e lote com 1 ou 2 dígitos: %j', async (corpo, esperado) => {
    await expect(validar(corpo)).resolves.toEqual(esperado);
  });

  it('aceita o uuid_condominio opcional', async () => {
    await expect(
      validar({ quadra: '1', lote: '2', uuid_condominio: UUID_CONDOMINIO }),
    ).resolves.toEqual({
      quadra: '1',
      lote: '2',
      uuid_condominio: UUID_CONDOMINIO,
    });
  });

  it.each(['123', 'a', '1a', '', '-1', '1.5', 3.5, -1, 100])(
    'recusa quadra inválida (%j) com a mensagem da quadra',
    async (quadra) => {
      expect(await mensagensDo400({ quadra, lote: '1' })).toContain(
        'A quadra deve ter 1 ou 2 dígitos.',
      );
    },
  );

  it.each(['123', 'b', '', 7.5])(
    'recusa lote inválido (%j) com a mensagem do lote',
    async (lote) => {
      expect(await mensagensDo400({ quadra: '1', lote })).toContain(
        'O lote deve ter 1 ou 2 dígitos.',
      );
    },
  );

  it('quadra e lote são obrigatórios', async () => {
    const mensagens = await mensagensDo400({});

    expect(mensagens).toEqual(
      expect.arrayContaining([
        'A quadra é obrigatória.',
        'O lote é obrigatório.',
      ]),
    );
  });

  it('recusa uuid_condominio que não é UUID', async () => {
    expect(
      await mensagensDo400({ quadra: '1', lote: '2', uuid_condominio: 'x' }),
    ).toContain('O condomínio deve ser um UUID válido.');
  });

  it('recusa um código livre de unidade (decisão 1: o código vem da quadra e do lote)', async () => {
    expect(
      await mensagensDo400({ quadra: '1', lote: '2', unidade: '0102' }),
    ).toContain('property unidade should not exist');
  });
});
