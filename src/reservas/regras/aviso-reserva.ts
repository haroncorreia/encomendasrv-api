import { formatarData, PeriodoReserva } from './regras-reserva';

/** Decisão do admin ou do super que gera aviso ao morador. */
export type EventoAviso = 'cancelada' | 'aprovada' | 'recusada';

const TITULOS: Record<EventoAviso, string> = {
  cancelada: 'Reserva cancelada',
  aprovada: 'Reserva aprovada',
  recusada: 'Reserva recusada',
};

const ACOES: Record<EventoAviso, string> = {
  cancelada: 'foi cancelada pela administração',
  aprovada: 'foi aprovada',
  recusada: 'foi recusada',
};

/**
 * Título e mensagem do aviso (notificação e push, com o mesmo texto): o
 * espaço, a data, o horário (ou "dia inteiro") e o motivo, quando há (change
 * `reservas-de-espacos`, design D6).
 */
export function textoDoAviso(
  evento: EventoAviso,
  reserva: PeriodoReserva & { motivo: string | null },
  espacoNome: string,
): { titulo: string; mensagem: string } {
  const data = formatarData(reserva.data);
  const quando =
    reserva.hora_inicio === null
      ? `${data} (dia inteiro)`
      : `${data}, das ${reserva.hora_inicio} às ${reserva.hora_fim},`;
  const motivo = reserva.motivo ? ` Motivo: ${reserva.motivo}` : '';

  return {
    titulo: TITULOS[evento],
    mensagem: `Sua reserva de ${espacoNome} em ${quando} ${ACOES[evento]}.${motivo}`,
  };
}
