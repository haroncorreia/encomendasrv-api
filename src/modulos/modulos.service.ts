import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Knex } from 'knex';
import {
  EscopoCondominio,
  SEM_CONDOMINIO,
} from '../common/tenant/escopo-condominio.service';
import { KNEX_CONNECTION } from '../database/database.constants';
import {
  CATALOGO_MODULOS,
  ChaveModulo,
  moduloDoCatalogo,
} from './catalogo-modulos';

const TABLE = 'condominio_modulos';

/**
 * Estado de um módulo para um condomínio, no formato das respostas de
 * `GET /modulos` e `GET|PUT /condominios/:id/modulos`.
 */
export interface ModuloDoCondominio {
  modulo: ChaveModulo;
  ativo: boolean;
  sempre_ativo: boolean;
}

/** Linha de `condominio_modulos`. `ativo` chega do mysql2 como 0 ou 1. */
interface LinhaCondominioModulo {
  uuid_condominio: string;
  modulo: string;
  ativo: number | boolean;
  created_at: Date;
  created_by: string;
  updated_at: Date;
  updated_by: string;
}

/**
 * Módulos ativos por condomínio (spec `modulos-por-condominio`, card #185).
 * Sem linha na tabela, o módulo está desligado; `encomendas` é sempre ativo
 * pelo catálogo e nunca é lido nem gravado no banco. Não há cache: desligar um
 * módulo tem efeito na requisição seguinte.
 */
@Injectable()
export class ModulosService {
  constructor(@Inject(KNEX_CONNECTION) private readonly knex: Knex) {}

  /**
   * Consulta pelo índice único `(uuid_condominio, modulo)`. `qb` é a
   * transação de quem chama, quando a leitura faz parte dela (reserva pela
   * administração): ler pela conexão do service ocuparia uma segunda conexão
   * do pool com a transação aberta. O guard não passa `qb`.
   */
  async estaAtivo(
    uuidCondominio: string,
    modulo: ChaveModulo,
    qb: Knex | Knex.Transaction = this.knex,
  ): Promise<boolean> {
    if (moduloDoCatalogo(modulo).sempre_ativo) {
      return true;
    }

    const linha = await qb<LinhaCondominioModulo>(TABLE)
      .where({ uuid_condominio: uuidCondominio, modulo })
      .first<Pick<LinhaCondominioModulo, 'ativo'> | undefined>('ativo');

    return Boolean(linha?.ativo);
  }

  /** Todos os módulos do catálogo, na ordem dele, com o estado no condomínio. */
  async listarParaCondominio(
    uuidCondominio: string,
  ): Promise<ModuloDoCondominio[]> {
    const linhas = await this.knex<LinhaCondominioModulo>(TABLE)
      .where({ uuid_condominio: uuidCondominio })
      .select<
        Pick<LinhaCondominioModulo, 'modulo' | 'ativo'>[]
      >('modulo', 'ativo');

    const ligados = new Set(
      linhas.filter((linha) => Boolean(linha.ativo)).map((l) => l.modulo),
    );

    return this.listarCom((chave) => ligados.has(chave));
  }

  /**
   * Módulos de quem chama, a partir do escopo do `EscopoCondominioService`:
   * - global (`super`): todos ativos, porque ele não pertence a um condomínio
   *   e as rotas de módulo já o deixam passar;
   * - sem condomínio: só os sempre ativos;
   * - condomínio: o estado gravado para ele.
   */
  listarParaEscopo(escopo: EscopoCondominio): Promise<ModuloDoCondominio[]> {
    if (escopo === null) {
      return Promise.resolve(this.listarCom(() => true));
    }

    if (escopo === SEM_CONDOMINIO) {
      return Promise.resolve(this.listarCom(() => false));
    }

    return this.listarParaCondominio(escopo);
  }

  /**
   * Liga ou desliga um módulo no condomínio, dentro da transação recebida
   * (a mesma da auditoria). Upsert idempotente pelo índice único: repetir a
   * chamada mantém uma linha só, e o `merge` preserva `created_at` e
   * `created_by`. Desligar grava `ativo = false`, sem apagar a linha.
   * `encomendas` nunca é gravado: desligá-lo é 400, e ligá-lo, aceito sem
   * escrita.
   *
   * `mudou` diz se o estado efetivo mudou (sem linha = desligado), para o
   * controller auditar só as mudanças reais (#188). Sem mudança, nada é
   * gravado: `updated_at` e `updated_by` continuam os da última mudança de
   * fato. `encomendas` sempre devolve `false`.
   *
   * Concorrência: a trava (`forUpdate()`) é na linha do condomínio, que existe
   * (o controller já respondeu 404 antes), e não na do módulo, que pode não
   * existir. `FOR UPDATE` numa linha inexistente pega gap lock no InnoDB, e
   * duas primeiras ativações simultâneas no mesmo condomínio davam
   * `ER_LOCK_DEADLOCK` (500). Com a trava no condomínio, as alterações de
   * módulo dele são serializadas, e a leitura do estado atual, sem trava, é a
   * primeira leitura consistente da transação: já vê o que a anterior gravou.
   */
  async definir(
    uuidCondominio: string,
    modulo: ChaveModulo,
    ativo: boolean,
    atorEmail: string,
    trx: Knex.Transaction,
  ): Promise<{ item: ModuloDoCondominio; mudou: boolean }> {
    const catalogo = moduloDoCatalogo(modulo);

    if (catalogo.sempre_ativo) {
      if (!ativo) {
        throw new BadRequestException(
          `O módulo ${catalogo.rotulo} é sempre ativo e não pode ser desligado.`,
        );
      }

      return {
        item: { modulo, ativo: true, sempre_ativo: true },
        mudou: false,
      };
    }

    // Fecha a janela entre o `findOne` do controller (fora da transação) e a
    // escrita: se um DELETE confirmou nesse meio-tempo, o mesmo 404, sem
    // gravar módulo nem auditar.
    const condominio = await trx('condominios')
      .where({ uuid: uuidCondominio })
      .whereNull('deleted_at')
      .forUpdate()
      .first('uuid');

    if (!condominio) {
      throw new NotFoundException(
        `Condomínio com uuid ${uuidCondominio} não encontrado.`,
      );
    }

    const atual = await trx<LinhaCondominioModulo>(TABLE)
      .where({ uuid_condominio: uuidCondominio, modulo })
      .first<Pick<LinhaCondominioModulo, 'ativo'> | undefined>('ativo');
    const item: ModuloDoCondominio = { modulo, ativo, sempre_ativo: false };

    if (Boolean(atual?.ativo) === ativo) {
      return { item, mudou: false };
    }

    const agora = new Date();

    await trx<LinhaCondominioModulo>(TABLE)
      .insert({
        uuid_condominio: uuidCondominio,
        modulo,
        ativo,
        created_at: agora,
        created_by: atorEmail,
        updated_at: agora,
        updated_by: atorEmail,
      })
      .onConflict(['uuid_condominio', 'modulo'])
      .merge(['ativo', 'updated_at', 'updated_by']);

    return { item, mudou: true };
  }

  private listarCom(
    estaLigado: (chave: ChaveModulo) => boolean,
  ): ModuloDoCondominio[] {
    return CATALOGO_MODULOS.map((item) => ({
      modulo: item.chave,
      ativo: item.sempre_ativo || estaLigado(item.chave),
      sempre_ativo: item.sempre_ativo,
    }));
  }
}
