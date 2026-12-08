import { Injectable } from '@nestjs/common';

/**
 * Fonte do "agora" das regras que dependem da hora (change
 * `reservas-de-espacos`, design D1). É um provider para os testes fixarem o
 * instante com `overrideProvider(Relogio)`, sem mexer no relógio do processo.
 */
@Injectable()
export class Relogio {
  agora(): Date {
    return new Date();
  }
}
