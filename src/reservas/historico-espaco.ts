import { randomUUID } from 'crypto';
import { Knex } from 'knex';
import { Espaco } from './interfaces/espaco.interface';
import { RegistroHistoricoEspaco } from './interfaces/historico-espaco.interface';

/**
 * Histórico das informações do espaço (change `ciencia-da-taxa-na-reserva`,
 * card #308, design D1 e D2, spec `espacos-reservaveis`): o único ponto de
 * gravação da tabela, que é só de inserção. Cada registro guarda a taxa, o
 * prazo de cancelamento sem taxa e os termos de uso vigentes, com os termos
 * completos e limpos (iguais aos do espaço), quem gravou e quando. A
 * auditoria não serve de histórico: ela corta os valores acima de 2.048
 * caracteres e não guarda os valores (Issue #291).
 *
 * Quem grava: `EspacosService.criar` (sempre), `EspacosService.alterar` (só
 * quando um dos três valores muda) e os espaços iniciais, sempre na mesma
 * transação da gravação do espaço, com o autor igual ao `updated_by` dele; e
 * a reserva com ciência da taxa, quando falta o registro vigente
 * (`registroVigente`, design D6).
 */
export const TABELA_HISTORICO_ESPACO = 'espaco_historico_informacoes';

/** Autoria do registro que a reserva com ciência grava quando falta (D6). */
export const AUTORIA_CONFERENCIA_NA_RESERVA =
  'sistema (conferência na reserva)';

/** Os três valores que o histórico guarda, como a linha do espaço os tem. */
export type ValoresInformativos = Pick<
  Espaco,
  'taxa_valor' | 'prazo_cancelamento_sem_taxa_dias' | 'termos_uso'
>;

/** Os três valores normalizados, com a taxa como número. */
export interface InformacoesDoEspaco {
  taxa_valor: number | null;
  prazo_cancelamento_sem_taxa_dias: number | null;
  termos_uso: string | null;
}

/**
 * A taxa (DECIMAL, texto no mysql2) como número ou nulo; o prazo e os termos
 * como estão gravados. Os termos já chegam limpos (`limparTermosDeUso`) e
 * saem inteiros, sem corte.
 */
export function informacoesDoEspaco(
  espaco: ValoresInformativos,
): InformacoesDoEspaco {
  return {
    taxa_valor: espaco.taxa_valor === null ? null : Number(espaco.taxa_valor),
    prazo_cancelamento_sem_taxa_dias: espaco.prazo_cancelamento_sem_taxa_dias,
    termos_uso: espaco.termos_uso,
  };
}

/**
 * Algum dos três valores mudou? A taxa é comparada como número (`"273.00"` e
 * `273` são iguais), e os termos, pelo texto inteiro.
 */
export function mudouInformacoes(
  antes: ValoresInformativos,
  depois: ValoresInformativos,
): boolean {
  const a = informacoesDoEspaco(antes);
  const d = informacoesDoEspaco(depois);

  return (
    a.taxa_valor !== d.taxa_valor ||
    a.prazo_cancelamento_sem_taxa_dias !== d.prazo_cancelamento_sem_taxa_dias ||
    a.termos_uso !== d.termos_uso
  );
}

/**
 * Grava um registro com os valores do espaço e o autor, na transação de quem
 * grava o espaço, e devolve o uuid do registro. O `created_at` é o do banco.
 */
export async function registrarHistorico(
  trx: Knex.Transaction,
  espaco: ValoresInformativos & Pick<Espaco, 'uuid' | 'uuid_condominio'>,
  autor: string,
): Promise<string> {
  const uuid = randomUUID();

  await trx(TABELA_HISTORICO_ESPACO).insert({
    uuid,
    uuid_condominio: espaco.uuid_condominio,
    uuid_espaco: espaco.uuid,
    ...informacoesDoEspaco(espaco),
    created_by: autor,
  });

  return uuid;
}

/**
 * O registro vigente do espaço, para a reserva com ciência da taxa (design
 * D6): o último registro (pelo `id`), se tem a taxa, o prazo e os termos do
 * espaço; senão, um registro novo com os valores do espaço, de autoria
 * 'sistema (conferência na reserva)'. Cobre o espaço sem registro e o que
 * mudou sem registro, como os que a API 1.5.0 grava entre a migration e o
 * restart. Quem chama já travou a linha do espaço (`FOR UPDATE`), na mesma
 * transação: nenhuma alteração entra entre a leitura e a gravação, e o
 * registro devolvido é igual ao que o morador viu. Devolve o uuid do
 * registro.
 */
export async function registroVigente(
  trx: Knex.Transaction,
  espaco: ValoresInformativos & Pick<Espaco, 'uuid' | 'uuid_condominio'>,
): Promise<string> {
  const ultimo = await trx<RegistroHistoricoEspaco>(TABELA_HISTORICO_ESPACO)
    .where({ uuid_espaco: espaco.uuid })
    .orderBy('id', 'desc')
    .first(
      'uuid',
      'taxa_valor',
      'prazo_cancelamento_sem_taxa_dias',
      'termos_uso',
    );

  if (ultimo && !mudouInformacoes(ultimo, espaco)) {
    return ultimo.uuid;
  }

  return registrarHistorico(trx, espaco, AUTORIA_CONFERENCIA_NA_RESERVA);
}
