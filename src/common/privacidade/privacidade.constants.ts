/**
 * Valores que o `super` (o dono SaaS da plataforma) mostra a quem não é
 * `super` (spec `privacidade-dados-em-respostas`, card #239, Issues #230,
 * #193 e #223). Ficam num arquivo sem dependências para o provider e as
 * projeções importarem sem criar ciclo entre eles.
 */

/** Substitui o e-mail ou o uuid do `super` em `created_by`, `updated_by` e `deleted_by`. */
export const AUTORIA_PLATAFORMA = 'plataforma';

/** Substitui o nome do `super` nos objetos de pessoa embutidos. */
export const NOME_PLATAFORMA = 'Plataforma';

/** Colunas de autoria, que guardam o e-mail (ou o uuid) de quem gravou. */
export const CAMPOS_AUTORIA = [
  'created_by',
  'updated_by',
  'deleted_by',
] as const;
