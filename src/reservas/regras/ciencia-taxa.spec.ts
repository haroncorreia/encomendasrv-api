import { exigeCiencia } from './ciencia-taxa';

/**
 * Quando a reserva do morador exige a ciência da taxa (change
 * `ciencia-da-taxa-na-reserva`, card #308, tarefa 2.1, design D5, spec
 * `reservas-de-espacos`, "Ciência da taxa na reserva"): só no espaço com
 * taxa de uso maior que zero, com ou sem prazo de cancelamento.
 */
describe('exigeCiencia', () => {
  it.each<[string, string | number | null, boolean]>([
    ['taxa nula', null, false],
    ['taxa 0', 0, false],
    ['taxa "0.00" (o DECIMAL como o mysql2 devolve)', '0.00', false],
    ['taxa 273', 273, true],
    ['taxa "273.00" (o DECIMAL como o mysql2 devolve)', '273.00', true],
    ['taxa de um centavo', '0.01', true],
  ])('%s: %s', (_rotulo, taxa, esperado) => {
    expect(exigeCiencia({ taxa_valor: taxa })).toBe(esperado);
  });
});
