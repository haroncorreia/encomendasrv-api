import { registerDecorator, ValidationOptions } from 'class-validator';

/**
 * Fuso horário do condomínio (change `reservas-de-espacos`, design D2, spec
 * `gestao-condominios`): um nome IANA (ex.: `America/Rio_Branco`) que o
 * `Intl` do Node reconhece. A coluna é VARCHAR(64).
 */

export const MENSAGEM_FUSO_HORARIO_INVALIDO =
  'Informe um fuso horário válido (ex.: America/Rio_Branco).';

const TAMANHO_MAXIMO = 64;

/**
 * Forma de um nome IANA: partes com letras, dígitos, `_`, `+` e `-`,
 * separadas por `/`, começando por letra. Recusa os offsets fixos ("+05:00"),
 * que o `Intl` aceita, mas não são nomes de fuso.
 */
const FORMATO_IANA = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/;

/** Nome canônico do fuso pelo `Intl`, ou `undefined` se ele não o conhece. */
function fusoCanonico(valor: string): string | undefined {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: valor,
    }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/** `true` só para um nome IANA que o `Intl` reconhece. */
export function fusoHorarioValido(valor: unknown): boolean {
  return (
    typeof valor === 'string' &&
    valor.length <= TAMANHO_MAXIMO &&
    FORMATO_IANA.test(valor) &&
    fusoCanonico(valor) !== undefined
  );
}

/**
 * Troca um fuso válido pelo nome canônico (`america/sao_paulo` vira
 * `America/Sao_Paulo`; o link `Brazil/Acre`, `America/Rio_Branco`). Qualquer
 * outro valor passa sem mudança, para a validação recusar.
 */
export function normalizarFusoHorario(valor: unknown): unknown {
  if (!fusoHorarioValido(valor)) {
    return valor;
  }

  return fusoCanonico(valor as string) ?? valor;
}

/** Decorator do class-validator para `fusoHorarioValido`. */
export function IsFusoHorario(opcoes?: ValidationOptions): PropertyDecorator {
  return (objeto: object, propriedade: string | symbol) => {
    registerDecorator({
      name: 'isFusoHorario',
      target: objeto.constructor,
      propertyName: String(propriedade),
      options: { message: MENSAGEM_FUSO_HORARIO_INVALIDO, ...opcoes },
      validator: {
        validate: (valor: unknown) => fusoHorarioValido(valor),
      },
    });
  };
}
