import { ModoEspaco } from '../enums/modo-espaco.enum';
import { StatusReserva } from '../enums/status-reserva.enum';

/**
 * Linha de `reservas` como o mysql2 a devolve (change `reservas-de-espacos`,
 * design D1 e D3): `data` como `Date` na meia-noite local e as horas como
 * `HH:MM:SS`, nulas no modo `dia_inteiro`.
 */
export interface Reserva {
  uuid: string;
  uuid_condominio: string;
  uuid_espaco: string;
  uuid_unidade: string;
  uuid_usuario: string;
  data: Date | string;
  hora_inicio: string | null;
  hora_fim: string | null;
  status: StatusReserva;
  motivo: string | null;
  cancelada_por: string | null;
  cancelada_em: Date | null;
  decidida_por: string | null;
  decidida_em: Date | null;
  /**
   * Quem registrou a reserva feita pela administração em nome do morador
   * (change `reserva-pela-administracao`, design D2); nulo quando o próprio
   * morador reservou.
   */
  registrada_por: string | null;
  created_at: Date;
  created_by: string;
  updated_at: Date;
  updated_by: string;
}

/** Pessoa resumida: o `super` sai como "Plataforma" para quem não é `super`. */
export interface PessoaResumo {
  uuid: string;
  nome: string;
}

/**
 * Situação atual de quem reservou: a reserva continua com a unidade mesmo
 * que o morador seja revogado, excluído ou mude de unidade.
 */
export type SituacaoMorador =
  | 'ativo'
  | 'revogado'
  | 'excluido'
  | 'outra_unidade';

/**
 * Reserva na agenda do admin, nos conflitos de um bloqueio e na resposta de
 * `POST /reservas/em-nome-de-morador`: com o espaço, a unidade, quem
 * reservou e quem cancelou, decidiu ou registrou.
 */
export interface ReservaAgendaItem {
  uuid: string;
  uuid_condominio: string;
  uuid_espaco: string;
  uuid_unidade: string;
  uuid_usuario: string;
  /** AAAA-MM-DD, na hora local do condomínio. */
  data: string;
  /** HH:MM, nulo no modo `dia_inteiro`. */
  hora_inicio: string | null;
  hora_fim: string | null;
  status: StatusReserva;
  motivo: string | null;
  cancelada_em: Date | null;
  decidida_em: Date | null;
  created_at: Date;
  espaco: { uuid: string; nome: string; modo: ModoEspaco };
  unidade: { uuid: string; unidade: string; quadra: string; lote: string };
  reservado_por: PessoaResumo & { situacao: SituacaoMorador };
  cancelada_por: PessoaResumo | null;
  decidida_por: PessoaResumo | null;
  /**
   * O horário da reserva já terminou, pelo relógio do condomínio (o app não
   * depende do relógio do aparelho). Vale para qualquer status.
   */
  encerrada: boolean;
  /**
   * Quem registrou a reserva feita pela administração em nome do morador
   * (change `reserva-pela-administracao`, design D6): nulo quando o próprio
   * morador reservou. `reservado_por` continua sendo o morador.
   */
  registrada_por: PessoaResumo | null;
}

/**
 * Reserva como o morador a vê, em `POST /reservas` e `GET /reservas/minhas`:
 * só da unidade dele, sem quem cancelou ou decidiu.
 */
export interface ReservaMoradorItem {
  uuid: string;
  uuid_espaco: string;
  uuid_unidade: string;
  /** AAAA-MM-DD, na hora local do condomínio. */
  data: string;
  /** HH:MM, nulo no modo `dia_inteiro`. */
  hora_inicio: string | null;
  hora_fim: string | null;
  status: StatusReserva;
  /** Motivo do cancelamento ou da recusa. */
  motivo: string | null;
  created_at: Date;
  cancelada_em: Date | null;
  decidida_em: Date | null;
  espaco: { uuid: string; nome: string; modo: ModoEspaco };
  /**
   * Quem reservou (um morador da mesma unidade). Na reserva feita pela
   * administração, o morador em nome de quem ela foi feita.
   */
  reservado_por: PessoaResumo;
  /**
   * A reserva foi feita por quem chama, ou pela administração em nome dele.
   */
  minha: boolean;
  /** Quem chama pode cancelá-la: é o autor, está ativa e não começou. */
  pode_cancelar: boolean;
  /**
   * O horário da reserva já terminou, pelo relógio do condomínio (o app não
   * depende do relógio do aparelho). Vale para qualquer status.
   */
  encerrada: boolean;
  /**
   * A administração fez a reserva em nome do morador (change
   * `reserva-pela-administracao`, design D6). Sem nome nem contato de quem a
   * registrou. Sempre `false` em `POST /reservas`.
   */
  feita_pela_administracao: boolean;
}

/** Situação de um bloco na disponibilidade. */
export type SituacaoBloco = 'livre' | 'ocupado' | 'passado';

/**
 * Bloco do dia na disponibilidade. No `dia_inteiro`, um bloco só, com as
 * horas nulas. Não identifica a unidade nem o morador de quem ocupa.
 */
export interface BlocoDisponibilidade {
  hora_inicio: string | null;
  hora_fim: string | null;
  /** `passado` (já começou), `ocupado` (reserva ativa) ou `livre`. */
  situacao: SituacaoBloco;
  /** Ocupado por reserva ativa da unidade de quem chama (só morador). */
  da_minha_unidade: boolean;
}

/** Resposta de `GET /reservas/espacos/:id/disponibilidade?data=`. */
export interface Disponibilidade {
  /** Hoje no fuso do condomínio (AAAA-MM-DD). */
  hoje: string;
  data: string;
  uuid_espaco: string;
  modo: ModoEspaco;
  /**
   * A data aceita reserva de quem chama: espaço ativo e reservável, vínculo,
   * antecedência em dias e bloqueios. Os blocos dizem o que está livre.
   */
  reservavel: boolean;
  /** `FORA_DA_ANTECEDENCIA`, `DATA_BLOQUEADA` ou `VINCULO_NAO_PERMITIDO`. */
  codigo: string | null;
  /** Mensagem pronta quando a data não é reservável. */
  motivo: string | null;
  /** Blocos do `horario`; um só no `dia_inteiro`; nenhum no `livre`. */
  blocos: BlocoDisponibilidade[];
}
