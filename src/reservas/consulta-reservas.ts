import { Knex } from 'knex';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { NOME_PLATAFORMA } from '../common/privacidade/privacidade.constants';
import { DataHoraLocal, dataDoBanco } from '../common/tempo/hora-local';
import { Perfil } from '../usuarios/enums/perfil.enum';
import { ModoEspaco } from './enums/modo-espaco.enum';
import { StatusReserva, STATUS_ATIVOS } from './enums/status-reserva.enum';
import {
  PessoaResumo,
  Reserva,
  ReservadoPor,
  ReservaAgendaItem,
  ReservaMoradorItem,
  SituacaoMorador,
} from './interfaces/reserva.interface';
import { horaCurta } from './regras/configuracao-espaco';
import { jaComecou, jaTerminou, PeriodoReserva } from './regras/regras-reserva';

/** Reserva com o espaço, a unidade e as pessoas, como a consulta devolve. */
export interface LinhaReservaComRelacoes extends Reserva {
  espaco_nome: string;
  espaco_modo: ModoEspaco;
  unidade_codigo: string;
  unidade_quadra: string;
  unidade_lote: string;
  usuario_nome: string;
  usuario_perfil: Perfil;
  usuario_aproved_at: Date | null;
  usuario_deleted_at: Date | null;
  usuario_uuid_unidade: string | null;
  cancelador_nome: string | null;
  cancelador_perfil: Perfil | null;
  decisor_nome: string | null;
  decisor_perfil: Perfil | null;
  registrador_nome: string | null;
  registrador_perfil: Perfil | null;
}

/**
 * Reservas com o espaço, a unidade, quem reservou e quem cancelou, decidiu
 * ou registrou pela administração (inclusive excluídos: a reserva continua
 * com a unidade). Quem chama aplica o escopo de condomínio em
 * `r.uuid_condominio` e a ordem.
 */
export function consultaReservasComRelacoes(
  qb: Knex | Knex.Transaction,
): Knex.QueryBuilder {
  return qb('reservas as r')
    .join('espacos as e', 'e.uuid', 'r.uuid_espaco')
    .join('unidades as u', 'u.uuid', 'r.uuid_unidade')
    .join('usuarios as us', 'us.uuid', 'r.uuid_usuario')
    .leftJoin('usuarios as uc', 'uc.uuid', 'r.cancelada_por')
    .leftJoin('usuarios as ud', 'ud.uuid', 'r.decidida_por')
    .leftJoin('usuarios as ur', 'ur.uuid', 'r.registrada_por')
    .select(
      'r.*',
      'e.nome as espaco_nome',
      'e.modo as espaco_modo',
      'u.unidade as unidade_codigo',
      'u.quadra as unidade_quadra',
      'u.lote as unidade_lote',
      'us.nome as usuario_nome',
      'us.perfil as usuario_perfil',
      'us.aproved_at as usuario_aproved_at',
      'us.deleted_at as usuario_deleted_at',
      'us.uuid_unidade as usuario_uuid_unidade',
      'uc.nome as cancelador_nome',
      'uc.perfil as cancelador_perfil',
      'ud.nome as decisor_nome',
      'ud.perfil as decisor_perfil',
      'ur.nome as registrador_nome',
      'ur.perfil as registrador_perfil',
    );
}

/** Ordem da agenda: data, hora de início e uuid (determinística). */
export function ordenarPorData(consulta: Knex.QueryBuilder): Knex.QueryBuilder {
  return consulta
    .orderBy('r.data', 'asc')
    .orderBy('r.hora_inicio', 'asc')
    .orderBy('r.uuid', 'asc');
}

/**
 * Pessoa como o `ator` a vê (spec `privacidade-dados-em-respostas`, #239): o
 * `super` vira "Plataforma" para quem não é `super`.
 */
function pessoa(
  uuid: string | null,
  nome: string | null,
  perfil: Perfil | null,
  ator: Pick<JwtPayload, 'perfil'>,
): PessoaResumo | null {
  if (uuid === null) {
    return null;
  }
  if (perfil === Perfil.SUPER && ator.perfil !== Perfil.SUPER) {
    return { uuid, nome: NOME_PLATAFORMA };
  }
  return { uuid, nome: nome ?? '' };
}

/** Situação atual de quem reservou, em relação à unidade da reserva. */
function situacaoDoMorador(linha: LinhaReservaComRelacoes): SituacaoMorador {
  if (linha.usuario_deleted_at !== null) {
    return 'excluido';
  }
  if (linha.usuario_aproved_at === null) {
    return 'revogado';
  }
  if (linha.usuario_uuid_unidade !== linha.uuid_unidade) {
    return 'outra_unidade';
  }
  return 'ativo';
}

/**
 * Quem reservou, como a disponibilidade de um espaço com
 * `exibir_quem_reservou` o mostra (change `exibir-quem-reservou-por-espaco`,
 * design D2 e D3): o nome só enquanto quem reservou é morador ativo da
 * unidade da reserva (`situacaoDoMorador`), a unidade e se a reserva está
 * pendente. Montado campo a campo, sem espalhar a linha: nada de uuid,
 * e-mail, autoria nem de quem registrou ou decidiu. Na reserva feita pela
 * administração, `uuid_usuario` já é o morador.
 */
export function quemReservou(linha: LinhaReservaComRelacoes): ReservadoPor {
  return {
    nome: situacaoDoMorador(linha) === 'ativo' ? linha.usuario_nome : null,
    unidade: {
      unidade: linha.unidade_codigo,
      quadra: linha.unidade_quadra,
      lote: linha.unidade_lote,
    },
    aguardando_aprovacao: linha.status === StatusReserva.PENDENTE,
  };
}

/**
 * Item da agenda do admin (e dos conflitos de um bloqueio e das respostas de
 * admin e super), com o instante da ciência da taxa (card #308).
 */
export function itemDeAgenda(
  linha: LinhaReservaComRelacoes,
  ator: Pick<JwtPayload, 'perfil'>,
  agora: DataHoraLocal,
): ReservaAgendaItem {
  return {
    uuid: linha.uuid,
    uuid_condominio: linha.uuid_condominio,
    uuid_espaco: linha.uuid_espaco,
    uuid_unidade: linha.uuid_unidade,
    uuid_usuario: linha.uuid_usuario,
    data: dataDoBanco(linha.data),
    hora_inicio: horaCurta(linha.hora_inicio),
    hora_fim: horaCurta(linha.hora_fim),
    status: linha.status,
    motivo: linha.motivo,
    cancelada_em: linha.cancelada_em,
    decidida_em: linha.decidida_em,
    created_at: linha.created_at,
    espaco: {
      uuid: linha.uuid_espaco,
      nome: linha.espaco_nome,
      modo: linha.espaco_modo,
    },
    unidade: {
      uuid: linha.uuid_unidade,
      unidade: linha.unidade_codigo,
      quadra: linha.unidade_quadra,
      lote: linha.unidade_lote,
    },
    reservado_por: {
      ...pessoa(
        linha.uuid_usuario,
        linha.usuario_nome,
        linha.usuario_perfil,
        ator,
      )!,
      situacao: situacaoDoMorador(linha),
    },
    cancelada_por: pessoa(
      linha.cancelada_por,
      linha.cancelador_nome,
      linha.cancelador_perfil,
      ator,
    ),
    decidida_por: pessoa(
      linha.decidida_por,
      linha.decisor_nome,
      linha.decisor_perfil,
      ator,
    ),
    encerrada: jaTerminou(periodoDaLinha(linha), agora),
    registrada_por: pessoa(
      linha.registrada_por,
      linha.registrador_nome,
      linha.registrador_perfil,
      ator,
    ),
    // Card #308 (design D7): só o instante; a referência ao histórico fica
    // na reserva, sem rota de leitura.
    ciencia_em: linha.ciencia_em,
  };
}

/** Data e horas da reserva, como as regras as usam (AAAA-MM-DD e HH:MM). */
export function periodoDaLinha(
  linha: Pick<Reserva, 'data' | 'hora_inicio' | 'hora_fim'>,
): PeriodoReserva {
  return {
    data: dataDoBanco(linha.data),
    hora_inicio: horaCurta(linha.hora_inicio),
    hora_fim: horaCurta(linha.hora_fim),
  };
}

/**
 * Item de reserva para o morador: `minha` quando foi ele quem reservou (ou a
 * administração, em nome dele), `pode_cancelar` quando, além disso, está
 * ativa e ainda não começou, e `feita_pela_administracao` sem nenhum dado de
 * quem a registrou (change `reserva-pela-administracao`, design D6).
 */
export function itemDoMorador(
  linha: LinhaReservaComRelacoes,
  ator: Pick<JwtPayload, 'sub' | 'perfil'>,
  agora: DataHoraLocal,
): ReservaMoradorItem {
  const periodo = periodoDaLinha(linha);
  const minha = linha.uuid_usuario === ator.sub;

  return {
    uuid: linha.uuid,
    uuid_espaco: linha.uuid_espaco,
    uuid_unidade: linha.uuid_unidade,
    ...periodo,
    status: linha.status,
    motivo: linha.motivo,
    created_at: linha.created_at,
    cancelada_em: linha.cancelada_em,
    decidida_em: linha.decidida_em,
    espaco: {
      uuid: linha.uuid_espaco,
      nome: linha.espaco_nome,
      modo: linha.espaco_modo,
    },
    reservado_por: pessoa(
      linha.uuid_usuario,
      linha.usuario_nome,
      linha.usuario_perfil,
      ator,
    )!,
    minha,
    pode_cancelar:
      minha &&
      STATUS_ATIVOS.includes(linha.status) &&
      !jaComecou(periodo, agora),
    encerrada: jaTerminou(periodo, agora),
    feita_pela_administracao: Boolean(linha.registrada_por),
  };
}
