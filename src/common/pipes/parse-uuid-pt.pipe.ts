import { BadRequestException, Injectable, ParseUUIDPipe } from '@nestjs/common';

const MENSAGEM_UUID_INVALIDO = 'Informe um UUID válido.';

/**
 * Extensão do ParseUUIDPipe com mensagem de erro em português.
 */
@Injectable()
export class ParseUUIDPtPipe extends ParseUUIDPipe {
  constructor() {
    super({
      exceptionFactory: () => new BadRequestException(MENSAGEM_UUID_INVALIDO),
    });
  }
}

/**
 * Como o `ParseUUIDPtPipe`, mas aceita o valor ausente: para parâmetro
 * opcional de query (ex.: o filtro `uuid_condominio` de `GET /usuarios`, card
 * #259). Presente e inválido, dá o mesmo 400.
 */
@Injectable()
export class ParseUUIDOpcionalPtPipe extends ParseUUIDPipe {
  constructor() {
    super({
      optional: true,
      exceptionFactory: () => new BadRequestException(MENSAGEM_UUID_INVALIDO),
    });
  }
}
