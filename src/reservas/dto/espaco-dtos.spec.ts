import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { CreateEspacoDto } from './create-espaco.dto';
import { UpdateEspacoDto } from './update-espaco.dto';

/**
 * DTOs de espaços (change `reservas-de-espacos`, tarefa 2.2, spec
 * `espacos-reservaveis`), validados pelo mesmo `ValidationPipe` do `main.ts`.
 * Aqui ficam tipo e faixa de cada campo; o que depende do modo (campos
 * obrigatórios, abertura antes do fechamento, ao menos um bloco, mínimo ≤
 * máximo) é validado sobre o estado final do espaço, em
 * `regras/configuracao-espaco.ts`.
 */
describe('DTOs de espaços', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  const validar = <T>(metatype: new () => T, corpo: unknown): Promise<T> =>
    pipe.transform(corpo, { type: 'body', metatype }) as Promise<T>;

  async function mensagensDo400(
    metatype: new () => unknown,
    corpo: unknown,
  ): Promise<string[]> {
    const erro = await validar(metatype, corpo).then(
      () => undefined,
      (e: unknown) => e,
    );
    if (!(erro instanceof BadRequestException)) {
      throw new Error(`Era esperado 400, veio: ${String(erro)}`);
    }
    return (erro.getResponse() as { message: string[] }).message;
  }

  const quadra = {
    nome: 'Quadra de tênis',
    modo: 'horario',
    hora_abertura: '06:00',
    hora_fechamento: '22:00',
    duracao_bloco_minutos: 60,
    antecedencia_min_dias: 1,
    antecedencia_max_dias: 30,
    limite_tipo: 'horas_por_dia',
    limite_valor: 1,
    quem_pode_reservar: 'proprietario',
  };

  /** Termos de uso do espaço (card #307): tipo e tamanho, antes da limpeza. */
  const MENSAGEM_TERMOS_USO =
    'Os termos de uso devem ser um texto de até 20.000 caracteres.';

  describe('CreateEspacoDto', () => {
    it('Admin cria um espaço: corpo completo do modo horário é aceito', async () => {
      await expect(validar(CreateEspacoDto, quadra)).resolves.toMatchObject(
        quadra,
      );
    });

    it('Aprovação desligada por padrão: sem requer_aprovacao, vale false; sem ativo, vale true', async () => {
      const dto = await validar(CreateEspacoDto, quadra);
      expect({
        requer_aprovacao: dto.requer_aprovacao,
        ativo: dto.ativo,
      }).toEqual({ requer_aprovacao: false, ativo: true });
    });

    it('Quem reservou oculto por padrão: sem exibir_quem_reservou (payload da 1.5.0), vale false', async () => {
      const dto = await validar(CreateEspacoDto, quadra);
      expect(dto.exibir_quem_reservou).toBe(false);
    });

    it.each([true, false])(
      'exibir_quem_reservou %s é aceito',
      async (valor) => {
        await expect(
          validar(CreateEspacoDto, { ...quadra, exibir_quem_reservou: valor }),
        ).resolves.toMatchObject({ exibir_quem_reservou: valor });
      },
    );

    it('sem termos_uso (payload da 1.5.0), o campo fica ausente', async () => {
      const dto = await validar(CreateEspacoDto, quadra);
      expect(dto.termos_uso).toBeUndefined();
    });

    it.each<[string, string | null]>([
      ['HTML formatado', '<p>Regras <b>gerais</b></p><ol><li>Limpar</li></ol>'],
      ['20.000 caracteres', 'x'.repeat(20000)],
      ['nulo', null],
      ['texto vazio', ''],
    ])(
      'termos_uso com %s é aceito como veio (a limpeza é do service)',
      async (_rotulo, termos) => {
        const dto = await validar(CreateEspacoDto, {
          ...quadra,
          termos_uso: termos,
        });
        expect(dto.termos_uso).toBe(termos);
      },
    );

    it('nome com espaços nas pontas é gravado aparado', async () => {
      await expect(
        validar(CreateEspacoDto, { ...quadra, nome: '  Salão de festas  ' }),
      ).resolves.toMatchObject({ nome: 'Salão de festas' });
    });

    it('aceita os informativos e a taxa com duas casas', async () => {
      await expect(
        validar(CreateEspacoDto, {
          ...quadra,
          capacidade_pessoas: 80,
          taxa_valor: 150.5,
          prazo_cancelamento_sem_taxa_dias: 21,
          observacoes: 'Levar a chave na portaria.',
          uuid_condominio: '6b0d3f0e-2c1a-4f7e-9a51-0d6f1c9b8e21',
        }),
      ).resolves.toMatchObject({ taxa_valor: 150.5, capacidade_pessoas: 80 });
    });

    it('fechamento à meia-noite (24:00) é aceito', async () => {
      await expect(
        validar(CreateEspacoDto, { ...quadra, hora_fechamento: '24:00' }),
      ).resolves.toMatchObject({ hora_fechamento: '24:00' });
    });

    it.each<[string, Record<string, unknown>, string]>([
      ['sem nome', { nome: undefined }, 'O nome do espaço é obrigatório.'],
      [
        'nome só com espaços',
        { nome: '   ' },
        'O nome do espaço é obrigatório.',
      ],
      [
        'nome com mais de 100 caracteres',
        { nome: 'x'.repeat(101) },
        'O nome do espaço deve ter até 100 caracteres.',
      ],
      [
        'sem modo',
        { modo: undefined },
        'O modo deve ser livre, horario ou dia_inteiro.',
      ],
      [
        'modo desconhecido',
        { modo: 'semanal' },
        'O modo deve ser livre, horario ou dia_inteiro.',
      ],
      [
        'abertura fora de HH:MM',
        { hora_abertura: '6:00' },
        'A hora de abertura deve estar no formato HH:MM.',
      ],
      [
        'abertura 24:00',
        { hora_abertura: '24:00' },
        'A hora de abertura deve estar no formato HH:MM.',
      ],
      [
        'fechamento 23:60',
        { hora_fechamento: '23:60' },
        'A hora de fechamento deve estar no formato HH:MM (até 24:00).',
      ],
      [
        'bloco de 4 minutos',
        { duracao_bloco_minutos: 4 },
        'A duração do bloco deve ser um número inteiro de 5 a 1440 minutos.',
      ],
      [
        'bloco quebrado',
        { duracao_bloco_minutos: 30.5 },
        'A duração do bloco deve ser um número inteiro de 5 a 1440 minutos.',
      ],
      [
        'antecedência negativa',
        { antecedencia_min_dias: -1 },
        'A antecedência mínima deve ser um número inteiro de 0 a 3650 dias.',
      ],
      [
        'antecedência acima de 10 anos',
        { antecedencia_max_dias: 3651 },
        'A antecedência máxima deve ser um número inteiro de 0 a 3650 dias.',
      ],
      [
        'limite zero',
        { limite_valor: 0 },
        'O valor do limite deve ser um número inteiro de 1 a 999.',
      ],
      [
        'limite desconhecido',
        { limite_tipo: 'por_semana' },
        'O tipo de limite deve ser horas_por_dia ou reservas_ativas.',
      ],
      [
        'vínculo desconhecido',
        { quem_pode_reservar: 'todos' },
        'Quem pode reservar deve ser proprietario ou proprietario_e_locatario.',
      ],
      [
        'aprovação não booleana',
        { requer_aprovacao: 'sim' },
        'O campo requer_aprovacao deve ser verdadeiro ou falso.',
      ],
      [
        'aprovação nula',
        { requer_aprovacao: null },
        'O campo requer_aprovacao deve ser verdadeiro ou falso.',
      ],
      [
        'ativo nulo',
        { ativo: null },
        'O campo ativo deve ser verdadeiro ou falso.',
      ],
      [
        'mostrar quem reservou não booleano',
        { exibir_quem_reservou: 'sim' },
        'O campo exibir_quem_reservou deve ser verdadeiro ou falso.',
      ],
      [
        'mostrar quem reservou nulo',
        { exibir_quem_reservou: null },
        'O campo exibir_quem_reservou deve ser verdadeiro ou falso.',
      ],
      [
        'capacidade zero',
        { capacidade_pessoas: 0 },
        'A capacidade deve ser um número inteiro de 1 a 99999 pessoas.',
      ],
      [
        'taxa com três casas',
        { taxa_valor: 10.555 },
        'A taxa deve ser um valor de 0 a 99999999.99, com até duas casas decimais.',
      ],
      [
        'taxa negativa',
        { taxa_valor: -1 },
        'A taxa deve ser um valor de 0 a 99999999.99, com até duas casas decimais.',
      ],
      [
        'taxa em texto',
        { taxa_valor: '10' },
        'A taxa deve ser um valor de 0 a 99999999.99, com até duas casas decimais.',
      ],
      [
        'prazo negativo',
        { prazo_cancelamento_sem_taxa_dias: -1 },
        'O prazo de cancelamento sem taxa deve ser um número inteiro de 0 a 3650 dias.',
      ],
      [
        'observações longas',
        { observacoes: 'x'.repeat(501) },
        'As observações devem ter até 500 caracteres.',
      ],
      [
        'termos de uso com mais de 20.000 caracteres',
        { termos_uso: 'x'.repeat(20001) },
        MENSAGEM_TERMOS_USO,
      ],
      ['termos de uso numéricos', { termos_uso: 123 }, MENSAGEM_TERMOS_USO],
      [
        'condomínio que não é UUID',
        { uuid_condominio: 'rv' },
        'O condomínio deve ser um UUID válido.',
      ],
    ])('%s: 400', async (_rotulo, mudanca, mensagem) => {
      expect(
        await mensagensDo400(CreateEspacoDto, { ...quadra, ...mudanca }),
      ).toEqual([mensagem]);
    });

    it('campo fora do contrato: 400', async () => {
      expect(
        await mensagensDo400(CreateEspacoDto, { ...quadra, uuid: 'x' }),
      ).toEqual(['property uuid should not exist']);
    });
  });

  describe('UpdateEspacoDto', () => {
    it('corpo vazio é válido e não ganha padrões (o PATCH só muda o que vem)', async () => {
      const dto = await validar(UpdateEspacoDto, {});
      expect({
        requer_aprovacao: dto.requer_aprovacao,
        exibir_quem_reservou: dto.exibir_quem_reservou,
        ativo: dto.ativo,
        nome: dto.nome,
        termos_uso: dto.termos_uso,
      }).toEqual({
        requer_aprovacao: undefined,
        exibir_quem_reservou: undefined,
        ativo: undefined,
        nome: undefined,
        termos_uso: undefined,
      });
    });

    it('Desativar um espaço: { ativo: false } é aceito', async () => {
      await expect(
        validar(UpdateEspacoDto, { ativo: false }),
      ).resolves.toMatchObject({ ativo: false });
    });

    it.each([true, false])(
      'Admin liga ou desliga a opção: { exibir_quem_reservou: %s } é aceito',
      async (valor) => {
        await expect(
          validar(UpdateEspacoDto, { exibir_quem_reservou: valor }),
        ).resolves.toMatchObject({ exibir_quem_reservou: valor });
      },
    );

    it('informativo nulo é aceito, para limpar o campo', async () => {
      await expect(
        validar(UpdateEspacoDto, { taxa_valor: null, observacoes: null }),
      ).resolves.toMatchObject({ taxa_valor: null, observacoes: null });
    });

    it('termos_uso nulo é aceito, para apagar os termos; com HTML, é aceito como veio', async () => {
      await expect(
        validar(UpdateEspacoDto, { termos_uso: null }),
      ).resolves.toMatchObject({ termos_uso: null });
      await expect(
        validar(UpdateEspacoDto, { termos_uso: '<p>Regras</p>' }),
      ).resolves.toMatchObject({ termos_uso: '<p>Regras</p>' });
    });

    it.each<[string, Record<string, unknown>, string]>([
      ['nome nulo', { nome: null }, 'O nome do espaço é obrigatório.'],
      [
        'modo nulo',
        { modo: null },
        'O modo deve ser livre, horario ou dia_inteiro.',
      ],
      [
        'ativo nulo',
        { ativo: null },
        'O campo ativo deve ser verdadeiro ou falso.',
      ],
      [
        'mostrar quem reservou não booleano',
        { exibir_quem_reservou: 'sim' },
        'O campo exibir_quem_reservou deve ser verdadeiro ou falso.',
      ],
      [
        'mostrar quem reservou nulo',
        { exibir_quem_reservou: null },
        'O campo exibir_quem_reservou deve ser verdadeiro ou falso.',
      ],
      [
        'limite zero',
        { limite_valor: 0 },
        'O valor do limite deve ser um número inteiro de 1 a 999.',
      ],
      [
        'termos de uso com mais de 20.000 caracteres',
        { termos_uso: 'x'.repeat(20001) },
        MENSAGEM_TERMOS_USO,
      ],
      [
        'termos de uso que não são texto',
        { termos_uso: ['<p>Regras</p>'] },
        MENSAGEM_TERMOS_USO,
      ],
    ])('%s: 400', async (_rotulo, corpo, mensagem) => {
      expect(await mensagensDo400(UpdateEspacoDto, corpo)).toEqual([mensagem]);
    });

    it('o espaço não muda de condomínio: uuid_condominio fora do contrato do PATCH', async () => {
      expect(
        await mensagensDo400(UpdateEspacoDto, {
          uuid_condominio: '6b0d3f0e-2c1a-4f7e-9a51-0d6f1c9b8e21',
        }),
      ).toEqual(['property uuid_condominio should not exist']);
    });
  });
});
