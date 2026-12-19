import { randomUUID } from 'crypto';
import { Knex } from 'knex';

/**
 * Apoio aos e2e de reservas (change `reservas-de-espacos`): liga e desliga o
 * módulo `reservas` direto no banco, sem passar pela API sob teste, e insere
 * espaços, bloqueios e reservas com os valores de uma quadra típica. Quem
 * insere registra o uuid aqui, para a limpeza no `afterAll`.
 */

const MODULO = 'reservas';
const AUTORIA = 'e2e-reservas';

interface LinhaModulo {
  ativo: number | boolean;
  created_by: string;
  updated_by: string;
}

/** Estado do módulo `reservas` num condomínio, para restaurar depois. */
export interface FotoModuloReservas {
  uuidCondominio: string;
  linha: LinhaModulo | undefined;
}

export async function fotografarModuloReservas(
  knex: Knex,
  uuidCondominio: string,
): Promise<FotoModuloReservas> {
  const linha = await knex('condominio_modulos')
    .where({ uuid_condominio: uuidCondominio, modulo: MODULO })
    .first<LinhaModulo | undefined>('ativo', 'created_by', 'updated_by');

  return { uuidCondominio, linha };
}

/** Devolve o módulo ao estado fotografado (sem a linha, se não havia). */
export async function restaurarModuloReservas(
  knex: Knex,
  foto: FotoModuloReservas,
): Promise<void> {
  const filtro = { uuid_condominio: foto.uuidCondominio, modulo: MODULO };

  if (!foto.linha) {
    await knex('condominio_modulos').where(filtro).del();
    return;
  }

  await knex('condominio_modulos')
    .insert({ ...filtro, ...foto.linha })
    .onConflict(['uuid_condominio', 'modulo'])
    .merge(['ativo', 'created_by', 'updated_by']);
}

export async function definirModuloReservas(
  knex: Knex,
  uuidCondominio: string,
  ativo: boolean,
): Promise<void> {
  await knex('condominio_modulos')
    .insert({
      uuid_condominio: uuidCondominio,
      modulo: MODULO,
      ativo,
      created_by: AUTORIA,
      updated_by: AUTORIA,
    })
    .onConflict(['uuid_condominio', 'modulo'])
    .merge(['ativo']);
}

/** Registro do que os testes inseriram, para a limpeza. */
export interface RegistroReservasE2E {
  espacos: string[];
  bloqueios: string[];
  reservas: string[];
}

export function novoRegistroReservas(): RegistroReservasE2E {
  return { espacos: [], bloqueios: [], reservas: [] };
}

/** Quadra de tênis do regimento do RV, como base dos espaços dos testes. */
export const QUADRA_PADRAO = {
  modo: 'horario',
  ativo: true,
  hora_abertura: '06:00:00',
  hora_fechamento: '22:00:00',
  duracao_bloco_minutos: 60,
  antecedencia_min_dias: 1,
  antecedencia_max_dias: 30,
  limite_tipo: 'horas_por_dia',
  limite_valor: 1,
  quem_pode_reservar: 'proprietario',
  requer_aprovacao: false,
} as const;

export async function inserirEspacoE2E(
  knex: Knex,
  registro: RegistroReservasE2E,
  dados: { uuidCondominio: string; nome: string } & Record<string, unknown>,
): Promise<string> {
  const { uuidCondominio, nome, ...resto } = dados;
  const uuid = randomUUID();

  await knex('espacos').insert({
    ...QUADRA_PADRAO,
    ...resto,
    uuid,
    uuid_condominio: uuidCondominio,
    nome,
    created_by: AUTORIA,
    updated_by: AUTORIA,
  });
  registro.espacos.push(uuid);

  return uuid;
}

export async function inserirBloqueioE2E(
  knex: Knex,
  registro: RegistroReservasE2E,
  dados: {
    uuidCondominio: string;
    uuidEspaco: string | null;
    dataInicio: string;
    dataFim?: string;
    recorrenteAnual?: boolean;
    motivo: string;
    /**
     * Bloqueio semanal e por faixa (change `bloqueios-recorrentes-por-horario`):
     * os dias (0 = domingo … 6 = sábado), gravados como a máscara de bits da
     * coluna, e a faixa (HH:MM). Sem eles, as colunas ficam nulas, como nos
     * bloqueios gravados pela API 1.5.0.
     */
    diasSemana?: number[];
    horaInicio?: string;
    horaFim?: string;
  },
): Promise<string> {
  const uuid = randomUUID();

  await knex('espaco_bloqueios').insert({
    uuid,
    uuid_condominio: dados.uuidCondominio,
    uuid_espaco: dados.uuidEspaco,
    data_inicio: dados.dataInicio,
    data_fim: dados.dataFim ?? dados.dataInicio,
    recorrente_anual: dados.recorrenteAnual ?? false,
    ...(dados.diasSemana && {
      dias_semana: dados.diasSemana.reduce((m, dia) => m | (1 << dia), 0),
    }),
    ...(dados.horaInicio && { hora_inicio: dados.horaInicio }),
    ...(dados.horaFim && { hora_fim: dados.horaFim }),
    motivo: dados.motivo,
    created_by: AUTORIA,
    updated_by: AUTORIA,
  });
  registro.bloqueios.push(uuid);

  return uuid;
}

export async function inserirReservaE2E(
  knex: Knex,
  registro: RegistroReservasE2E,
  dados: {
    uuidCondominio: string;
    uuidEspaco: string;
    uuidUnidade: string;
    uuidUsuario: string;
    data: string;
    horaInicio?: string | null;
    horaFim?: string | null;
    status?: string;
    /**
     * Reserva feita pela administração (change `reserva-pela-administracao`):
     * uuid de quem a registrou, gravado também como quem a decidiu, como a
     * API grava.
     */
    registradaPor?: string;
    /** Uuid fixo, para controlar a ordem de desempate pelo uuid. */
    uuid?: string;
  },
): Promise<string> {
  const uuid = dados.uuid ?? randomUUID();

  await knex('reservas').insert({
    uuid,
    uuid_condominio: dados.uuidCondominio,
    uuid_espaco: dados.uuidEspaco,
    uuid_unidade: dados.uuidUnidade,
    uuid_usuario: dados.uuidUsuario,
    data: dados.data,
    hora_inicio: dados.horaInicio ?? null,
    hora_fim: dados.horaFim ?? null,
    status: dados.status ?? 'confirmada',
    ...(dados.registradaPor && {
      registrada_por: dados.registradaPor,
      decidida_por: dados.registradaPor,
      decidida_em: new Date(),
    }),
    created_by: AUTORIA,
    updated_by: AUTORIA,
  });
  registro.reservas.push(uuid);

  return uuid;
}

/**
 * Remove, na ordem das FKs, o que foi registrado e o que a API criou nos
 * espaços registrados: reservas, histórico das informações do espaço (change
 * `ciencia-da-taxa-na-reserva`: a API só insere nele, e as FKs são
 * RESTRICT), bloqueios e espaços.
 */
export async function removerReservasE2E(
  knex: Knex,
  registro: RegistroReservasE2E,
): Promise<void> {
  await knex('reservas')
    .whereIn('uuid', registro.reservas)
    .orWhereIn('uuid_espaco', registro.espacos)
    .del();
  await knex('espaco_historico_informacoes')
    .whereIn('uuid_espaco', registro.espacos)
    .del();
  await knex('espaco_bloqueios')
    .whereIn('uuid', registro.bloqueios)
    .orWhereIn('uuid_espaco', registro.espacos)
    .del();
  await knex('espacos').whereIn('uuid', registro.espacos).del();
}
