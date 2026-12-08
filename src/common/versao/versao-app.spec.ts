import { VERSAO_MINIMA_APP_RESERVAS } from '../../reservas/reservas.constants';
import { versaoMaiorOuIgual } from './versao-app';

/**
 * Comparação da versão do app de cada aparelho (change
 * `reservas-de-espacos`, tarefa 4.1, design D6): versões malformadas ou
 * ausentes contam como antigas, para o push não mandar `deep_link` que o app
 * não conhece.
 */
describe('versaoMaiorOuIgual', () => {
  it('a primeira versão com Reservas é 1.5.0', () => {
    expect(VERSAO_MINIMA_APP_RESERVAS).toBe('1.5.0');
  });

  it.each<[string, boolean]>([
    ['1.5.0', true],
    ['1.5.1', true],
    ['1.6.0', true],
    ['1.10.0', true],
    ['2.0.0', true],
    ['1.3.0', false],
    ['1.4.8', false],
    ['1.4.10', false],
    ['0.9.9', false],
    [' 1.5.0 ', true],
  ])('%s ≥ 1.5.0? %s', (versao, esperado) => {
    expect(versaoMaiorOuIgual(versao, '1.5.0')).toBe(esperado);
  });

  it.each<[string, string | null | undefined]>([
    ['nula', null],
    ['ausente', undefined],
    ['vazia', ''],
    ['só major e minor', '1.5'],
    ['com prefixo', 'v1.5.0'],
    ['com sufixo de pré-lançamento', '1.5.0-beta.1'],
    ['com build', '1.5.0+7'],
    ['texto', 'desconhecida'],
    ['quatro partes', '1.5.0.1'],
  ])('versão %s conta como antiga', (_rotulo, versao) => {
    expect(versaoMaiorOuIgual(versao, '1.5.0')).toBe(false);
  });
});
