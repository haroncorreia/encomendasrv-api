import { Perfil } from './enums/perfil.enum';

/**
 * Perfis que cada perfil pode excluir e restaurar (spec
 * `isolamento-multitenant-usuarios`, card #259, Issue #221, decisão 7 do
 * design): a mesma regra para as duas rotas. O `super` gere qualquer perfil,
 * exceto `super`; o `admin`, só `portaria` e `morador`; `portaria` e
 * `morador`, ninguém. O condomínio do alvo é conferido à parte
 * (`assertMesmoCondominio`), e o próprio usuário que se exclui é exceção da
 * rota de exclusão: ninguém restaura a si mesmo.
 */
export function podeExcluirOuRestaurar(ator: Perfil, alvo: Perfil): boolean {
  switch (ator) {
    case Perfil.SUPER:
      return alvo !== Perfil.SUPER;
    case Perfil.ADMIN:
      return alvo === Perfil.PORTARIA || alvo === Perfil.MORADOR;
    default:
      return false;
  }
}
