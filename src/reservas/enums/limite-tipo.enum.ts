/**
 * Como o limite do espaço é contado, por unidade e só naquele espaço (spec
 * `reservas-de-espacos`, "Limite por unidade em cada espaço"):
 * - `horas_por_dia`: horas reservadas pela unidade no mesmo dia;
 * - `reservas_ativas`: reservas da unidade que ainda não terminaram.
 */
export enum LimiteTipo {
  HORAS_POR_DIA = 'horas_por_dia',
  RESERVAS_ATIVAS = 'reservas_ativas',
}
