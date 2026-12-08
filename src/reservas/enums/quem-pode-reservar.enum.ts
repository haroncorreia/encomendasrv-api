/**
 * Vínculos aceitos pelo espaço (spec `reservas-de-espacos`, "Quem pode
 * reservar conforme o vínculo"). Morador sem vínculo conta como proprietário.
 */
export enum QuemPodeReservar {
  PROPRIETARIO = 'proprietario',
  PROPRIETARIO_E_LOCATARIO = 'proprietario_e_locatario',
}
