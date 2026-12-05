import { randomUUID } from 'crypto';
import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Knex } from 'knex';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { PrivacidadeRespostaService } from '../common/privacidade/privacidade-resposta.service';
import { AcessoEncomendaService } from '../common/tenant/acesso-encomenda.service';
import { KNEX_CONNECTION } from '../database/database.constants';
import { Perfil } from '../usuarios/enums/perfil.enum';
import { EncomendaRestricaoRetirada } from '../encomendas/enums/encomenda-restricao-retirada.enum';
import { FilterEncomendasEventosDto } from './dto/filter-encomendas-eventos.dto';
import { PaginationEncomendasEventosDto } from './dto/pagination-encomendas-eventos.dto';
import { EncomendaEvento } from './interfaces/encomenda-evento.interface';
import type { PaginatedResult } from '../common/interfaces/paginated-result.interface';

const TABLE = 'encomendas_eventos';
const ENCOMENDAS_TABLE = 'encomendas';
const DEFAULT_LIMIT = 50;
const DEFAULT_PAGE = 1;

/**
 * Ordem do histórico, com desempate determinístico: mais recentes primeiro e,
 * no mesmo `created_at` (TIMESTAMP sem fração: encomendas registradas no
 * mesmo segundo empatam), `uuid` crescente. Sem o desempate, o MariaDB devolve
 * os empatados em ordens diferentes conforme o `LIMIT`/`OFFSET` e o plano, e a
 * paginação repete ou omite eventos (regressão da change
 * `isolar-encomendas-e-derivados`, card #201). A lista sem paginação e o
 * envelope paginado saem desta mesma ordem, para todos os perfis.
 */
const ORDEM_HISTORICO: {
  column: keyof EncomendaEvento;
  order: 'asc' | 'desc';
}[] = [
  { column: 'created_at', order: 'desc' },
  { column: 'uuid', order: 'asc' },
];

const MENSAGEM_LEITURA_EVENTO =
  'Seu perfil não possui permissão para acessar este evento de encomenda.';
const MENSAGEM_ALTERACAO_EVENTO =
  'Seu perfil não possui permissão para modificar este evento de encomenda.';

/**
 * Histórico de eventos de encomenda. O evento não tem condomínio próprio:
 * herda o da encomenda (spec `isolamento-multitenant-encomendas`, change
 * `isolar-encomendas-e-derivados`, card #123). `admin` e `portaria` só veem e
 * alteram eventos de encomendas do próprio condomínio (inclusive de encomenda
 * excluída), sem condomínio não veem nenhum (#168); o `super` é global; a
 * regra do morador não muda.
 */
@Injectable()
export class EncomendasEventosService {
  constructor(
    @Inject(KNEX_CONNECTION) private readonly knex: Knex,
    private readonly acessoEncomenda: AcessoEncomendaService,
    // O evento gravado pelo `super` sai como "plataforma" para quem não é
    // `super` (spec `privacidade-dados-em-respostas`, card #239).
    private readonly privacidade: PrivacidadeRespostaService,
  ) {}

  /**
   * Devolve o builder dentro de um objeto: o `QueryBuilder` do knex é
   * "thenable", e devolvê-lo direto de uma função `async` executaria a
   * consulta.
   */
  private async scopedQuery(
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<{ query: Knex.QueryBuilder<EncomendaEvento, EncomendaEvento[]> }> {
    const query = (trx ?? this.knex)<EncomendaEvento>(TABLE).whereNull(
      'deleted_at',
    );

    if (user.perfil === Perfil.MORADOR) {
      query.andWhere('uuid_usuario', user.sub);
      return { query };
    }

    await this.acessoEncomenda.restringirDerivadosAoCondominio(
      query,
      'uuid_encomenda',
      user,
      trx,
    );

    return { query };
  }

  private resolvePagination(pagination: PaginationEncomendasEventosDto): {
    page: number;
    offset: number;
    limit: number;
  } {
    const page = pagination.page ?? DEFAULT_PAGE;
    const limit = pagination.limit ?? DEFAULT_LIMIT;
    const offset = (page - 1) * limit;

    return { page, offset, limit };
  }

  private async findUsuarioAtivo(
    uuid: string,
  ): Promise<{ uuid_unidade: string }> {
    const usuario = await this.knex('usuarios')
      .where({ uuid })
      .whereNull('deleted_at')
      .select('uuid_unidade')
      .first();

    if (!usuario) {
      throw new NotFoundException(`Usuário com uuid ${uuid} não encontrado.`);
    }

    return { uuid_unidade: usuario.uuid_unidade };
  }

  private async assertReadAccess(
    evento: EncomendaEvento,
    user: JwtPayload,
  ): Promise<void> {
    if (user.perfil === Perfil.MORADOR) {
      if (evento.uuid_usuario !== user.sub) {
        throw new ForbiddenException(MENSAGEM_LEITURA_EVENTO);
      }
      return;
    }

    await this.acessoEncomenda.autorizarPorUuid(evento.uuid_encomenda, user, {
      acao: 'ler',
      incluirExcluidas: true,
      mensagem: MENSAGEM_LEITURA_EVENTO,
    });
  }

  /** 403 se o chamador não pode alterar a encomenda do evento. */
  private async assertWriteAccess(
    evento: EncomendaEvento,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<void> {
    await this.acessoEncomenda.autorizarPorUuid(
      evento.uuid_encomenda,
      user,
      {
        acao: 'alterar',
        incluirExcluidas: true,
        mensagem: MENSAGEM_ALTERACAO_EVENTO,
      },
      trx,
    );
  }

  private async findActiveByUuid(
    uuid: string,
    trx?: Knex.Transaction,
  ): Promise<EncomendaEvento> {
    const qb = trx ?? this.knex;
    const evento = await qb<EncomendaEvento>(TABLE)
      .where({ uuid })
      .whereNull('deleted_at')
      .first();

    if (!evento) {
      throw new NotFoundException(
        `Evento de encomenda com uuid ${uuid} não encontrado.`,
      );
    }

    return evento;
  }

  private applyFilters(
    query: Knex.QueryBuilder<EncomendaEvento, EncomendaEvento[]>,
    filters: FilterEncomendasEventosDto,
  ): void {
    if (filters.uuid) {
      query.andWhere('uuid', filters.uuid);
    }

    if (filters.uuid_encomenda) {
      query.andWhere('uuid_encomenda', filters.uuid_encomenda);
    }

    if (filters.uuid_usuario) {
      query.andWhere('uuid_usuario', filters.uuid_usuario);
    }

    if (filters.evento) {
      query.andWhere('evento', 'like', `%${filters.evento}%`);
    }

    if (filters.busca && filters.busca.trim()) {
      const term = `%${filters.busca.trim()}%`;
      const codeTerm = `%${filters.busca.trim()}`;
      query.andWhere((builder) => {
        builder
          .where('evento', 'like', term)
          .orWhere('created_by', 'like', term)
          .orWhere('justificativa', 'like', term)
          .orWhere('uuid_encomenda', 'like', codeTerm);
      });
    }
  }

  async registrarEventoEmTrx(
    params: {
      uuid_encomenda: string;
      uuid_usuario: string;
      evento: string;
      actorEmail: string;
      dataRegistro?: Date;
      justificativa?: string;
    },
    trx: Knex.Transaction,
  ): Promise<EncomendaEvento> {
    const uuid = randomUUID();
    const dataRegistro = params.dataRegistro ?? new Date();

    await trx<EncomendaEvento>(TABLE).insert({
      uuid,
      uuid_encomenda: params.uuid_encomenda,
      uuid_usuario: params.uuid_usuario,
      evento: params.evento,
      justificativa: params.justificativa?.trim() || null,
      created_at: dataRegistro,
      created_by: params.actorEmail,
      updated_at: dataRegistro,
      updated_by: params.actorEmail,
    });

    const created = await trx<EncomendaEvento>(TABLE)
      .where({ uuid })
      .whereNull('deleted_at')
      .first();

    if (!created) {
      throw new NotFoundException(
        `Evento de encomenda com uuid ${uuid} não encontrado.`,
      );
    }

    return created;
  }

  async findAll(
    user: JwtPayload,
    pagination: PaginationEncomendasEventosDto,
  ): Promise<PaginatedResult<EncomendaEvento> | EncomendaEvento[]> {
    const isPaginated = Boolean(
      pagination.paginate || pagination.page !== undefined,
    );
    const { offset, limit, page } = this.resolvePagination(pagination);

    const { query } = await this.scopedQuery(user);

    if (pagination.busca && pagination.busca.trim()) {
      this.applyFilters(query, { busca: pagination.busca });
    }

    let total = 0;
    if (isPaginated) {
      const countResult = await query
        .clone()
        .clearSelect()
        .clearOrder()
        .count<{ count: string | number }>('uuid as count')
        .first();
      total = Number(countResult?.count ?? 0);
    }

    const data = await this.privacidade.mascararAutoria(
      await query
        .select('*')
        .orderBy(ORDEM_HISTORICO)
        .offset(offset)
        .limit(limit),
      user,
    );

    if (isPaginated) {
      return {
        data,
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      };
    }

    return data;
  }

  async findByFilters(
    filters: FilterEncomendasEventosDto,
    user: JwtPayload,
  ): Promise<PaginatedResult<EncomendaEvento> | EncomendaEvento[]> {
    const isPaginated = Boolean(filters.paginate || filters.page !== undefined);
    const { offset, limit, page } = this.resolvePagination(filters);
    const query = this.knex<EncomendaEvento>(TABLE).whereNull('deleted_at');

    if (user.perfil === Perfil.MORADOR) {
      const usuario = await this.findUsuarioAtivo(user.sub);

      query.andWhere((builder) => {
        builder
          .where('uuid_usuario', user.sub)
          .orWhereIn(
            'uuid_encomenda',
            this.knex(ENCOMENDAS_TABLE)
              .whereNull('deleted_at')
              .andWhere('uuid_unidade', usuario.uuid_unidade)
              .andWhere(
                'restricao_retirada',
                EncomendaRestricaoRetirada.UNIDADE,
              )
              .select('uuid'),
          );
      });
    } else {
      await this.acessoEncomenda.restringirDerivadosAoCondominio(
        query,
        'uuid_encomenda',
        user,
      );
    }

    this.applyFilters(query, filters);

    let total = 0;
    if (isPaginated) {
      const countResult = await query
        .clone()
        .clearSelect()
        .clearOrder()
        .count<{ count: string | number }>('uuid as count')
        .first();
      total = Number(countResult?.count ?? 0);
    }

    const data = await this.privacidade.mascararAutoria(
      await query
        .select('*')
        .orderBy(ORDEM_HISTORICO)
        .offset(offset)
        .limit(limit),
      user,
    );

    if (isPaginated) {
      return {
        data,
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      };
    }

    return data;
  }

  async findOne(uuid: string, user: JwtPayload): Promise<EncomendaEvento> {
    const evento = await this.findActiveByUuid(uuid);
    await this.assertReadAccess(evento, user);
    return this.privacidade.mascararAutoriaDe(evento, user);
  }

  async restore(
    uuid: string,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<EncomendaEvento> {
    const qb = trx ?? this.knex;

    const removido = await qb<EncomendaEvento>(TABLE)
      .where({ uuid })
      .whereNotNull('deleted_at')
      .first();

    if (!removido) {
      throw new NotFoundException(
        `Evento de encomenda com uuid ${uuid} não encontrado para restauração.`,
      );
    }

    await this.assertWriteAccess(removido, user, trx);

    await qb<EncomendaEvento>(TABLE).where({ uuid }).update({
      deleted_at: null,
      deleted_by: null,
      updated_at: new Date(),
      updated_by: user.email,
    });

    return this.privacidade.mascararAutoriaDe(
      await this.findActiveByUuid(uuid, trx),
      user,
      trx,
    );
  }

  async remove(
    uuid: string,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<void> {
    const qb = trx ?? this.knex;
    const evento = await this.findActiveByUuid(uuid, trx);
    await this.assertWriteAccess(evento, user, trx);

    await qb<EncomendaEvento>(TABLE).where({ uuid }).update({
      deleted_at: new Date(),
      deleted_by: user.email,
      updated_at: new Date(),
      updated_by: user.email,
    });
  }

  async hardRemove(
    uuid: string,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<void> {
    const qb = trx ?? this.knex;
    const evento = await qb<EncomendaEvento>(TABLE).where({ uuid }).first();

    if (!evento) {
      throw new NotFoundException(
        `Evento de encomenda com uuid ${uuid} não encontrado.`,
      );
    }

    await this.assertWriteAccess(evento, user, trx);

    await qb<EncomendaEvento>(TABLE).where({ uuid }).delete();
  }
}
