import type { PrivacidadeRespostaService } from '../../src/common/privacidade/privacidade-resposta.service';

/**
 * `PrivacidadeRespostaService` sem efeito, para os unit dos services que o
 * injetam (spec `privacidade-dados-em-respostas`, card #239): devolve os
 * registros como recebeu, sem consultar o banco. O mascaramento tem testes
 * próprios (`privacidade-resposta.service.spec.ts`) e os e2e `privacidade-*`.
 * Fica fora de `src/` para não entrar no build.
 */
export const privacidadeSemMascara = {
  mascararAutoria: <T>(registros: T[]) => Promise.resolve(registros),
  mascararAutoriaDe: <T>(registro: T) => Promise.resolve(registro),
} as unknown as PrivacidadeRespostaService;
