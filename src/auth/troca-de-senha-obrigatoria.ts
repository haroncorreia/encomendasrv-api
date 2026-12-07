import { ForbiddenException, HttpStatus } from '@nestjs/common';
import type { Request } from 'express';
import type { Usuario } from '../usuarios/interfaces/usuario.interface';

/**
 * Troca obrigatória da senha provisória (spec `cadastro-moradores-pelo-admin`,
 * change `admins-e-moradores-por-condominio`, card #259, decisão 5 do design).
 *
 * Só vale para quem se identifica com o header `X-App-Version` (o app e a web
 * a partir desta change): os apps 1.1.0 a 1.4.4 e a web 1.4.4 não o mandam e
 * continuam atendidos normalmente. Para eles, o limite da senha provisória é a
 * expiração de 7 dias, conferida no sign-in.
 */

/** Valor de `codigo` no corpo do 403, para o app levar à troca de senha. */
export const CODIGO_TROCA_DE_SENHA_OBRIGATORIA = 'TROCA_DE_SENHA_OBRIGATORIA';

export const MENSAGEM_TROCA_DE_SENHA_OBRIGATORIA =
  'Troque a senha provisória para continuar.';

/** Header com que o app se identifica (o Node entrega o nome em minúsculas). */
export const HEADER_VERSAO_DO_APP = 'x-app-version';

/**
 * 403 da troca obrigatória: o corpo padrão do Nest (`statusCode`, `error`,
 * `message`) mais `codigo`, como o 401 `CONDOMINIO_INATIVO`.
 */
export class TrocaDeSenhaObrigatoriaException extends ForbiddenException {
  constructor() {
    super({
      statusCode: HttpStatus.FORBIDDEN,
      error: 'Forbidden',
      message: MENSAGEM_TROCA_DE_SENHA_OBRIGATORIA,
      codigo: CODIGO_TROCA_DE_SENHA_OBRIGATORIA,
    });
  }
}

/**
 * Rotas atendidas com a troca pendente: a troca da própria senha, as de sessão
 * e as do token de push, que o app chama no login e no logout. Comparadas com
 * o método e o caminho exatos (sem a query e com a barra final opcional); o
 * que não casar é recusado.
 */
const ROTAS_LIBERADAS: ReadonlyArray<{ metodo: string; caminho: RegExp }> = [
  { metodo: 'POST', caminho: /^\/usuarios\/update-password\/?$/ },
  { metodo: 'GET', caminho: /^\/authenticate\/validate-token\/?$/ },
  { metodo: 'POST', caminho: /^\/authenticate\/refresh-token\/?$/ },
  { metodo: 'POST', caminho: /^\/authenticate\/check-password\/?$/ },
  { metodo: 'POST', caminho: /^\/device-tokens\/?$/ },
  { metodo: 'DELETE', caminho: /^\/device-tokens\/[^/]+\/?$/ },
];

/** Caminho da requisição, sem a query. */
function caminhoDa(req: Request): string {
  const url = req.originalUrl ?? req.url ?? '';
  const inicioDaQuery = url.indexOf('?');
  return inicioDaQuery === -1 ? url : url.slice(0, inicioDaQuery);
}

/** A requisição traz um `X-App-Version` não vazio. */
function appSeIdentifica(req: Request): boolean {
  const versao = req.headers?.[HEADER_VERSAO_DO_APP];
  const valor = Array.isArray(versao) ? versao.join('') : versao;
  return typeof valor === 'string' && valor.trim().length > 0;
}

function rotaLiberada(req: Request): boolean {
  const metodo = (req.method ?? '').toUpperCase();
  const caminho = caminhoDa(req);
  return ROTAS_LIBERADAS.some(
    (rota) => rota.metodo === metodo && rota.caminho.test(caminho),
  );
}

/**
 * A requisição tem de ser recusada com a `TrocaDeSenhaObrigatoriaException`:
 * o app se identifica, a senha ainda é provisória (o MariaDB devolve o boolean
 * como 0/1) e a rota não é uma das liberadas.
 */
export function exigeTrocaDeSenha(
  req: Request,
  usuario: Pick<Usuario, 'deve_trocar_senha'>,
): boolean {
  return (
    Boolean(usuario.deve_trocar_senha) &&
    appSeIdentifica(req) &&
    !rotaLiberada(req)
  );
}
