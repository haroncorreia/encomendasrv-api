export interface Transportadora {
  uuid: string;
  /** Condomínio dono do catálogo (card #220). */
  uuid_condominio: string;
  nome: string;
  created_at: Date;
  created_by: string;
  updated_at: Date;
  updated_by: string;
  deleted_at: Date | null;
  deleted_by: string | null;
}
