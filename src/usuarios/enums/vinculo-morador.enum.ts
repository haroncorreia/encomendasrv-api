/**
 * Vínculo do morador com a unidade (change `reservas-de-espacos`, spec
 * `vinculo-morador`). Nulo vale como `PROPRIETARIO` em toda regra que use o
 * vínculo.
 */
export enum VinculoMorador {
  PROPRIETARIO = 'proprietario',
  LOCATARIO = 'locatario',
}
