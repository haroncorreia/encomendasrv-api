import {
  IsEmail,
  IsIn,
  IsNotEmpty,
  MaxLength,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  ValidateBy,
  ValidateIf,
  ValidationArguments,
} from 'class-validator';
import { Perfil } from '../enums/perfil.enum';

/** 400 de morador com senha: a API gera a provisória (card #259). */
export const MENSAGEM_SENHA_DO_MORADOR =
  'Não informe a senha do morador: a API gera uma senha provisória.';

/** 400 de morador sem unidade (card #259). */
export const MENSAGEM_MORADOR_SEM_UNIDADE =
  'A unidade é obrigatória para o morador.';

/** Corpo em validação, para as regras que dependem de outro campo. */
type CorpoDoCadastro = Partial<Pick<CreateFuncionarioDto, 'senha' | 'unidade'>>;

const corpoDe = (args?: ValidationArguments): CorpoDoCadastro =>
  args?.object ?? {};

/**
 * Regra do morador ligada ao `perfil`, que é sempre validado: com
 * `perfil: morador`, `regra` decide se o corpo vale. Para os outros perfis
 * não se aplica.
 */
function RegraDoMorador(
  nome: string,
  regra: (corpo: CorpoDoCadastro) => boolean,
  mensagem: string,
): PropertyDecorator {
  return ValidateBy({
    name: nome,
    validator: {
      validate: (perfil: unknown, args?: ValidationArguments) =>
        perfil !== Perfil.MORADOR || regra(corpoDe(args)),
      defaultMessage: () => mensagem,
    },
  });
}

/**
 * Cadastro administrativo (`POST /usuarios`), de dois modos (change
 * `admins-e-moradores-por-condominio`, card #259, decisão 2 do design):
 * - funcionário (`super`, `admin`, `portaria`): com a senha digitada, como os
 *   apps 1.1.0 a 1.4.4 mandam, e com as mesmas mensagens;
 * - `morador`: sem senha (a API gera a provisória) e com a unidade.
 */
export class CreateFuncionarioDto {
  @IsNotEmpty({ message: 'O nome é obrigatório.' })
  @IsString({ message: 'O nome deve ser válido.' })
  @Matches(/^\S+(\s+\S+)+$/, {
    message: 'Informe o nome e o sobrenome.',
  })
  @MaxLength(120, { message: 'O nome deve conter no máximo 120 caracteres.' })
  nome: string;

  @IsNotEmpty({ message: 'O CPF/CNPJ é obrigatório.' })
  @Matches(/^\d{11}$|^\d{14}$/, {
    message: 'O CPF/CNPJ deve conter 11 ou 14 dígitos numéricos.',
  })
  cpf_cnpj: string;

  @IsOptional()
  @IsString({ message: 'O RG deve ser válido.' })
  @MaxLength(15, { message: 'O RG deve conter no máximo 15 caracteres.' })
  rg?: string | null;

  @IsNotEmpty({ message: 'O e-mail é obrigatório.' })
  @IsEmail({}, { message: 'Informe um e-mail válido.' })
  email: string;

  @IsNotEmpty({ message: 'O celular é obrigatório.' })
  @Matches(/^\d{11}$/, {
    message: 'O celular deve conter exatamente 11 dígitos numéricos.',
  })
  celular: string;

  /**
   * Obrigatória para funcionário, como sempre. Para morador não é validada
   * aqui: a regra do `perfil` a recusa se vier.
   */
  @ValidateIf((corpo: CreateFuncionarioDto) => corpo.perfil !== Perfil.MORADOR)
  @IsNotEmpty({ message: 'A senha é obrigatória.' })
  @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[\W_]).{8,}$/, {
    message:
      'A senha deve ter no mínimo 8 caracteres, com letra maiúscula, minúscula, número e símbolo.',
  })
  senha?: string;

  @IsOptional()
  @IsString({ message: 'A unidade deve ser válida.' })
  unidade?: string;

  /**
   * Condomínio do funcionário (card #167). Opcional: os clientes legados não
   * o enviam, e o service resolve o condomínio pelo ator (spec
   * `isolamento-multitenant-usuarios`).
   */
  @IsOptional()
  @IsUUID('all', { message: 'O condomínio deve ser um UUID válido.' })
  uuid_condominio?: string;

  @IsNotEmpty({ message: 'O perfil é obrigatório.' })
  @IsIn([Perfil.SUPER, Perfil.ADMIN, Perfil.PORTARIA, Perfil.MORADOR], {
    message: 'O perfil deve ser super, admin, portaria ou morador.',
  })
  @RegraDoMorador(
    'moradorSemSenha',
    (corpo) => corpo.senha === undefined || corpo.senha === null,
    MENSAGEM_SENHA_DO_MORADOR,
  )
  @RegraDoMorador(
    'moradorComUnidade',
    (corpo) =>
      typeof corpo.unidade === 'string' && corpo.unidade.trim().length > 0,
    MENSAGEM_MORADOR_SEM_UNIDADE,
  )
  perfil: Perfil;
}
