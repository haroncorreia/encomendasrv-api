import { Espaco } from '../interfaces/espaco.interface';

/**
 * O espaço exige a ciência da taxa na reserva do morador (change
 * `ciencia-da-taxa-na-reserva`, card #308, design D5, spec
 * `reservas-de-espacos`, "Ciência da taxa na reserva"): taxa de uso maior que
 * zero, com ou sem prazo de cancelamento. A taxa continua só informativa: a
 * ciência prova que o morador conhecia a taxa, o prazo e os termos vigentes
 * quando reservou, sem cobrança.
 */
export function exigeCiencia(espaco: Pick<Espaco, 'taxa_valor'>): boolean {
  return espaco.taxa_valor !== null && Number(espaco.taxa_valor) > 0;
}
