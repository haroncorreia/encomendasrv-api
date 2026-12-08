import { plainToInstance, Transform } from 'class-transformer';
import { validate } from 'class-validator';
import {
  fusoHorarioValido,
  IsFusoHorario,
  MENSAGEM_FUSO_HORARIO_INVALIDO,
  normalizarFusoHorario,
} from './fuso-horario';

/**
 * Fuso horário do condomínio (change `reservas-de-espacos`, design D2, spec
 * `gestao-condominios`): nome IANA que o `Intl` do Node reconhece. Offsets
 * fixos ("+05:00"), que o `Intl` também aceita, não são nomes IANA.
 */
describe('fuso-horario', () => {
  describe('fusoHorarioValido(valor)', () => {
    it.each([
      'America/Rio_Branco',
      'America/Sao_Paulo',
      'America/Noronha',
      'America/Argentina/Buenos_Aires',
      'America/Port-au-Prince',
      'Etc/GMT+5',
      'UTC',
    ])('aceita %s', (fuso) => {
      expect(fusoHorarioValido(fuso)).toBe(true);
    });

    it.each<[string, unknown]>([
      ['fuso inexistente (cenário da spec)', 'Marte/Base'],
      ['offset fixo, que não é nome IANA', '+05:00'],
      ['offset fixo negativo', '-03:00'],
      ['com espaço no fim', 'America/Rio_Branco '],
      ['vazio', ''],
      ['nulo', null],
      ['número', -5],
      ['maior que a coluna (64)', `America/${'X'.repeat(60)}`],
    ])('recusa %s', (_rotulo, fuso) => {
      expect(fusoHorarioValido(fuso)).toBe(false);
    });
  });

  describe('normalizarFusoHorario(valor)', () => {
    it.each<[string, string]>([
      ['america/sao_paulo', 'America/Sao_Paulo'],
      ['Brazil/Acre', 'America/Rio_Branco'],
      ['America/Rio_Branco', 'America/Rio_Branco'],
    ])('grava o nome canônico: %s → %s', (entrada, canonico) => {
      expect(normalizarFusoHorario(entrada)).toBe(canonico);
    });

    it.each<[string, unknown]>([
      ['fuso inexistente', 'Marte/Base'],
      ['offset', '+05:00'],
      ['nulo', null],
      ['número', 3],
    ])(
      'valor inválido (%s) passa sem mudança, para a validação recusar',
      (_rotulo, valor) => {
        expect(normalizarFusoHorario(valor)).toBe(valor);
      },
    );
  });

  describe('@IsFusoHorario()', () => {
    class Corpo {
      @Transform(({ value }) => normalizarFusoHorario(value))
      @IsFusoHorario()
      fuso_horario!: string;
    }

    const errosDe = async (fuso: unknown) =>
      (await validate(plainToInstance(Corpo, { fuso_horario: fuso }))).flatMap(
        (erro) => Object.values(erro.constraints ?? {}),
      );

    it('fuso válido passa', async () => {
      expect(await errosDe('America/Sao_Paulo')).toEqual([]);
    });

    it('fuso inválido dá a mensagem em português', async () => {
      expect(await errosDe('Marte/Base')).toEqual([
        MENSAGEM_FUSO_HORARIO_INVALIDO,
      ]);
    });
  });
});
