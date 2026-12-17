import { registerDecorator, ValidationArguments } from 'class-validator';
import { ehDataValida, minutosDoDia } from '../../common/tempo/hora-local';

/**
 * Validadores dos DTOs de reservas (change `reservas-de-espacos`) que dão uma
 * única mensagem por campo, seja qual for o erro (tipo, faixa ou tamanho):
 * os `@IsInt` + `@Min` + `@Max` encadeados repetiriam a recusa em várias
 * mensagens quando o valor nem é número.
 */

function registrar(
  nome: string,
  validar: (valor: unknown, args: ValidationArguments) => boolean,
  mensagem: string | ((args: ValidationArguments) => string),
): PropertyDecorator {
  return (objeto: object, propriedade: string | symbol) => {
    registerDecorator({
      name: nome,
      target: objeto.constructor,
      propertyName: String(propriedade),
      options: { message: mensagem },
      validator: { validate: validar },
    });
  };
}

/** Inteiro de `min` a `max`, inclusive. */
export function InteiroNaFaixa(
  min: number,
  max: number,
  mensagem: string,
): PropertyDecorator {
  return registrar(
    'inteiroNaFaixa',
    (valor) =>
      typeof valor === 'number' &&
      Number.isInteger(valor) &&
      valor >= min &&
      valor <= max,
    mensagem,
  );
}

/** Número de `min` a `max`, com até `casas` casas decimais. */
export function DecimalNaFaixa(
  min: number,
  max: number,
  casas: number,
  mensagem: string,
): PropertyDecorator {
  const fator = 10 ** casas;
  return registrar(
    'decimalNaFaixa',
    (valor) =>
      typeof valor === 'number' &&
      Number.isFinite(valor) &&
      valor >= min &&
      valor <= max &&
      // Tolerância de ponto flutuante: 150.1 * 100 = 15009.999…
      Math.abs(Math.round(valor * fator) - valor * fator) < 1e-6,
    mensagem,
  );
}

/** Texto não vazio de até `max` caracteres. */
export function TextoObrigatorio(
  max: number,
  mensagens: { obrigatorio: string; tamanho: string },
): PropertyDecorator {
  return registrar(
    'textoObrigatorio',
    (valor) =>
      typeof valor === 'string' && valor.length > 0 && valor.length <= max,
    ({ value }) =>
      typeof value === 'string' && value.length > max
        ? mensagens.tamanho
        : mensagens.obrigatorio,
  );
}

/** Texto de até `max` caracteres (o vazio é aceito). */
export function TextoAte(max: number, mensagem: string): PropertyDecorator {
  return registrar(
    'textoAte',
    (valor) => typeof valor === 'string' && valor.length <= max,
    mensagem,
  );
}

/** Apara o texto; outros valores passam sem mudança, para a validação. */
export const aparar = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** Data real no formato AAAA-MM-DD (recusa 30/02). */
export function DataValida(mensagem: string): PropertyDecorator {
  return registrar('dataValida', (valor) => ehDataValida(valor), mensagem);
}

/**
 * Lista não vazia, sem repetição, de inteiros de `min` a `max`, inclusive
 * (ex.: os dias da semana de um bloqueio).
 */
export function ListaDeInteirosSemRepeticao(
  min: number,
  max: number,
  mensagem: string,
): PropertyDecorator {
  return registrar(
    'listaDeInteirosSemRepeticao',
    (valor) =>
      Array.isArray(valor) &&
      valor.length > 0 &&
      new Set(valor).size === valor.length &&
      valor.every(
        (item) =>
          typeof item === 'number' &&
          Number.isInteger(item) &&
          item >= min &&
          item <= max,
      ),
    mensagem,
  );
}

/** Um campo de hora de uma faixa e o formato aceito nele. */
export interface PontaDaFaixa {
  campo: string;
  formato: RegExp;
}

/** Mensagens de uma faixa de horário, uma por erro. */
export interface MensagensDaFaixa {
  formatoInicio: string;
  formatoFim: string;
  soUmaHora: string;
  fimAntesDoInicio: string;
}

/**
 * Uma das horas de uma faixa de horário com início e fim (ex.: `hora_inicio`
 * e `hora_fim` do bloqueio): as duas horas ou nenhuma, cada uma no seu
 * formato, com o fim depois do início. Vai nos dois campos, com
 * `@IsOptional()` (a faixa ausente não é validada). Cada campo recebe uma
 * mensagem só, a do primeiro erro dele: o formato, a falta da outra hora e,
 * no fim, a ordem, que não é conferida com o início fora do formato (o erro
 * é do campo do início).
 */
export function HoraDaFaixa(
  ponta: 'inicio' | 'fim',
  inicio: PontaDaFaixa,
  fim: PontaDaFaixa,
  mensagens: MensagensDaFaixa,
): PropertyDecorator {
  const noFormato = (valor: unknown, formato: RegExp): valor is string =>
    typeof valor === 'string' && formato.test(valor);

  const erro = ({ value, object }: ValidationArguments): string | null => {
    const objeto = object as Record<string, unknown>;

    if (ponta === 'inicio') {
      if (!noFormato(value, inicio.formato)) {
        return mensagens.formatoInicio;
      }
      return objeto[fim.campo] === undefined || objeto[fim.campo] === null
        ? mensagens.soUmaHora
        : null;
    }

    if (!noFormato(value, fim.formato)) {
      return mensagens.formatoFim;
    }
    const valorDoInicio = objeto[inicio.campo];
    if (valorDoInicio === undefined || valorDoInicio === null) {
      return mensagens.soUmaHora;
    }
    return noFormato(valorDoInicio, inicio.formato) &&
      minutosDoDia(value) <= minutosDoDia(valorDoInicio)
      ? mensagens.fimAntesDoInicio
      : null;
  };

  return registrar(
    'horaDaFaixa',
    (_valor, args) => erro(args) === null,
    (args) => erro(args) ?? '',
  );
}
