/**
 * Linha de `espaco_bloqueios` como o mysql2 a devolve (change
 * `reservas-de-espacos`, design D3): datas como `Date` na meia-noite local e
 * o booleano como 0/1.
 */
export interface Bloqueio {
  uuid: string;
  uuid_condominio: string;
  uuid_espaco: string | null;
  data_inicio: Date | string;
  data_fim: Date | string;
  recorrente_anual: boolean | number;
  /**
   * Máscara de bits dos dias da semana do bloqueio semanal, com o bit `d`
   * para o dia `d` (0 = domingo); nula no bloqueio que não é semanal (change
   * `bloqueios-recorrentes-por-horario`, design D1).
   */
  dias_semana: number | null;
  /** Faixa bloqueada, `HH:MM:SS`; nulas no bloqueio do dia inteiro. */
  hora_inicio: string | null;
  hora_fim: string | null;
  motivo: string;
  created_at: Date;
  created_by: string;
  updated_at: Date;
  updated_by: string;
}

/** Bloqueio como as rotas o devolvem (só admin e super). */
export interface BloqueioResposta {
  uuid: string;
  uuid_condominio: string;
  /** Nulo: todos os espaços do condomínio. */
  uuid_espaco: string | null;
  espaco: { uuid: string; nome: string } | null;
  /** AAAA-MM-DD, inclusiva. */
  data_inicio: string;
  /**
   * AAAA-MM-DD, inclusiva. `9999-12-31` (`DATA_SEM_TERMINO`) no semanal sem
   * término.
   */
  data_fim: string;
  recorrente_anual: boolean;
  /**
   * Dias da semana do bloqueio semanal, em ordem crescente (0 = domingo … 6 =
   * sábado); nulo no bloqueio que não é semanal (change
   * `bloqueios-recorrentes-por-horario`, design D1).
   */
  dias_semana: number[] | null;
  /**
   * Faixa bloqueada, `HH:MM` (o fim até `24:00`), com o fim exclusivo; nulas
   * no bloqueio do dia inteiro.
   */
  hora_inicio: string | null;
  hora_fim: string | null;
  motivo: string;
  created_at: Date;
  created_by: string;
  updated_at: Date;
  updated_by: string;
}
