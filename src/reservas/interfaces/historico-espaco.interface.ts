/**
 * Registro do histórico das informações do espaço (change
 * `ciencia-da-taxa-na-reserva`, card #308, design D1), como o mysql2 o
 * devolve: a taxa (DECIMAL) como texto. Só de inserção: nenhum registro é
 * alterado nem excluído.
 */
export interface RegistroHistoricoEspaco {
  /** Ordem dos registros: o `created_at` não tem frações de segundo. */
  id: number;
  /** Referência externa, a que a reserva guarda. */
  uuid: string;
  uuid_condominio: string;
  uuid_espaco: string;
  taxa_valor: string | number | null;
  prazo_cancelamento_sem_taxa_dias: number | null;
  /** Os termos completos, iguais aos gravados no espaço (já limpos). */
  termos_uso: string | null;
  created_at: Date;
  created_by: string;
}
