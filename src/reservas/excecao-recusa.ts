import { HttpException } from '@nestjs/common';
import { Recusa } from './regras/regras-reserva';

const ERRO_HTTP: Record<Recusa['status'], string> = {
  400: 'Bad Request',
  403: 'Forbidden',
  409: 'Conflict',
};

/**
 * Exceção HTTP de uma recusa de reserva: o corpo padrão do Nest
 * (`statusCode`, `error`, `message`) mais o `codigo`, quando há, como o
 * `MODULO_INATIVO` (design D5). Clientes que só leem `message` e
 * `statusCode` tratam como qualquer outro erro.
 */
export function excecaoDaRecusa(recusa: Recusa): HttpException {
  return new HttpException(
    {
      statusCode: recusa.status,
      error: ERRO_HTTP[recusa.status],
      message: recusa.mensagem,
      ...(recusa.codigo && { codigo: recusa.codigo }),
    },
    recusa.status,
  );
}
