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
  /**
   * Ciência da taxa declarada pelo morador (change
   * `ciencia-da-taxa-na-reserva`, card #308, design D4): o instante e o
   * registro do histórico do espaço que estava valendo. Nulos sem ciência:
   * espaço sem taxa, reserva pela administração, app 1.5.0 e as reservas
   * anteriores à change.
   */
  ciencia_em: Date | null;
  uuid_historico_espaco: string | null;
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
  /**
   * Instante em que o morador declarou ciência da taxa de uso (change
   * `ciencia-da-taxa-na-reserva`, card #308, design D7), em ISO 8601 (UTC)
   * no JSON; nulo sem ciência registrada (espaço sem taxa, reserva pela
   * administração, app 1.5.0 e reservas anteriores). Só nas respostas de
   * admin e super: o morador não recebe o campo.
   */
  ciencia_em: Date | null;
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
 * Quem reservou um bloco ocupado, na disponibilidade de um espaço com
 * `exibir_quem_reservou` ligado (change `exibir-quem-reservou-por-espaco`,
 * design D3): só o nome e a unidade. Nunca o uuid, o e-mail, o celular nem o
 * CPF/CNPJ de quem reservou, a autoria do registro ou quem o registrou ou
 * decidiu. Na reserva feita pela administração, é o morador em nome de quem
 * ela foi feita.
 */
export interface ReservadoPor {
  /**
   * Nome completo, como cadastrado. Nulo quando quem reservou foi revogado,
   * excluído ou não é mais morador da unidade da reserva: aí, só a unidade.
   */
  nome: string | null;
  /** A unidade da reserva. */
  unidade: { unidade: string; quadra: string | null; lote: string | null };
  /** A reserva está `pendente`, aguardando a aprovação da administração. */
  aguardando_aprovacao: boolean;
}

/**
 * Bloco do dia na disponibilidade. No `dia_inteiro`, um bloco só, com as
 * horas nulas. Só identifica quem ocupa no espaço com `exibir_quem_reservou`
 * ligado (`reservado_por`).
 */
export interface BlocoDisponibilidade {
  hora_inicio: string | null;
  hora_fim: string | null;
  /**
   * `passado` (já começou), `ocupado` (reserva ativa ou faixa de horário
   * bloqueada, com `bloqueado`) ou `livre`.
   */
  situacao: SituacaoBloco;
  /** Ocupado por reserva ativa da unidade de quem chama (só morador). */
  da_minha_unidade: boolean;
  /**
   * Quem reservou o bloco `ocupado`, para morador, admin e super, só no
   * espaço com `exibir_quem_reservou` ligado (change
   * `exibir-quem-reservou-por-espaco`, design D2): ao morador, o da reserva
   * da unidade dele, se houver (a de `da_minha_unidade`); senão, e para
   * admin e super, o da primeira reserva ativa que cobre o bloco, por hora
   * de início e uuid. Nulo nos blocos `livre` e `passado` e em todos os
   * blocos do espaço com a opção desligada.
   */
  reservado_por: ReservadoPor | null;
  /**
   * O bloco ainda não começado sobrepõe uma faixa de horário bloqueada
   * (change `bloqueios-recorrentes-por-horario`, design D5): sai `ocupado`
   * (o valor que o app 1.5.0 já entende), com `da_minha_unidade` falso e
   * `reservado_por` nulo, mesmo com uma reserva de antes do bloqueio nele.
   * Falso nos demais blocos, inclusive no `passado`.
   */
  bloqueado: boolean;
  /** O motivo do bloqueio do bloco `bloqueado`; nulo nos demais. */
  motivo_bloqueio: string | null;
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
