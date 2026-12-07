import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { Perfil } from '../enums/perfil.enum';
import {
  CreateFuncionarioDto,
  MENSAGEM_MORADOR_SEM_UNIDADE,
  MENSAGEM_SENHA_DO_MORADOR,
} from './create-funcionario.dto';

/**
 * Corpo de `POST /usuarios` de dois modos (change
 * `admins-e-moradores-por-condominio`, card #259, decisão 2 do design):
 * funcionário com a senha digitada, como os apps 1.1.0 a 1.4.4 mandam, e
 * morador sem senha (a API gera a provisória) e com unidade. Validado pelo
 * mesmo `ValidationPipe` do `main.ts`.
 */
describe('CreateFuncionarioDto', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  const validar = (corpo: unknown): Promise<CreateFuncionarioDto> =>
    pipe.transform(corpo, {
      type: 'body',
      metatype: CreateFuncionarioDto,
    }) as Promise<CreateFuncionarioDto>;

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

  const pessoa = {
    nome: 'Maria da Silva',
    cpf_cnpj: '12345678901',
    email: 'maria.silva@teste.com',
    celular: '68999990000',
  };

  const UUID_CONDOMINIO = '6f1f7d1e-8c1a-4b7e-9a51-3f5b2a0c9d11';

  describe('funcionário (payload dos clientes atuais, sem mudança)', () => {
    it.each([Perfil.SUPER, Perfil.ADMIN, Perfil.PORTARIA])(
      'aceita %s com a senha digitada, como os apps 1.1.0 a 1.4.4 mandam',
      async (perfil) => {
        const corpo = { ...pessoa, senha: 'Senha@123', perfil };

        await expect(validar(corpo)).resolves.toEqual(corpo);
      },
    );

    it('aceita os opcionais de antes: rg, unidade e uuid_condominio', async () => {
      const corpo = {
        ...pessoa,
        rg: '1234567',
        senha: 'Senha@123',
        perfil: Perfil.PORTARIA,
        unidade: '0101',
        uuid_condominio: UUID_CONDOMINIO,
      };

      await expect(validar(corpo)).resolves.toEqual(corpo);
    });

    it('sem senha: 400 com a mensagem de sempre', async () => {
      expect(
        await mensagensDo400({ ...pessoa, perfil: Perfil.PORTARIA }),
      ).toContain('A senha é obrigatória.');
    });

    it('senha fraca: 400 com a mensagem da política de sempre', async () => {
      expect(
        await mensagensDo400({
          ...pessoa,
          senha: 'fraca',
          perfil: Perfil.ADMIN,
        }),
      ).toContain(
        'A senha deve ter no mínimo 8 caracteres, com letra maiúscula, minúscula, número e símbolo.',
      );
    });

    it('não exige unidade do funcionário', async () => {
      await expect(
        validar({ ...pessoa, senha: 'Senha@123', perfil: Perfil.ADMIN }),
      ).resolves.toBeInstanceOf(CreateFuncionarioDto);
    });
  });

  describe('morador (card #259)', () => {
    it('aceita morador sem senha e com unidade', async () => {
      const corpo = { ...pessoa, perfil: Perfil.MORADOR, unidade: '0101' };

      await expect(validar(corpo)).resolves.toEqual(corpo);
    });

    it('aceita o uuid_condominio do super', async () => {
      const corpo = {
        ...pessoa,
        perfil: Perfil.MORADOR,
        unidade: '0101',
        uuid_condominio: UUID_CONDOMINIO,
      };

      await expect(validar(corpo)).resolves.toEqual(corpo);
    });

    it.each(['Senha@123', 'fraca', ''])(
      'recusa a senha informada (%j): a API gera a provisória',
      async (senha) => {
        const mensagens = await mensagensDo400({
          ...pessoa,
          perfil: Perfil.MORADOR,
          unidade: '0101',
          senha,
        });

        expect(mensagens).toEqual([MENSAGEM_SENHA_DO_MORADOR]);
      },
    );

    it.each([undefined, '', '   '])('exige a unidade (%j)', async (unidade) => {
      expect(
        await mensagensDo400({ ...pessoa, perfil: Perfil.MORADOR, unidade }),
      ).toContain(MENSAGEM_MORADOR_SEM_UNIDADE);
    });

    it('as mensagens são as do contrato', () => {
      expect(MENSAGEM_SENHA_DO_MORADOR).toBe(
        'Não informe a senha do morador: a API gera uma senha provisória.',
      );
      expect(MENSAGEM_MORADOR_SEM_UNIDADE).toBe(
        'A unidade é obrigatória para o morador.',
      );
    });
  });

  it('perfil fora da lista: 400 com os quatro perfis na mensagem', async () => {
    expect(
      await mensagensDo400({
        ...pessoa,
        senha: 'Senha@123',
        perfil: 'sindico',
      }),
    ).toContain('O perfil deve ser super, admin, portaria ou morador.');
  });

  it('campo desconhecido continua recusado', async () => {
    expect(
      await mensagensDo400({
        ...pessoa,
        senha: 'Senha@123',
        perfil: Perfil.PORTARIA,
        senha_provisoria: 'Abc@12345',
      }),
    ).toContain('property senha_provisoria should not exist');
  });
});
