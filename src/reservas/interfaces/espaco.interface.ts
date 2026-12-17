import { LimiteTipo } from '../enums/limite-tipo.enum';
import { ModoEspaco } from '../enums/modo-espaco.enum';
import { QuemPodeReservar } from '../enums/quem-pode-reservar.enum';

/**
 * Linha de `espacos` como o mysql2 a devolve (change `reservas-de-espacos`,
 * design D3): booleanos como 0/1, horas como `HH:MM:SS` e a taxa (DECIMAL)
 * como texto.
 */
export interface Espaco {
  uuid: string;
  uuid_condominio: string;
  nome: string;
  modo: ModoEspaco;
  ativo: boolean | number;
  hora_abertura: string | null;
  hora_fechamento: string | null;
  duracao_bloco_minutos: number | null;
  antecedencia_min_dias: number | null;
  antecedencia_max_dias: number | null;
  limite_tipo: LimiteTipo | null;
  limite_valor: number | null;
  quem_pode_reservar: QuemPodeReservar | null;
  requer_aprovacao: boolean | number;
  /** Change `exibir-quem-reservou-por-espaco` (card #280, design D1). */
  exibir_quem_reservou: boolean | number;
  capacidade_pessoas: number | null;
  taxa_valor: string | number | null;
  prazo_cancelamento_sem_taxa_dias: number | null;
  observacoes: string | null;
  created_at: Date;
  created_by: string;
  updated_at: Date;
  updated_by: string;
}

/** Espaço como as rotas o devolvem. */
export interface EspacoResposta {
  uuid: string;
  uuid_condominio: string;
  nome: string;
  modo: ModoEspaco;
  ativo: boolean;
  /** `HH:MM`, só no modo `horario`. */
  hora_abertura: string | null;
  /** `HH:MM` (até `24:00`), só no modo `horario`. */
  hora_fechamento: string | null;
  duracao_bloco_minutos: number | null;
  antecedencia_min_dias: number | null;
  antecedencia_max_dias: number | null;
  limite_tipo: LimiteTipo | null;
  limite_valor: number | null;
  quem_pode_reservar: QuemPodeReservar | null;
  requer_aprovacao: boolean;
  /**
   * A disponibilidade mostra o nome e a unidade de quem reservou cada bloco
   * ocupado (change `exibir-quem-reservou-por-espaco`, design D1). Desligada
   * por padrão; só tem efeito nos modos `horario` e `dia_inteiro`.
   */
  exibir_quem_reservou: boolean;
  capacidade_pessoas: number | null;
  /** Número com até duas casas, ou nulo. */
  taxa_valor: number | null;
  prazo_cancelamento_sem_taxa_dias: number | null;
  observacoes: string | null;
  /** Autoria: só para admin e super (a do super sai "plataforma" ao admin). */
  created_at?: Date;
  created_by?: string;
  updated_at?: Date;
  updated_by?: string;
}
