/**
 * Status de uma reserva (design D3). `pendente` e `confirmada` são as ativas:
 * ocupam o bloco e contam no limite da unidade.
 */
export enum StatusReserva {
  PENDENTE = 'pendente',
  CONFIRMADA = 'confirmada',
  CANCELADA = 'cancelada',
  RECUSADA = 'recusada',
}

/** Status que ocupam o espaço e contam no limite da unidade. */
export const STATUS_ATIVOS: readonly StatusReserva[] = [
  StatusReserva.PENDENTE,
  StatusReserva.CONFIRMADA,
];
