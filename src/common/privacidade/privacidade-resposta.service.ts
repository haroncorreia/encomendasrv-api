import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { KNEX_CONNECTION } from '../../database/database.constants';
// Só o enum de perfis, como os helpers de `common/tenant`: este provider não
// pode importar services de módulo (nem `condominios.service`, que importa
// `transportadoras.service`, que injeta este provider), para não criar ciclo.
import { Perfil } from '../../usuarios/enums/perfil.enum';
import { AUTORIA_PLATAFORMA, CAMPOS_AUTORIA } from './privacidade.constants';

type Objeto = Record<string, unknown>;

/** Objeto de registro (o principal ou um embutido), não data nem buffer. */
function ehObjetoDeRegistro(valor: unknown): valor is Objeto {
  return (
    typeof valor === 'object' &&
    valor !== null &&
    !Array.isArray(valor) &&
    !(valor instanceof Date) &&
    !Buffer.isBuffer(valor)
  );
}

/**
 * O registro e os objetos embutidos nele, um nível abaixo (ex.: `unidade` do
 * usuário, `imagens[]` da encomenda): é onde as respostas carregam autoria.
 */
function objetosComAutoria(registro: Objeto): Objeto[] {
  const objetos = [registro];

  for (const valor of Object.values(registro)) {
    if (Array.isArray(valor)) {
      objetos.push(...valor.filter(ehObjetoDeRegistro));
    } else if (ehObjetoDeRegistro(valor)) {
      objetos.push(valor);
    }
  }

  return objetos;
}

/** E-mails e uuids comparados como o MariaDB (`utf8mb4_unicode_ci`). */
const normalizar = (valor: string) => valor.toLowerCase();

/** Cópia do objeto com a autoria do `super` trocada por "plataforma". */
function semAutoriaDoSuper(objeto: Objeto, deSuper: Set<string>): Objeto {
  const copia = { ...objeto };

  for (const campo of CAMPOS_AUTORIA) {
    const valor = copia[campo];
    if (typeof valor === 'string' && deSuper.has(normalizar(valor))) {
      copia[campo] = AUTORIA_PLATAFORMA;
    }
  }

  return copia;
}

/**
 * O que admin, portaria e morador recebem sobre quem agiu (spec
 * `privacidade-dados-em-respostas`, card #239, Issue #230): a autoria do
 * `super`, o dono SaaS, aparece como "plataforma". É a família de regra por
 * perfil dos helpers de `common/tenant`, aplicada no fim de cada service,
 * sobre o objeto que já vai ser devolvido. O banco não muda: o mascaramento
 * acontece só na leitura, e o `super` continua vendo tudo.
 *
 * As projeções dos objetos embutidos (condomínio, aprovador e funcionários da
 * encomenda) são funções puras, em `projecoes-privacidade.ts`: dependem da
 * lista de campos de negócio do `condominios.service`, que este provider não
 * pode importar (ver o comentário do import de `Perfil`).
 */
@Injectable()
export class PrivacidadeRespostaService {
  constructor(@Inject(KNEX_CONNECTION) private readonly knex: Knex) {}

  /**
   * Troca por "plataforma" o `created_by`, o `updated_by` e o `deleted_by`
   * gravados por um `super`, nos registros e nos objetos embutidos neles (um
   * nível abaixo). O autor é reconhecido pelo e-mail ou pelo uuid (aprovar e
   * revogar usuário gravam o uuid), numa consulta só, qualquer que seja o
   * tamanho da lista, e inclusive o `super` excluído. Sem lista de literais:
   * `system@cron`, `sistema`, `seed` e `SignUp` passam sozinhos, porque não
   * casam com nenhum `super`.
   *
   * - quem chama é `super`: devolve os mesmos registros, sem consultar;
   * - o e-mail e o uuid de quem chama nunca são trocados nem consultados: a
   *   portaria compara `created_by` com o próprio e-mail para excluir a
   *   encomenda que registrou (`GerenciarEncomendasPage.vue`);
   * - "é super" é o perfil de hoje no cadastro (decisão 4 do design).
   *
   * Recebe a transação da escrita, quando houver, para ler o mesmo estado do
   * banco que ela. Não altera os objetos recebidos.
   */
  async mascararAutoria<T extends object>(
    registros: T[],
    ator: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<T[]> {
    if (ator.perfil === Perfil.SUPER || registros.length === 0) {
      return registros;
    }

    const proprios = new Set([
      normalizar(ator.email ?? ''),
      normalizar(ator.sub ?? ''),
    ]);
    const candidatos = new Map<string, string>();

    for (const registro of registros) {
      for (const objeto of objetosComAutoria(registro as Objeto)) {
        for (const campo of CAMPOS_AUTORIA) {
          const valor = objeto[campo];
          if (typeof valor === 'string' && valor.length > 0) {
            const chave = normalizar(valor);
            if (!proprios.has(chave)) {
              candidatos.set(chave, valor);
            }
          }
        }
      }
    }

    if (candidatos.size === 0) {
      return registros;
    }

    const deSuper = await this.autoriasDeSuper([...candidatos.values()], trx);
    if (deSuper.size === 0) {
      return registros;
    }

    for (const proprio of proprios) {
      deSuper.delete(proprio);
    }

    return registros.map((registro) => {
      const copia = semAutoriaDoSuper(registro as Objeto, deSuper);

      for (const [chave, valor] of Object.entries(copia)) {
        if (Array.isArray(valor)) {
          copia[chave] = valor.map((item: unknown) =>
            ehObjetoDeRegistro(item) ? semAutoriaDoSuper(item, deSuper) : item,
          );
        } else if (ehObjetoDeRegistro(valor)) {
          copia[chave] = semAutoriaDoSuper(valor, deSuper);
        }
      }

      return copia as T;
    });
  }

  /** `mascararAutoria` de um registro só (consulta por id, retorno de escrita). */
  async mascararAutoriaDe<T extends object>(
    registro: T,
    ator: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<T> {
    const [mascarado] = await this.mascararAutoria([registro], ator, trx);
    return mascarado;
  }

  /**
   * E-mails e uuids, normalizados, dos `super` entre os valores informados.
   * Sem filtrar `deleted_at`: o `super` excluído continua mascarado. Usa o
   * índice único de `email` e a chave primária `uuid`.
   */
  private async autoriasDeSuper(
    valores: string[],
    trx?: Knex.Transaction,
  ): Promise<Set<string>> {
    const supers = await (trx ?? this.knex)('usuarios')
      .where('perfil', Perfil.SUPER)
      .where((qb) => {
        qb.whereIn('email', valores).orWhereIn('uuid', valores);
      })
      .select<{ email: string | null; uuid: string }[]>('email', 'uuid');

    const deSuper = new Set<string>();
    for (const { email, uuid } of supers) {
      if (email) {
        deSuper.add(normalizar(email));
      }
      deSuper.add(normalizar(uuid));
    }

    return deSuper;
  }
}
