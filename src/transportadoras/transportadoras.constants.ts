import type { Transportadora } from './interfaces/transportadora.interface';

/**
 * Colunas da transportadora para quem não gere o catálogo (portaria e morador)
 * e na transportadora embutida em cada encomenda, para todos os perfis (specs
 * `isolamento-multitenant-transportadoras` e `isolamento-multitenant-encomendas`,
 * card #220): sem `created_by`, `updated_by` e `deleted_by`, que são e-mails
 * de quem escreveu.
 */
export const CAMPOS_TRANSPORTADORA_SEM_AUTORIA = [
  'uuid',
  'uuid_condominio',
  'nome',
  'created_at',
  'updated_at',
  'deleted_at',
] as const satisfies readonly (keyof Transportadora)[];

export type TransportadoraSemAutoria = Pick<
  Transportadora,
  (typeof CAMPOS_TRANSPORTADORA_SEM_AUTORIA)[number]
>;

/** Transportadora como as leituras devolvem: inteira só para quem gere. */
export type TransportadoraResposta = Transportadora | TransportadoraSemAutoria;

/**
 * Lista padrão copiada para cada condomínio criado pelo `super` (spec
 * `isolamento-multitenant-transportadoras`, card #220). Fica no código: a
 * edição pela tela está fora de escopo. É a lista do seed 04, que grava só as
 * três primeiras no condomínio do seed.
 */
export const TRANSPORTADORAS_PADRAO = [
  'Correios',
  'Amazon',
  'Mercado Livre',
  'Shopee',
  'Jadlog',
  'Loggi',
  'Total Express',
  'Fedex',
  'UPS',
  'DHL',
  'Outra',
] as const;

/**
 * Autoria das transportadoras da lista padrão. Não é o e-mail do `super`, que
 * o admin do cliente veria na tela Gerenciar; a auditoria da criação do
 * condomínio já registra o `super`.
 */
export const AUTORIA_LISTA_PADRAO = 'sistema';
