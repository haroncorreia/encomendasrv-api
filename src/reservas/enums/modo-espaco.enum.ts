/**
 * Modo de um espaço (spec `espacos-reservaveis`, "Modos de espaço"):
 * - `livre`: uso sem reserva, só informativo;
 * - `horario`: reserva por blocos entre a abertura e o fechamento;
 * - `dia_inteiro`: reserva exclusiva do espaço no dia inteiro.
 */
export enum ModoEspaco {
  LIVRE = 'livre',
  HORARIO = 'horario',
  DIA_INTEIRO = 'dia_inteiro',
}
