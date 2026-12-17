/**
 * Mensagens e códigos compartilhados pelas rotas de reservas (change
 * `reservas-de-espacos`, design D5).
 */

/** 400 do `super` que lista sem informar o condomínio. */
export const MENSAGEM_SUPER_SEM_CONDOMINIO =
  'Informe o condomínio (uuid_condominio).';

/**
 * Códigos das recusas de reserva, no campo `codigo` do corpo, como o
 * `MODULO_INATIVO`. A `message` já vem pronta para exibir.
 */
export enum CodigoRecusaReserva {
  FORA_DA_ANTECEDENCIA = 'FORA_DA_ANTECEDENCIA',
  DATA_BLOQUEADA = 'DATA_BLOQUEADA',
  HORARIO_OCUPADO = 'HORARIO_OCUPADO',
  LIMITE_RESERVAS_UNIDADE = 'LIMITE_RESERVAS_UNIDADE',
  VINCULO_NAO_PERMITIDO = 'VINCULO_NAO_PERMITIDO',
}

/**
 * Fim da vigência do bloqueio semanal sem término (change
 * `bloqueios-recorrentes-por-horario`, design D2): a API grava essa data em
 * `data_fim` quando o semanal chega sem ela, e o app a mostra como "a partir
 * de". O bloqueio que não é semanal, sem `data_fim`, continua de um dia só.
 */
export const DATA_SEM_TERMINO = '9999-12-31';

/**
 * 403 de quem usa (bloqueia ou reserva) um espaço de outro condomínio (spec
 * `isolamento-multitenant-reservas`).
 */
export const MENSAGEM_403_USAR_ESPACO =
  'Seu perfil não possui permissão para usar espaços de outro condomínio.';

/**
 * Primeira versão do app com Reservas (design D6): só os aparelhos com
 * `app_version` igual ou acima dela recebem o `deep_link` de reservas no
 * push. A dos demais, e a dos sem versão, abre a tela padrão.
 */
export const VERSAO_MINIMA_APP_RESERVAS = '1.5.0';

/** Tela de reservas do morador no app (o `deep_link` do push). */
export const DEEP_LINK_MINHAS_RESERVAS = '/app/reservas/minhas';

/**
 * Meses de histórico em `GET /reservas/minhas`: as encerradas antes disso,
 * na data do condomínio, ficam de fora (a agenda do admin não tem limite).
 */
export const MESES_HISTORICO_MINHAS = 12;
