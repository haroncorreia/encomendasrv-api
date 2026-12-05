import { Module } from '@nestjs/common';
import { PrivacidadeRespostaService } from './privacidade-resposta.service';

/**
 * O que quem não é `super` recebe nas respostas (spec
 * `privacidade-dados-em-respostas`, card #239). Importado pelos módulos cujos
 * services devolvem registros com autoria. A conexão (`KNEX_CONNECTION`) vem
 * do `DatabaseModule`, que é global.
 */
@Module({
  providers: [PrivacidadeRespostaService],
  exports: [PrivacidadeRespostaService],
})
export class PrivacidadeModule {}
