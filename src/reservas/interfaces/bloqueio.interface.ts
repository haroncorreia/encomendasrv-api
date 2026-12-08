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
  /** AAAA-MM-DD, inclusiva. */
  data_fim: string;
  recorrente_anual: boolean;
  motivo: string;
  created_at: Date;
  created_by: string;
  updated_at: Date;
  updated_by: string;
}
