import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
// A lista de campos de negócio é a do `GET /condominios` (card #192), sem
// cópia. Por importar o `condominios.service`, estas projeções ficam fora do
// `PrivacidadeRespostaService`: o `transportadoras.service`, que o
// `condominios.service` importa, injeta aquele provider, e o import fecharia
// um ciclo.
import {
  CAMPOS_NEGOCIO_CONDOMINIO,
  CondominioNegocio,
} from '../../condominios/condominios.service';
import type { Condominio } from '../../condominios/interfaces/condominio.interface';
import { Perfil } from '../../usuarios/enums/perfil.enum';
import type { Usuario } from '../../usuarios/interfaces/usuario.interface';
import { NOME_PLATAFORMA } from './privacidade.constants';

/** O que as projeções consultam de quem chama: só o perfil do token. */
type Ator = Pick<JwtPayload, 'perfil'>;

/**
 * Aprovador como quem não é `super` recebe: o formato do `ApprovedByUser` do
 * app (`uuid`, `nome`, `email`), sem `email` quando o aprovador é `super`.
 */
export type AprovadorResumo = Pick<Usuario, 'uuid' | 'nome'> &
  Partial<Pick<Usuario, 'email'>>;

/** Funcionário embutido na encomenda como quem não é `super` recebe. */
export type FuncionarioEncomendaResumo =
  | Pick<Usuario, 'uuid' | 'uuid_condominio' | 'nome' | 'email' | 'perfil'>
  | Pick<Usuario, 'uuid' | 'nome'>
  | Pick<Usuario, 'nome'>;

/*
 * Projeções puras (sem banco) dos objetos embutidos nas respostas de
 * `/usuarios*` e `/encomendas*`, para quem não é `super` (spec
 * `privacidade-dados-em-respostas`, card #239, Issues #193 e #223). O `super`
 * recebe o objeto como hoje, e o ausente (`null`) continua ausente: os campos
 * de primeiro nível da resposta não mudam.
 */

/**
 * Condomínio embutido: só os campos de negócio (com o endereço, que a tela de
 * perfil dos apps antigos lê), sem status, motivo da suspensão, autoria nem a
 * marca de cadastro público.
 */
export function projetarCondominio<C extends Condominio>(
  condominio: C | null,
  ator: Ator,
): C | CondominioNegocio | null {
  if (!condominio || ator.perfil === Perfil.SUPER) {
    return condominio;
  }

  return Object.fromEntries(
    CAMPOS_NEGOCIO_CONDOMINIO.map((campo) => [campo, condominio[campo]]),
  ) as CondominioNegocio;
}

/**
 * Aprovador embutido em `/usuarios*` (`aprovado_por`): `{uuid, nome, email}`,
 * sem CPF, RG, celular, perfil nem autoria. Aprovado pelo `super`, vira
 * `{uuid, nome: "Plataforma"}`, sem e-mail: a tela mostra o e-mail só quando
 * ele existe. Recebe a linha já sem as credenciais, que o `super` recebe
 * inteira.
 */
export function projetarAprovador<
  A extends Pick<Usuario, 'uuid' | 'nome' | 'email' | 'perfil'>,
>(aprovador: A | null, ator: Ator): A | AprovadorResumo | null {
  if (!aprovador || ator.perfil === Perfil.SUPER) {
    return aprovador;
  }

  if (aprovador.perfil === Perfil.SUPER) {
    return { uuid: aprovador.uuid, nome: NOME_PLATAFORMA };
  }

  return { uuid: aprovador.uuid, nome: aprovador.nome, email: aprovador.email };
}

/**
 * Funcionário embutido na encomenda (`recebido_por_usuario` e
 * `entregue_por_usuario`), pela decisão 6 do design. O `perfil` vem na linha
 * do enriquecimento, sem consulta a mais:
 *
 * | quem chama        | funcionário comum                          | funcionário super              |
 * |-------------------|--------------------------------------------|--------------------------------|
 * | super             | como hoje                                  | como hoje                      |
 * | admin ou portaria | `{uuid, uuid_condominio, nome, email, perfil}` | `{uuid, nome: "Plataforma"}` |
 * | morador           | `{nome}`                                   | `{nome: "Plataforma"}`         |
 *
 * Os apps só leem o `nome` destes objetos. Perfil desconhecido recebe a
 * projeção do morador, a mais restrita.
 */
export function projetarFuncionarioEncomenda<
  F extends Pick<
    Usuario,
    'uuid' | 'uuid_condominio' | 'nome' | 'email' | 'celular' | 'perfil'
  >,
>(funcionario: F | null, ator: Ator): F | FuncionarioEncomendaResumo | null {
  if (!funcionario || ator.perfil === Perfil.SUPER) {
    return funcionario;
  }

  const ehSuper = funcionario.perfil === Perfil.SUPER;
  const ehFuncionarioDoCondominio =
    ator.perfil === Perfil.ADMIN || ator.perfil === Perfil.PORTARIA;

  if (!ehFuncionarioDoCondominio) {
    return { nome: ehSuper ? NOME_PLATAFORMA : funcionario.nome };
  }

  if (ehSuper) {
    return { uuid: funcionario.uuid, nome: NOME_PLATAFORMA };
  }

  return {
    uuid: funcionario.uuid,
    uuid_condominio: funcionario.uuid_condominio,
    nome: funcionario.nome,
    email: funcionario.email,
    perfil: funcionario.perfil,
  };
}
