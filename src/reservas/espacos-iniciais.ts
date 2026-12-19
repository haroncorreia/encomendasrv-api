import { randomUUID } from 'crypto';
import { Knex } from 'knex';
import { LimiteTipo } from './enums/limite-tipo.enum';
import { ModoEspaco } from './enums/modo-espaco.enum';
import { QuemPodeReservar } from './enums/quem-pode-reservar.enum';
import { registrarHistorico } from './historico-espaco';
import { Espaco } from './interfaces/espaco.interface';

/**
 * Espaços iniciais do Recanto Verde (change `reservas-de-espacos`, design
 * D8, spec `espacos-reservaveis`, "Espaços iniciais do Recanto Verde"): os
 * espaços e os bloqueios anuais do regimento, criados por
 * `npm run reservas:espacos-iniciais -- --condominio <uuid>` e pelo seed de
 * dev e teste. Condomínios novos começam sem espaços.
 */

/** Autoria do que o procedimento cria. */
const AUTORIA = 'system';

const SALAO = 'Salão de festas';

/** Regras das quadras e do paredão (o horário é um padrão ajustável). */
const QUADRA = {
  modo: ModoEspaco.HORARIO,
  hora_abertura: '06:00',
  hora_fechamento: '22:00',
  duracao_bloco_minutos: 60,
  antecedencia_min_dias: 1,
  antecedencia_max_dias: 30,
  limite_tipo: LimiteTipo.HORAS_POR_DIA,
  limite_valor: 1,
  quem_pode_reservar: QuemPodeReservar.PROPRIETARIO,
};

const SEM_REGRAS = {
  hora_abertura: null,
  hora_fechamento: null,
  duracao_bloco_minutos: null,
  antecedencia_min_dias: null,
  antecedencia_max_dias: null,
  limite_tipo: null,
  limite_valor: null,
  quem_pode_reservar: null,
};

/** Os espaços do regimento, na ordem em que são criados. */
const ESPACOS_INICIAIS = [
  {
    nome: SALAO,
    ...SEM_REGRAS,
    modo: ModoEspaco.DIA_INTEIRO,
    antecedencia_min_dias: 2,
    antecedencia_max_dias: 150,
    limite_tipo: LimiteTipo.RESERVAS_ATIVAS,
    limite_valor: 1,
    quem_pode_reservar: QuemPodeReservar.PROPRIETARIO_E_LOCATARIO,
    capacidade_pessoas: 80,
    // Taxa do regimento, informada pela administração em 2026-12-18: o prazo
    // de cancelamento sem taxa exige taxa maior que zero (card #306).
    taxa_valor: 273,
    prazo_cancelamento_sem_taxa_dias: 21,
  },
  { nome: 'Quadra de tênis', ...QUADRA },
  { nome: 'Quadra poliesportiva', ...QUADRA },
  { nome: 'Quadra de areia', ...QUADRA },
  { nome: 'Paredão', ...QUADRA, hora_abertura: '07:00' },
  { nome: 'Academia', ...SEM_REGRAS, modo: ModoEspaco.LIVRE },
];

/** Bloqueios anuais do salão, de um dia cada: mês, dia e motivo. */
const BLOQUEIOS_DO_SALAO = [
  { mes: 12, dia: 24, motivo: 'Véspera de Natal' },
  { mes: 12, dia: 25, motivo: 'Natal' },
  { mes: 12, dia: 31, motivo: 'Véspera de Ano-Novo' },
  { mes: 1, dia: 1, motivo: 'Ano-Novo' },
];

export interface ResumoEspacosIniciais {
  /** Nomes dos espaços criados agora. */
  espacosCriados: string[];
  /** Nomes que já existiam no condomínio (não mudam). */
  espacosExistentes: string[];
  /** Bloqueios anuais do salão criados agora (DD/MM). */
  bloqueiosCriados: string[];
  /** Bloqueios anuais do salão que já existiam (DD/MM). */
  bloqueiosExistentes: string[];
}

const doisDigitos = (n: number) => String(n).padStart(2, '0');

/**
 * Cria, numa transação, os espaços que faltam (pelo nome, no condomínio) e os
 * bloqueios anuais do salão que faltam (pelo dia e mês, anuais, do salão).
 * Cada espaço criado ganha o registro inicial no histórico das informações
 * (card #308, change `ciencia-da-taxa-na-reserva`, design D2), com a mesma
 * autoria. Idempotente: o que já existe, inclusive com regras ajustadas pelo
 * admin, fica como está, sem registro novo. `ano` é só o ano gravado na data
 * dos bloqueios anuais (que valem pelo dia e mês).
 */
export async function semearEspacosIniciais(
  knex: Knex,
  uuidCondominio: string,
  ano: number = new Date().getFullYear(),
): Promise<ResumoEspacosIniciais> {
  return knex.transaction(async (trx) => {
    const condominio = await trx('condominios')
      .where({ uuid: uuidCondominio })
      .whereNull('deleted_at')
      .forUpdate()
      .first('uuid');

    if (!condominio) {
      throw new Error(
        `Condomínio ${uuidCondominio} não encontrado ou excluído.`,
      );
    }

    const resumo: ResumoEspacosIniciais = {
      espacosCriados: [],
      espacosExistentes: [],
      bloqueiosCriados: [],
      bloqueiosExistentes: [],
    };

    for (const espaco of ESPACOS_INICIAIS) {
      const existente = await trx('espacos')
        .where({ uuid_condominio: uuidCondominio, nome: espaco.nome })
        .first('uuid');

      if (existente) {
        resumo.espacosExistentes.push(espaco.nome);
        continue;
      }

      const uuid = randomUUID();
      await trx('espacos').insert({
        uuid,
        uuid_condominio: uuidCondominio,
        ativo: true,
        requer_aprovacao: false,
        ...espaco,
        created_by: AUTORIA,
        updated_by: AUTORIA,
      });
      // O histórico com os valores como ficaram gravados.
      await registrarHistorico(
        trx,
        (await trx<Espaco>('espacos').where({ uuid }).first())!,
        AUTORIA,
      );
      resumo.espacosCriados.push(espaco.nome);
    }

    const salao = await trx('espacos')
      .where({ uuid_condominio: uuidCondominio, nome: SALAO })
      .first('uuid');

    for (const { mes, dia, motivo } of BLOQUEIOS_DO_SALAO) {
      const rotulo = `${doisDigitos(dia)}/${doisDigitos(mes)}`;
      const existente = await trx('espaco_bloqueios')
        .where({ uuid_espaco: salao.uuid, recorrente_anual: true })
        .whereRaw("DATE_FORMAT(data_inicio, '%m-%d') = ?", [
          `${doisDigitos(mes)}-${doisDigitos(dia)}`,
        ])
        .first('uuid');

      if (existente) {
        resumo.bloqueiosExistentes.push(rotulo);
        continue;
      }

      const data = `${ano}-${doisDigitos(mes)}-${doisDigitos(dia)}`;
      await trx('espaco_bloqueios').insert({
        uuid: randomUUID(),
        uuid_condominio: uuidCondominio,
        uuid_espaco: salao.uuid,
        data_inicio: data,
        data_fim: data,
        recorrente_anual: true,
        motivo,
        created_by: AUTORIA,
        updated_by: AUTORIA,
      });
      resumo.bloqueiosCriados.push(rotulo);
    }

    return resumo;
  });
}
