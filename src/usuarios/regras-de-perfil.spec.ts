import { Perfil } from './enums/perfil.enum';
import { podeExcluirOuRestaurar } from './regras-de-perfil';

/**
 * Regra de perfil comum à exclusão e à restauração de usuário (spec
 * `isolamento-multitenant-usuarios`, card #259, Issue #221, decisão 7 do
 * design): o `super` gere qualquer perfil, exceto `super`; o `admin`, só
 * `portaria` e `morador`; os demais, ninguém. O condomínio é conferido à
 * parte, e o próprio usuário que se exclui é exceção da rota de exclusão.
 */
describe('podeExcluirOuRestaurar', () => {
  const { SUPER, ADMIN, PORTARIA, MORADOR } = Perfil;

  it.each([
    [SUPER, SUPER, false],
    [SUPER, ADMIN, true],
    [SUPER, PORTARIA, true],
    [SUPER, MORADOR, true],
    [ADMIN, SUPER, false],
    [ADMIN, ADMIN, false],
    [ADMIN, PORTARIA, true],
    [ADMIN, MORADOR, true],
    [PORTARIA, SUPER, false],
    [PORTARIA, ADMIN, false],
    [PORTARIA, PORTARIA, false],
    [PORTARIA, MORADOR, false],
    [MORADOR, SUPER, false],
    [MORADOR, ADMIN, false],
    [MORADOR, PORTARIA, false],
    [MORADOR, MORADOR, false],
  ])('%s sobre %s: %s', (ator, alvo, esperado) => {
    expect(podeExcluirOuRestaurar(ator, alvo)).toBe(esperado);
  });
});
