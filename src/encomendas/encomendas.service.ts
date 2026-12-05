import { randomUUID } from 'crypto';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { isUUID } from 'class-validator';
import { Knex } from 'knex';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { requireJwtSecret } from '../common/auth/require-jwt-secret.util';
import { PrivacidadeRespostaService } from '../common/privacidade/privacidade-resposta.service';
import {
  FuncionarioEncomendaResumo,
  projetarCondominio,
  projetarFuncionarioEncomenda,
} from '../common/privacidade/projecoes-privacidade';
import { AcessoEncomendaService } from '../common/tenant/acesso-encomenda.service';
import type { CondominioResposta } from '../condominios/condominios.service';
import { Condominio } from '../condominios/interfaces/condominio.interface';
import { KNEX_CONNECTION } from '../database/database.constants';
import { Unidade } from '../unidades/interfaces/unidade.interface';
import { EncomendasEventosService } from '../encomendas-eventos/encomendas-eventos.service';
import { ImagensService } from '../imagens/imagens.service';
import type { Imagem } from '../imagens/interfaces/imagem.interface';
import { NotificacoesService } from '../notificacoes/notificacoes.service';
import { Transportadora } from '../transportadoras/interfaces/transportadora.interface';
import {
  CAMPOS_TRANSPORTADORA_SEM_AUTORIA,
  TransportadoraSemAutoria,
} from '../transportadoras/transportadoras.constants';
import { Usuario } from '../usuarios/interfaces/usuario.interface';
import { Perfil } from '../usuarios/enums/perfil.enum';
import { CreateEncomendaDto } from './dto/create-encomenda.dto';
import { FilterEncomendasDto } from './dto/filter-encomendas.dto';
import { GerarQrCodeLotesDto } from './dto/gerar-qrcode-lotes.dto';
import { BaixaAdministrativaEncomendaDto } from './dto/baixa-administrativa-encomenda.dto';
import { LerQrCodeEncomendaDto } from './dto/ler-qrcode-encomenda.dto';
import { PaginationEncomendasDto } from './dto/pagination-encomendas.dto';
import { UpdateEncomendaStatusDto } from './dto/update-encomenda-status.dto';
import { UpdateEncomendaDto } from './dto/update-encomenda.dto';
import { EncomendaRestricaoRetirada } from './enums/encomenda-restricao-retirada.enum';
import { EncomendaStatus } from './enums/encomenda-status.enum';
import { Encomenda } from './interfaces/encomenda.interface';
import type { PaginatedResult } from '../common/interfaces/paginated-result.interface';

const TABLE = 'encomendas';
const DEFAULT_LIMIT = 50;
const DEFAULT_PAGE = 1;

/** 403 do `super` no registro de encomenda (Issue #169). */
export const MENSAGEM_SUPER_NAO_REGISTRA_ENCOMENDA =
  'O registro de encomendas é feito pela portaria ou pela administração do condomínio.';

const MENSAGEM_LEITURA_QRCODE_OUTRO_CONDOMINIO =
  'Seu perfil não possui permissão para ler o QRCode desta encomenda.';

/**
 * Mesmo condomínio, sem tratar "nenhum" como igual a "nenhum": quem não tem
 * condomínio não combina com ninguém (falha fechado).
 */
function mesmoCondominio(
  uuidCondominio: string | null | undefined,
  esperado: string | null | undefined,
): boolean {
  return !!uuidCondominio && uuidCondominio === esperado;
}

interface UsuarioLookup {
  uuid: string;
  uuid_condominio: string;
  uuid_unidade: string;
  perfil: Perfil;
  aproved_at: Date | null;
}

type UsuarioEncomendaInfo = Pick<
  Usuario,
  'uuid' | 'uuid_condominio' | 'nome' | 'email' | 'celular' | 'perfil'
>;

type EncomendaComRelacionamentos = Encomenda & {
  condominio: Condominio | null;
  unidade: Unidade | null;
  usuario: UsuarioEncomendaInfo | null;
  recebido_por_usuario: UsuarioEncomendaInfo | null;
  entregue_por_usuario: UsuarioEncomendaInfo | null;
  entregue_para_usuario: UsuarioEncomendaInfo | null;
  /** Sem as colunas de autoria, para todos os perfis (#220). */
  transportadora: TransportadoraSemAutoria | null;
  imagens: Imagem[];
};

/** Funcionário do recebimento ou da entrega, como quem lê o recebe. */
type FuncionarioEncomendaResposta =
  | UsuarioEncomendaInfo
  | FuncionarioEncomendaResumo
  | null;

/**
 * Encomenda como as rotas a devolvem (spec `privacidade-dados-em-respostas`,
 * card #239): para quem não é `super`, o condomínio só com os campos de
 * negócio e os funcionários do recebimento e da entrega reduzidos pelo perfil
 * de quem lê. Os campos de primeiro nível são os mesmos.
 */
type EncomendaResposta = Omit<
  EncomendaComRelacionamentos,
  'condominio' | 'recebido_por_usuario' | 'entregue_por_usuario'
> & {
  condominio: CondominioResposta | null;
  recebido_por_usuario: FuncionarioEncomendaResposta;
  entregue_por_usuario: FuncionarioEncomendaResposta;
};

interface QrCodeEncomendaPayload {
  tipo: 'retirada';
  uuid_encomenda: string;
  uuid_usuario: string;
  uuid_condominio: string;
  iat?: number;
  exp?: number;
}

interface QrCodeEncomendaLotePayload {
  tipo: 'retirada_lote';
  uuids_encomendas: string[];
  uuid_usuario: string;
  uuid_condominio: string;
  iat?: number;
  exp?: number;
}

type QrCodePayload = QrCodeEncomendaPayload | QrCodeEncomendaLotePayload;

@Injectable()
export class EncomendasService {
  constructor(
    @Inject(KNEX_CONNECTION) private readonly knex: Knex,
    private readonly encomendasEventosService: EncomendasEventosService,
    private readonly notificacoesService: NotificacoesService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly imagensService: ImagensService,
    private readonly acessoEncomenda: AcessoEncomendaService,
    private readonly privacidade: PrivacidadeRespostaService,
  ) {}

  /**
   * As encomendas como `user` as recebe (spec `privacidade-dados-em-respostas`,
   * card #239, Issues #230 e #193): para quem não é `super`, o condomínio só
   * com os campos de negócio, o `recebido_por_usuario` e o
   * `entregue_por_usuario` pela regra da decisão 6 do design, e a autoria do
   * `super` (na encomenda, na unidade e nas `imagens[]`) como "plataforma". O
   * titular e o `entregue_para_usuario` não mudam. O `super` recebe como antes.
   * Ponto único de saída das rotas que devolvem encomenda com relacionamentos.
   */
  private async paraResposta(
    encomendas: EncomendaComRelacionamentos[],
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<EncomendaResposta[]> {
    const projetadas: EncomendaResposta[] = encomendas.map((encomenda) => ({
      ...encomenda,
      condominio: projetarCondominio(encomenda.condominio, user),
      recebido_por_usuario: projetarFuncionarioEncomenda(
        encomenda.recebido_por_usuario,
        user,
      ),
      entregue_por_usuario: projetarFuncionarioEncomenda(
        encomenda.entregue_por_usuario,
        user,
      ),
    }));

    return this.privacidade.mascararAutoria(projetadas, user, trx);
  }

  /** `paraResposta` de uma encomenda só. */
  private async umaParaResposta(
    encomenda: EncomendaComRelacionamentos,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<EncomendaResposta> {
    const [resposta] = await this.paraResposta([encomenda], user, trx);
    return resposta;
  }

  /**
   * Retorno das escritas: a encomenda gravada, sem relacionamentos, com a
   * autoria do `super` como "plataforma" para quem não é `super` (card #239).
   */
  private async gravadaParaResposta(
    uuid: string,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<Encomenda> {
    return this.privacidade.mascararAutoriaDe(
      await this.findActiveByUuid(uuid, trx),
      user,
      trx,
    );
  }

  private getQrCodeSecret(): string {
    const valor =
      this.configService.get<string>('JWT_QRCODE_SECRET') ??
      this.configService.get<string>('JWT_SECRET');
    return requireJwtSecret(
      valor,
      'JWT_QRCODE_SECRET (ou JWT_SECRET como fallback)',
    );
  }

  private validateQrCodePayload(
    payload: unknown,
  ): asserts payload is QrCodePayload {
    if (!payload || typeof payload !== 'object') {
      throw new BadRequestException('Token QRCode possui payload inválido.');
    }

    const data = payload as Partial<QrCodePayload>;

    if (data.tipo !== 'retirada' && data.tipo !== 'retirada_lote') {
      throw new BadRequestException('Token QRCode possui payload inválido.');
    }

    if (data.tipo === 'retirada_lote') {
      const uuids = data.uuids_encomendas;

      if (
        !uuids ||
        !Array.isArray(uuids) ||
        uuids.length === 0 ||
        uuids.some((uuid) => !isUUID(uuid, '4'))
      ) {
        throw new BadRequestException('Token QRCode possui payload inválido.');
      }

      if (
        !data.uuid_usuario ||
        !isUUID(data.uuid_usuario, '4') ||
        !data.uuid_condominio ||
        !isUUID(data.uuid_condominio, '4')
      ) {
        throw new BadRequestException('Token QRCode possui payload inválido.');
      }

      return;
    }

    const singlePayload = data as Partial<QrCodeEncomendaPayload>;

    if (
      !singlePayload.uuid_encomenda ||
      !isUUID(singlePayload.uuid_encomenda, '4') ||
      !singlePayload.uuid_usuario ||
      !isUUID(singlePayload.uuid_usuario, '4') ||
      !singlePayload.uuid_condominio ||
      !isUUID(singlePayload.uuid_condominio, '4')
    ) {
      throw new BadRequestException('Token QRCode possui payload inválido.');
    }
  }

  private verifyQrCodeToken(token: string): QrCodePayload {
    try {
      const payload = this.jwtService.verify<QrCodePayload>(token, {
        secret: this.getQrCodeSecret(),
      });

      this.validateQrCodePayload(payload);
      return payload;
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw error;
      }

      const errorName = (error as { name?: string })?.name;
      if (errorName === 'TokenExpiredError') {
        throw new UnauthorizedException('Token QRCode expirado.');
      }

      throw new UnauthorizedException('Token QRCode inválido.');
    }
  }

  private shouldRegisterStatusEvent(status: EncomendaStatus): boolean {
    return [
      EncomendaStatus.PREVISTA,
      EncomendaStatus.RECEBIDA,
      EncomendaStatus.AGUARDANDO_RETIRADA,
      EncomendaStatus.RETIRADA,
      EncomendaStatus.CANCELADA,
    ].includes(status);
  }

  private async registerStatusEvent(
    params: {
      uuid_encomenda: string;
      uuid_usuario: string;
      status: EncomendaStatus;
      acao: 'criada' | 'atualizada';
      actorEmail: string;
      dataRegistro?: Date;
      justificativa?: string;
    },
    trx?: Knex.Transaction,
  ): Promise<void> {
    if (!trx || !this.shouldRegisterStatusEvent(params.status)) {
      return;
    }

    await this.encomendasEventosService.registrarEventoEmTrx(
      {
        uuid_encomenda: params.uuid_encomenda,
        uuid_usuario: params.uuid_usuario,
        evento: `Encomenda ${params.acao} com status ${params.status}.`,
        actorEmail: params.actorEmail,
        dataRegistro: params.dataRegistro,
        justificativa: params.justificativa,
      },
      trx,
    );
  }

  private async registerStatusNotification(
    params: {
      uuid_encomenda: string;
      uuid_usuario: string;
      status: EncomendaStatus;
      acao: 'criada' | 'atualizada';
      actorEmail: string;
      actorPerfil: Perfil;
      dataRegistro?: Date;
    },
    trx?: Knex.Transaction,
  ): Promise<void> {
    if (!trx || !this.shouldRegisterStatusEvent(params.status)) {
      return;
    }

    await this.notificacoesService.registrarNotificacoesMovimentacaoEncomendaEmTrx(
      {
        acao: params.acao,
        status: params.status,
        uuid_encomenda: params.uuid_encomenda,
        uuid_usuario: params.uuid_usuario,
        actorEmail: params.actorEmail,
        actorPerfil: params.actorPerfil,
        dataRegistro: params.dataRegistro,
      },
      trx,
    );
  }

  private get query() {
    return this.knex<Encomenda>(TABLE).whereNull('deleted_at');
  }

  /**
   * Escopo da regra única (`AcessoEncomendaService`), sem a unidade
   * compartilhada: o morador só vê as encomendas de que é titular.
   */
  private async scopedQuery(
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<{ query: Knex.QueryBuilder<Encomenda, Encomenda[]> }> {
    const query = (trx ?? this.knex)<Encomenda>(TABLE).whereNull('deleted_at');

    await this.acessoEncomenda.restringirLista(
      query,
      user,
      { unidadeCompartilhada: false },
      trx,
    );

    return { query };
  }

  /**
   * Escopo da regra única (`AcessoEncomendaService`): o morador vê as de que é
   * titular e as compartilhadas pela unidade dele.
   */
  private async scopedListQuery(
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<{ query: Knex.QueryBuilder<Encomenda, Encomenda[]> }> {
    const query = (trx ?? this.knex)<Encomenda>(TABLE).whereNull('deleted_at');

    await this.acessoEncomenda.restringirLista(
      query,
      user,
      { unidadeCompartilhada: true },
      trx,
    );

    return { query };
  }

  private async findUsuarioAtivo(
    uuid: string,
    trx?: Knex.Transaction,
  ): Promise<UsuarioLookup> {
    const qb = trx ?? this.knex;
    const usuario = await qb<UsuarioLookup>('usuarios')
      .where({ uuid })
      .whereNull('deleted_at')
      .select('uuid', 'uuid_condominio', 'uuid_unidade', 'perfil', 'aproved_at')
      .first();

    if (!usuario) {
      throw new BadRequestException(`Usuário com uuid ${uuid} não encontrado.`);
    }

    return usuario;
  }

  /**
   * Só deve ser chamado para uuids que chegam via DTO (referenciando outro
   * usuário como recebedor/entregador/destinatário) — nunca para o lookup do
   * próprio ator (`user.sub`), cuja validade de sessão é tratada à parte.
   */
  private assertUsuarioComAcessoAtivo(
    usuario: UsuarioLookup,
    field: string,
  ): void {
    if (!usuario.aproved_at) {
      throw new BadRequestException(
        `O campo ${field} deve referenciar um usuário com acesso ativo (não revogado).`,
      );
    }
  }

  /**
   * Porteiro referenciado pelo DTO: perfil portaria, com acesso ativo e do
   * condomínio da encomenda (#130). Na criação, o condomínio esperado é o do
   * autor (o mesmo da encomenda); no `updateStatus`, o da encomenda gravada.
   */
  private async validateUsuarioPortaria(
    uuid: string,
    field: 'recebido_por_uuid_usuario' | 'entregue_por_uuid_usuario',
    uuidCondominioEncomenda: string | null,
    trx?: Knex.Transaction,
  ): Promise<string> {
    const usuario = await this.findUsuarioAtivo(uuid, trx);
    this.assertUsuarioComAcessoAtivo(usuario, field);

    if (usuario.perfil !== Perfil.PORTARIA) {
      throw new BadRequestException(
        `O campo ${field} deve referenciar um usuário com perfil portaria.`,
      );
    }

    if (!mesmoCondominio(usuario.uuid_condominio, uuidCondominioEncomenda)) {
      throw new BadRequestException(
        `O campo ${field} deve referenciar um usuário do mesmo condomínio da encomenda.`,
      );
    }

    return usuario.uuid;
  }

  /**
   * O `super` é o dono da plataforma e não opera o condomínio: não registra
   * encomenda, com ou sem condomínio vinculado (Issue #169).
   */
  private assertPodeRegistrarEncomenda(perfil: Perfil): void {
    if (perfil === Perfil.SUPER) {
      throw new ForbiddenException(MENSAGEM_SUPER_NAO_REGISTRA_ENCOMENDA);
    }
  }

  private async validateEntregueParaUsuario(
    uuidEntreguePara: string | undefined,
    encomenda: Pick<
      Encomenda,
      'uuid_usuario' | 'uuid_unidade' | 'uuid_condominio' | 'restricao_retirada'
    >,
    trx?: Knex.Transaction,
  ): Promise<string | null> {
    if (!uuidEntreguePara) {
      return null;
    }

    const usuarioEntreguePara = await this.findUsuarioAtivo(
      uuidEntreguePara,
      trx,
    );
    this.assertUsuarioComAcessoAtivo(
      usuarioEntreguePara,
      'entregue_para_uuid_usuario',
    );

    if (usuarioEntreguePara.perfil !== Perfil.MORADOR) {
      throw new BadRequestException(
        'O campo entregue_para_uuid_usuario deve referenciar um usuário com perfil morador.',
      );
    }

    if (usuarioEntreguePara.uuid_condominio !== encomenda.uuid_condominio) {
      throw new BadRequestException(
        'O campo entregue_para_uuid_usuario deve referenciar um usuário do mesmo condomínio da encomenda.',
      );
    }

    if (usuarioEntreguePara.uuid === encomenda.uuid_usuario) {
      return usuarioEntreguePara.uuid;
    }

    if (encomenda.restricao_retirada !== EncomendaRestricaoRetirada.UNIDADE) {
      throw new BadRequestException(
        'O campo entregue_para_uuid_usuario só pode ser informado com usuário diferente do titular quando a restrição de retirada for unidade.',
      );
    }

    if (usuarioEntreguePara.uuid_unidade !== encomenda.uuid_unidade) {
      throw new BadRequestException(
        'O campo entregue_para_uuid_usuario deve referenciar um usuário da mesma unidade do titular da encomenda.',
      );
    }

    return usuarioEntreguePara.uuid;
  }

  /**
   * Transportadora informada na encomenda: ativa e do condomínio da encomenda
   * (spec `isolamento-multitenant-encomendas`, card #220). A de outro
   * condomínio dá a mesma 400 da inexistente. Sem condomínio (ex.: morador sem
   * vínculo), a 400 vem sem consultar: `null` no `where` viraria `IS NULL`.
   */
  private async validateTransportadora(
    uuidTransportadora: string | null | undefined,
    uuidCondominio: string | null | undefined,
    trx?: Knex.Transaction,
  ): Promise<string | null> {
    if (uuidTransportadora === undefined || uuidTransportadora === null) {
      return null;
    }

    const transportadora = uuidCondominio
      ? await (trx ?? this.knex)('transportadoras')
          .where({
            uuid: uuidTransportadora,
            uuid_condominio: uuidCondominio,
          })
          .whereNull('deleted_at')
          .first('uuid')
      : undefined;

    if (!transportadora) {
      throw new BadRequestException(
        'O campo uuid_transportadora deve referenciar uma transportadora válida.',
      );
    }

    return uuidTransportadora;
  }

  private async findActiveByUuid(
    uuid: string,
    trx?: Knex.Transaction,
  ): Promise<Encomenda> {
    const qb = trx ?? this.knex;
    const encomenda = await qb<Encomenda>(TABLE)
      .where({ uuid })
      .whereNull('deleted_at')
      .first();

    if (!encomenda) {
      throw new NotFoundException(`Encomenda com uuid ${uuid} não encontrada.`);
    }

    return encomenda;
  }

  /** Regra única de leitura (`AcessoEncomendaService`), mesma mensagem. */
  private async assertReadAccess(
    encomenda: Encomenda,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<void> {
    await this.acessoEncomenda.assertPodeLer(encomenda, user, trx);
  }

  /** Regra única de alteração (`AcessoEncomendaService`), mesma mensagem. */
  private async assertWriteAccess(
    encomenda: Encomenda,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<void> {
    await this.acessoEncomenda.assertPodeAlterar(encomenda, user, trx);
  }

  private async assertQrCodeAccess(
    encomenda: Encomenda,
    user: JwtPayload,
    errorMessage: string,
  ): Promise<void> {
    if (encomenda.uuid_usuario === user.sub) {
      return;
    }

    if (encomenda.restricao_retirada !== EncomendaRestricaoRetirada.UNIDADE) {
      throw new BadRequestException(errorMessage);
    }

    const usuario = await this.findUsuarioAtivo(user.sub);

    if (usuario.uuid_unidade !== encomenda.uuid_unidade) {
      throw new BadRequestException(errorMessage);
    }
  }

  private applyFilters(
    query: Knex.QueryBuilder<Encomenda, Encomenda[]>,
    filters: FilterEncomendasDto,
  ): void {
    if (filters.uuid) {
      query.andWhere('uuid', filters.uuid);
    }

    if (filters.uuid_condominio) {
      query.andWhere('uuid_condominio', filters.uuid_condominio);
    }

    if (filters.uuid_unidade) {
      query.andWhere('uuid_unidade', filters.uuid_unidade);
    }

    if (filters.uuid_usuario) {
      query.andWhere('uuid_usuario', filters.uuid_usuario);
    }

    if (filters.uuid_transportadora) {
      query.andWhere('uuid_transportadora', filters.uuid_transportadora);
    }

    if (filters.palavra_chave) {
      query.andWhere('palavra_chave', 'like', `%${filters.palavra_chave}%`);
    }

    if (filters.descricao) {
      query.andWhere('descricao', 'like', `%${filters.descricao}%`);
    }

    if (filters.codigo_rastreamento) {
      query.andWhere(
        'codigo_rastreamento',
        'like',
        `%${filters.codigo_rastreamento}%`,
      );
    }

    if (filters.status) {
      query.andWhere('status', filters.status);
    }

    if (filters.recebido_por_uuid_usuario) {
      query.andWhere(
        'recebido_por_uuid_usuario',
        filters.recebido_por_uuid_usuario,
      );
    }

    if (filters.entregue_por_uuid_usuario) {
      query.andWhere(
        'entregue_por_uuid_usuario',
        filters.entregue_por_uuid_usuario,
      );
    }

    if (filters.entregue_para_uuid_usuario) {
      query.andWhere(
        'entregue_para_uuid_usuario',
        filters.entregue_para_uuid_usuario,
      );
    }

    if (filters.recebido_em_inicial) {
      query.andWhere(
        'recebido_em',
        '>=',
        new Date(filters.recebido_em_inicial),
      );
    }

    if (filters.recebido_em_final) {
      query.andWhere('recebido_em', '<=', new Date(filters.recebido_em_final));
    }

    if (filters.entregue_em_inicial) {
      query.andWhere(
        'entregue_em',
        '>=',
        new Date(filters.entregue_em_inicial),
      );
    }

    if (filters.entregue_em_final) {
      query.andWhere('entregue_em', '<=', new Date(filters.entregue_em_final));
    }

    if (filters.busca && filters.busca.trim()) {
      const term = `%${filters.busca.trim()}%`;
      const codeTerm = `%${filters.busca.trim()}`;

      query.andWhere((builder) => {
        builder
          .where('uuid', 'like', codeTerm)
          .orWhere('palavra_chave', 'like', term)
          .orWhere('descricao', 'like', term)
          .orWhere('codigo_rastreamento', 'like', term)
          .orWhereIn(
            'uuid_usuario',
            this.knex('usuarios')
              .where('nome', 'like', term)
              .whereNull('deleted_at')
              .select('uuid'),
          )
          .orWhereIn(
            'uuid_unidade',
            this.knex('unidades')
              .where((uBuilder) => {
                uBuilder
                  .where('quadra', 'like', term)
                  .orWhere('lote', 'like', term)
                  .orWhere(
                    this.knex.raw(
                      "CONCAT(COALESCE(quadra, ''), COALESCE(lote, ''))",
                    ),
                    'like',
                    term,
                  )
                  .orWhere(
                    this.knex.raw(
                      "CONCAT(COALESCE(quadra, ''), ' ', COALESCE(lote, ''))",
                    ),
                    'like',
                    term,
                  );
              })
              .whereNull('deleted_at')
              .select('uuid'),
          )
          // Correlacionada com a encomenda (#220): o nome é comparado só com
          // as transportadoras do condomínio de cada encomenda, e a consulta
          // externa já está no escopo de quem chama. A tabela externa é
          // `encomendas`, sem alias (`scopedListQuery`).
          .orWhereIn(
            'uuid_transportadora',
            this.knex('transportadoras')
              .where('transportadoras.nome', 'like', term)
              .whereNull('transportadoras.deleted_at')
              .where(
                'transportadoras.uuid_condominio',
                this.knex.ref(`${TABLE}.uuid_condominio`),
              )
              .select('transportadoras.uuid'),
          );
      });
    }
  }

  private resolvePagination(pagination: PaginationEncomendasDto): {
    page: number;
    limit: number;
    offset: number;
  } {
    const page = pagination.page ?? DEFAULT_PAGE;
    const limit = pagination.limit ?? DEFAULT_LIMIT;
    const offset = (page - 1) * limit;

    return { page, limit, offset };
  }

  private async enrichWithRelacionamentos(
    encomendas: Encomenda[],
    trx?: Knex.Transaction,
  ): Promise<EncomendaComRelacionamentos[]> {
    if (encomendas.length === 0) {
      return [];
    }

    const qb = trx ?? this.knex;
    const uuidCondominios = Array.from(
      new Set(encomendas.map((item) => item.uuid_condominio)),
    );
    const uuidUsuarios = Array.from(
      new Set(encomendas.map((item) => item.uuid_usuario)),
    );
    const uuidUsuariosRecebimentoOuEntrega = Array.from(
      new Set(
        encomendas
          .flatMap((item) => [
            item.recebido_por_uuid_usuario,
            item.entregue_por_uuid_usuario,
            item.entregue_para_uuid_usuario,
          ])
          .filter((value): value is string => Boolean(value)),
      ),
    );
    const uuidUsuariosRelacionados = Array.from(
      new Set([...uuidUsuarios, ...uuidUsuariosRecebimentoOuEntrega]),
    );
    const uuidTransportadoras = Array.from(
      new Set(
        encomendas
          .map((item) => item.uuid_transportadora)
          .filter((value): value is string => Boolean(value)),
      ),
    );
    const uuidUnidades = Array.from(
      new Set(encomendas.map((item) => item.uuid_unidade)),
    );

    const [condominios, unidades, usuarios, transportadoras] =
      await Promise.all([
        qb<Condominio>('condominios')
          .whereIn('uuid', uuidCondominios)
          .whereNull('deleted_at')
          .select('*'),
        qb<Unidade>('unidades')
          .whereIn('uuid', uuidUnidades)
          .whereNull('deleted_at')
          .select('*'),
        qb<Usuario>('usuarios')
          .whereIn('uuid', uuidUsuariosRelacionados)
          .whereNull('deleted_at')
          .select(
            'uuid',
            'uuid_condominio',
            'nome',
            'email',
            'celular',
            'perfil',
          ),
        // Sem as colunas de autoria, para todos os perfis (#220): nenhum
        // cliente as lê na encomenda.
        uuidTransportadoras.length > 0
          ? qb<Transportadora>('transportadoras')
              .whereIn('uuid', uuidTransportadoras)
              .whereNull('deleted_at')
              .select<TransportadoraSemAutoria[]>([
                ...CAMPOS_TRANSPORTADORA_SEM_AUTORIA,
              ])
          : Promise.resolve([] as TransportadoraSemAutoria[]),
      ]);

    const condominiosByUuid = new Map(
      condominios.map((item) => [item.uuid, item]),
    );
    const unidadesByUuid = new Map(unidades.map((item) => [item.uuid, item]));
    const usuariosByUuid = new Map(
      (usuarios as UsuarioEncomendaInfo[]).map((item) => [item.uuid, item]),
    );
    const transportadorasByUuid = new Map(
      transportadoras.map((item) => [item.uuid, item]),
    );

    const uuidEncomendas = encomendas.map((item) => item.uuid);
    const imagens = await qb<Imagem>('imagens')
      .whereIn('uuid_referencia', uuidEncomendas)
      .where('tabela_referencia', 'encomendas')
      .whereNull('deleted_at')
      .select('*');

    const imagensByEncomendaUuid = new Map<string, Imagem[]>();
    for (const imagem of imagens) {
      const lista = imagensByEncomendaUuid.get(imagem.uuid_referencia) ?? [];
      lista.push(imagem);
      imagensByEncomendaUuid.set(imagem.uuid_referencia, lista);
    }

    return encomendas.map((item) => ({
      ...item,
      entregue_para_uuid_usuario: item.entregue_para_uuid_usuario ?? null,
      entregador_externo_nome: item.entregador_externo_nome ?? null,
      entregador_externo_cpf: item.entregador_externo_cpf ?? null,
      condominio: condominiosByUuid.get(item.uuid_condominio) ?? null,
      unidade: unidadesByUuid.get(item.uuid_unidade) ?? null,
      usuario: usuariosByUuid.get(item.uuid_usuario) ?? null,
      recebido_por_usuario: item.recebido_por_uuid_usuario
        ? (usuariosByUuid.get(item.recebido_por_uuid_usuario) ?? null)
        : null,
      entregue_por_usuario: item.entregue_por_uuid_usuario
        ? (usuariosByUuid.get(item.entregue_por_uuid_usuario) ?? null)
        : null,
      entregue_para_usuario: item.entregue_para_uuid_usuario
        ? (usuariosByUuid.get(item.entregue_para_uuid_usuario) ?? null)
        : null,
      transportadora: item.uuid_transportadora
        ? (transportadorasByUuid.get(item.uuid_transportadora) ?? null)
        : null,
      imagens: imagensByEncomendaUuid.get(item.uuid) ?? [],
    }));
  }

  async findAll(
    user: JwtPayload,
    pagination: PaginationEncomendasDto,
  ): Promise<PaginatedResult<EncomendaResposta> | EncomendaResposta[]> {
    const isPaginated = Boolean(
      pagination.paginate || pagination.page !== undefined,
    );
    const { offset, limit, page } = this.resolvePagination(pagination);

    const { query } = await this.scopedListQuery(user);

    if (pagination.busca || pagination.status) {
      this.applyFilters(query, {
        busca: pagination.busca,
        status: pagination.status,
      });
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

    const encomendas = await query
      .select('*')
      .orderBy('created_at', 'desc')
      .offset(offset)
      .limit(limit);

    const data = await this.paraResposta(
      await this.enrichWithRelacionamentos(encomendas),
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
    filters: FilterEncomendasDto,
    user: JwtPayload,
  ): Promise<PaginatedResult<EncomendaResposta> | EncomendaResposta[]> {
    const isPaginated = Boolean(filters.paginate || filters.page !== undefined);
    const { offset, limit, page } = this.resolvePagination(filters);

    const { query } = await this.scopedListQuery(user);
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

    const encomendas = await query
      .select('*')
      .orderBy('created_at', 'desc')
      .offset(offset)
      .limit(limit);

    const data = await this.paraResposta(
      await this.enrichWithRelacionamentos(encomendas),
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

  async findPrevistas(user: JwtPayload): Promise<EncomendaResposta[]> {
    const { query } = await this.scopedQuery(user);
    const encomendas = await query
      .andWhere('status', EncomendaStatus.PREVISTA)
      .select('*')
      .orderBy('created_at', 'desc');

    return this.paraResposta(
      await this.enrichWithRelacionamentos(encomendas),
      user,
    );
  }

  async findAguardandoRetirada(user: JwtPayload): Promise<EncomendaResposta[]> {
    const { query } = await this.scopedListQuery(user);
    const encomendas = await query
      .andWhere('status', EncomendaStatus.AGUARDANDO_RETIRADA)
      .select('*')
      .orderBy('created_at', 'desc');

    return this.paraResposta(
      await this.enrichWithRelacionamentos(encomendas),
      user,
    );
  }

  async findOne(uuid: string, user: JwtPayload): Promise<EncomendaResposta> {
    const encomenda = await this.findActiveByUuid(uuid);
    await this.assertReadAccess(encomenda, user);
    const [encomendaComRelacionamentos] = await this.enrichWithRelacionamentos([
      encomenda,
    ]);
    return this.umaParaResposta(encomendaComRelacionamentos, user);
  }

  async generateQrCodeToken(
    uuid: string,
    user: JwtPayload,
  ): Promise<{ token: string }> {
    const encomenda = await this.findActiveByUuid(uuid);
    await this.assertQrCodeAccess(
      encomenda,
      user,
      'Você não tem permissão para fazer a retirada da encomenda',
    );

    const payload: QrCodeEncomendaPayload = {
      tipo: 'retirada',
      uuid_encomenda: encomenda.uuid,
      uuid_usuario: user.sub,
      uuid_condominio: encomenda.uuid_condominio,
    };

    const token = this.jwtService.sign(payload, {
      secret: this.getQrCodeSecret(),
      expiresIn: '12h',
    });

    return { token };
  }

  async generateQrCodeBatchToken(
    dto: GerarQrCodeLotesDto,
    user: JwtPayload,
  ): Promise<{ token: string }> {
    const uuids = Array.from(new Set(dto.uuids_encomendas ?? []));

    if (uuids.length === 0) {
      throw new BadRequestException(
        'O campo uuids_encomendas deve conter ao menos um UUID.',
      );
    }

    const encomendas = await this.knex<Encomenda>(TABLE)
      .whereIn('uuid', uuids)
      .whereNull('deleted_at');

    if (encomendas.length !== uuids.length) {
      const encontrados = new Set(encomendas.map((item) => item.uuid));
      const faltantes = uuids.filter((uuid) => !encontrados.has(uuid));
      throw new BadRequestException(
        `Encomendas inválidas para geração de QRCode: ${faltantes.join(', ')}`,
      );
    }

    for (const encomenda of encomendas) {
      await this.assertQrCodeAccess(
        encomenda,
        user,
        'Você não tem permissão para realizar a retirada de uma das encomendas selecionadas',
      );
    }

    const uuidCondominio = encomendas[0].uuid_condominio;
    const condominioValido = encomendas.every(
      (item) => item.uuid_condominio === uuidCondominio,
    );

    if (!condominioValido) {
      throw new BadRequestException(
        'Todas as encomendas devem pertencer ao mesmo condomínio para gerar QRCode em lote.',
      );
    }

    const payload: QrCodeEncomendaLotePayload = {
      tipo: 'retirada_lote',
      uuids_encomendas: uuids,
      uuid_usuario: user.sub,
      uuid_condominio: uuidCondominio,
    };

    const token = this.jwtService.sign(payload, {
      secret: this.getQrCodeSecret(),
      expiresIn: '12h',
    });

    return { token };
  }

  /**
   * Quem lê o QR de retirada (`admin` ou `portaria`) precisa ser do
   * condomínio da encomenda (403, sem nenhum dado dela); o `super` é global
   * (card #127). Mesma regra de leitura de `GET /encomendas/:id`.
   */
  private async assertLeitorDoQrCode(
    encomenda: Encomenda,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<void> {
    await this.acessoEncomenda.assertPodeLer(
      encomenda,
      user,
      trx,
      MENSAGEM_LEITURA_QRCODE_OUTRO_CONDOMINIO,
    );
  }

  async readQrCodeToken(
    dto: LerQrCodeEncomendaDto,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<EncomendaResposta | EncomendaResposta[]> {
    const qb = trx ?? this.knex;
    const payload = this.verifyQrCodeToken(dto.token);

    const condominio = await qb('condominios')
      .where({ uuid: payload.uuid_condominio })
      .whereNull('deleted_at')
      .first('uuid');

    if (!condominio) {
      throw new BadRequestException(
        'Token QRCode referencia um condomínio inválido.',
      );
    }

    const usuario = await this.findUsuarioAtivo(payload.uuid_usuario, trx);
    const usuarioEntreguePara = await qb<Usuario>('usuarios')
      .where({ uuid: payload.uuid_usuario })
      .whereNull('deleted_at')
      .select('uuid', 'uuid_condominio', 'nome', 'email', 'celular', 'perfil')
      .first();

    if (!usuarioEntreguePara) {
      throw new BadRequestException(
        'Token QRCode referencia um usuário inválido para o condomínio informado.',
      );
    }

    if (usuario.uuid_condominio !== payload.uuid_condominio) {
      throw new BadRequestException(
        'Token QRCode referencia um usuário inválido para o condomínio informado.',
      );
    }

    if (payload.tipo === 'retirada_lote') {
      const encomendas = await qb<Encomenda>(TABLE)
        .whereIn('uuid', payload.uuids_encomendas)
        .whereNull('deleted_at');

      if (encomendas.length !== payload.uuids_encomendas.length) {
        throw new BadRequestException(
          'Token QRCode referencia uma encomenda inválida.',
        );
      }

      for (const encomenda of encomendas) {
        if (encomenda.uuid_condominio !== payload.uuid_condominio) {
          throw new BadRequestException(
            'Token QRCode não corresponde ao condomínio da encomenda.',
          );
        }
      }

      // Na mesma posição do QR simples: logo depois da conferência de
      // condomínio do token. Todas são desse condomínio, então basta conferir
      // o leitor numa.
      await this.assertLeitorDoQrCode(encomendas[0], user, trx);

      for (const encomenda of encomendas) {
        const usuarioRelacionado = encomenda.uuid_usuario === usuario.uuid;
        const unidadeRelacionada =
          encomenda.restricao_retirada === EncomendaRestricaoRetirada.UNIDADE &&
          usuario.uuid_unidade === encomenda.uuid_unidade;

        if (!usuarioRelacionado && !unidadeRelacionada) {
          throw new BadRequestException(
            'Token QRCode referencia um usuário não vinculado à encomenda.',
          );
        }
      }

      const encomendasComRelacionamentos = await this.enrichWithRelacionamentos(
        encomendas,
        trx,
      );

      return this.paraResposta(
        encomendasComRelacionamentos.map((item) => ({
          ...item,
          entregue_para_uuid_usuario: payload.uuid_usuario,
          entregue_para_usuario: usuarioEntreguePara,
        })),
        user,
        trx,
      );
    }

    const encomenda = await qb<Encomenda>(TABLE)
      .where({ uuid: payload.uuid_encomenda })
      .whereNull('deleted_at')
      .first();

    if (!encomenda) {
      throw new BadRequestException(
        'Token QRCode referencia uma encomenda inválida.',
      );
    }

    if (encomenda.uuid_condominio !== payload.uuid_condominio) {
      throw new BadRequestException(
        'Token QRCode não corresponde ao condomínio da encomenda.',
      );
    }

    await this.assertLeitorDoQrCode(encomenda, user, trx);

    const usuarioRelacionado = encomenda.uuid_usuario === usuario.uuid;
    const unidadeRelacionada =
      encomenda.restricao_retirada === EncomendaRestricaoRetirada.UNIDADE &&
      usuario.uuid_unidade === encomenda.uuid_unidade;

    if (!usuarioRelacionado && !unidadeRelacionada) {
      throw new BadRequestException(
        'Token QRCode referencia um usuário não vinculado à encomenda.',
      );
    }

    const [encomendaComRelacionamentos] = await this.enrichWithRelacionamentos([
      encomenda,
    ]);

    return this.umaParaResposta(
      {
        ...encomendaComRelacionamentos,
        entregue_para_uuid_usuario: payload.uuid_usuario,
        entregue_para_usuario: usuarioEntreguePara,
      },
      user,
      trx,
    );
  }

  async create(
    dto: CreateEncomendaDto,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<Encomenda> {
    // Antes de qualquer validação e de qualquer escrita (Issue #169).
    this.assertPodeRegistrarEncomenda(user.perfil);

    const qb = trx ?? this.knex;
    const actor = await this.findUsuarioAtivo(user.sub, trx);
    // O perfil do cadastro também conta (ex.: promovido a super na sessão).
    this.assertPodeRegistrarEncomenda(actor.perfil);
    // A encomenda nasce no condomínio de quem registra.
    const uuidTransportadora = await this.validateTransportadora(
      dto.uuid_transportadora,
      actor.uuid_condominio,
      trx,
    );
    const now = new Date();

    let status =
      actor.perfil === Perfil.MORADOR
        ? EncomendaStatus.PREVISTA
        : EncomendaStatus.RECEBIDA;
    let recebidoEm: Date | null = null;
    let recebidoPorUuidUsuario: string | null = null;
    let entregueEm: Date | null = null;
    let entreguePorUuidUsuario: string | null = null;
    let entregueParaUuidUsuario: string | null = null;
    let uuidUsuarioEncomenda = actor.uuid;
    let uuidUnidadeEncomenda = actor.uuid_unidade;
    const restricaoRetirada =
      dto.restricao_retirada ?? EncomendaRestricaoRetirada.UNIDADE;

    if (actor.perfil === Perfil.MORADOR) {
      if (!dto.palavra_chave || dto.palavra_chave.trim().length === 0) {
        throw new BadRequestException(
          'O campo palavra_chave é obrigatório para usuários com perfil morador.',
        );
      }

      if (
        dto.recebido_por_uuid_usuario ||
        dto.entregue_por_uuid_usuario ||
        dto.entregue_para_uuid_usuario
      ) {
        throw new BadRequestException(
          'Usuários com perfil morador não podem informar recebimento ou entrega na criação da encomenda.',
        );
      }
    } else if (actor.perfil === Perfil.PORTARIA) {
      if (!dto.uuid_usuario) {
        throw new BadRequestException(
          'O campo uuid_usuario é obrigatório para usuários com perfil portaria.',
        );
      }

      if (!dto.recebido_por_uuid_usuario) {
        throw new BadRequestException(
          'O campo recebido_por_uuid_usuario é obrigatório para usuários com perfil portaria.',
        );
      }

      const usuarioDestino = await this.findUsuarioAtivo(dto.uuid_usuario, trx);
      this.assertUsuarioComAcessoAtivo(usuarioDestino, 'uuid_usuario');

      if (usuarioDestino.perfil !== Perfil.MORADOR) {
        throw new BadRequestException(
          'Usuários com perfil portaria só podem registrar recebimento para usuários com perfil morador.',
        );
      }

      if (
        !mesmoCondominio(usuarioDestino.uuid_condominio, actor.uuid_condominio)
      ) {
        throw new BadRequestException(
          'Usuário de destino deve pertencer ao mesmo condomínio da portaria autenticada.',
        );
      }

      if (dto.entregue_por_uuid_usuario || dto.entregue_para_uuid_usuario) {
        throw new BadRequestException(
          'Usuários com perfil portaria só podem criar encomendas com status recebida.',
        );
      }

      status = EncomendaStatus.RECEBIDA;
      uuidUsuarioEncomenda = usuarioDestino.uuid;
      uuidUnidadeEncomenda = usuarioDestino.uuid_unidade;
      recebidoEm = now;
      recebidoPorUuidUsuario = await this.validateUsuarioPortaria(
        dto.recebido_por_uuid_usuario,
        'recebido_por_uuid_usuario',
        actor.uuid_condominio,
        trx,
      );
    } else {
      if (!dto.recebido_por_uuid_usuario) {
        throw new BadRequestException(
          'O campo recebido_por_uuid_usuario é obrigatório para usuários com perfil super ou admin.',
        );
      }

      recebidoEm = now;
      recebidoPorUuidUsuario = await this.validateUsuarioPortaria(
        dto.recebido_por_uuid_usuario,
        'recebido_por_uuid_usuario',
        actor.uuid_condominio,
        trx,
      );

      if (dto.uuid_usuario) {
        const usuarioDestino = await this.findUsuarioAtivo(
          dto.uuid_usuario,
          trx,
        );
        this.assertUsuarioComAcessoAtivo(usuarioDestino, 'uuid_usuario');

        // A mesma regra da portaria (#125/#65): o destinatário é do
        // condomínio do autor, que é o gravado na encomenda.
        if (
          !mesmoCondominio(
            usuarioDestino.uuid_condominio,
            actor.uuid_condominio,
          )
        ) {
          throw new BadRequestException(
            'Usuário de destino deve pertencer ao mesmo condomínio do usuário autenticado.',
          );
        }

        uuidUsuarioEncomenda = usuarioDestino.uuid;
        uuidUnidadeEncomenda = usuarioDestino.uuid_unidade;
      }
    }

    if (dto.entregue_por_uuid_usuario) {
      if (actor.perfil === Perfil.MORADOR) {
        throw new BadRequestException(
          'Usuários com perfil morador não podem informar entrega na criação da encomenda.',
        );
      }

      if (!recebidoPorUuidUsuario) {
        throw new BadRequestException(
          'Não é possível informar entrega sem definir o recebimento da encomenda.',
        );
      }

      entregueEm = now;
      entreguePorUuidUsuario = await this.validateUsuarioPortaria(
        dto.entregue_por_uuid_usuario,
        'entregue_por_uuid_usuario',
        actor.uuid_condominio,
        trx,
      );
      entregueParaUuidUsuario = await this.validateEntregueParaUsuario(
        dto.entregue_para_uuid_usuario,
        {
          uuid_usuario: uuidUsuarioEncomenda,
          uuid_unidade: uuidUnidadeEncomenda,
          uuid_condominio: actor.uuid_condominio,
          restricao_retirada: restricaoRetirada,
        },
        trx,
      );
      status = EncomendaStatus.RETIRADA;
    } else if (dto.entregue_para_uuid_usuario) {
      throw new BadRequestException(
        'Não é possível informar entregue_para_uuid_usuario sem informar entregue_por_uuid_usuario.',
      );
    }

    const uuid = randomUUID();

    await qb<Encomenda>(TABLE).insert({
      uuid,
      uuid_condominio: actor.uuid_condominio,
      uuid_unidade: uuidUnidadeEncomenda,
      uuid_usuario: uuidUsuarioEncomenda,
      uuid_transportadora: uuidTransportadora,
      palavra_chave: dto.palavra_chave ?? null,
      descricao: dto.descricao ?? null,
      codigo_rastreamento: dto.codigo_rastreamento ?? null,
      restricao_retirada: restricaoRetirada,
      entregador_externo_nome: dto.entregador_externo_nome ?? null,
      entregador_externo_cpf: dto.entregador_externo_cpf ?? null,
      status,
      recebido_em: recebidoEm,
      recebido_por_uuid_usuario: recebidoPorUuidUsuario,
      entregue_em: entregueEm,
      entregue_por_uuid_usuario: entreguePorUuidUsuario,
      entregue_para_uuid_usuario: entregueParaUuidUsuario,
      created_by: user.email,
      updated_by: user.email,
    });

    if (dto.imagem_base64 && dto.imagem) {
      await this.imagensService.salvarDeBase64(
        {
          imagemBase64: dto.imagem_base64,
          metadados: dto.imagem,
          uuidReferencia: uuid,
          tabelaReferencia: TABLE,
          statusMomentoCaptura: EncomendaStatus.RECEBIDA,
          actorEmail: user.email,
          tipoImagem: 'comum',
        },
        trx,
      );
    }

    if (dto.imagem_dano_base64 && dto.imagem_dano) {
      await this.imagensService.salvarDeBase64(
        {
          imagemBase64: dto.imagem_dano_base64,
          metadados: dto.imagem_dano,
          uuidReferencia: uuid,
          tabelaReferencia: TABLE,
          statusMomentoCaptura: EncomendaStatus.RECEBIDA,
          actorEmail: user.email,
          tipoImagem: 'dano',
        },
        trx,
      );
    }

    await this.registerStatusEvent(
      {
        uuid_encomenda: uuid,
        uuid_usuario: uuidUsuarioEncomenda,
        status,
        acao: 'criada',
        actorEmail: user.email,
      },
      trx,
    );

    await this.registerStatusNotification(
      {
        uuid_encomenda: uuid,
        uuid_usuario: uuidUsuarioEncomenda,
        status,
        acao: 'criada',
        actorEmail: user.email,
        actorPerfil: actor.perfil,
      },
      trx,
    );

    if (status === EncomendaStatus.RECEBIDA) {
      const dataRegistroAguardandoRetirada = new Date(now.getTime() + 60_000);
      status = EncomendaStatus.AGUARDANDO_RETIRADA;

      await qb<Encomenda>(TABLE).where({ uuid }).update({
        status,
        updated_at: dataRegistroAguardandoRetirada,
        updated_by: user.email,
      });

      await this.registerStatusEvent(
        {
          uuid_encomenda: uuid,
          uuid_usuario: uuidUsuarioEncomenda,
          status,
          acao: 'atualizada',
          actorEmail: user.email,
          dataRegistro: dataRegistroAguardandoRetirada,
        },
        trx,
      );

      await this.registerStatusNotification(
        {
          uuid_encomenda: uuid,
          uuid_usuario: uuidUsuarioEncomenda,
          status,
          acao: 'atualizada',
          actorEmail: user.email,
          actorPerfil: actor.perfil,
          dataRegistro: dataRegistroAguardandoRetirada,
        },
        trx,
      );
    }

    return this.gravadaParaResposta(uuid, user, trx);
  }

  async update(
    uuid: string,
    dto: UpdateEncomendaDto,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<Encomenda> {
    const qb = trx ?? this.knex;
    const encomenda = await this.findActiveByUuid(uuid, trx);
    await this.assertWriteAccess(encomenda, user, trx);

    const uuidTransportadora =
      dto.uuid_transportadora === undefined
        ? undefined
        : await this.validateTransportadora(
            dto.uuid_transportadora,
            encomenda.uuid_condominio,
            trx,
          );

    await qb<Encomenda>(TABLE)
      .where({ uuid })
      .update({
        ...(dto.uuid_transportadora !== undefined && {
          uuid_transportadora: uuidTransportadora,
        }),
        ...(dto.palavra_chave !== undefined && {
          palavra_chave: dto.palavra_chave,
        }),
        ...(dto.descricao !== undefined && { descricao: dto.descricao }),
        ...(dto.codigo_rastreamento !== undefined && {
          codigo_rastreamento: dto.codigo_rastreamento,
        }),
        ...(dto.restricao_retirada !== undefined && {
          restricao_retirada:
            dto.restricao_retirada ?? EncomendaRestricaoRetirada.UNIDADE,
        }),
        ...(dto.entregador_externo_nome !== undefined && {
          entregador_externo_nome: dto.entregador_externo_nome,
        }),
        ...(dto.entregador_externo_cpf !== undefined && {
          entregador_externo_cpf: dto.entregador_externo_cpf,
        }),
        updated_at: new Date(),
        updated_by: user.email,
      });

    return this.gravadaParaResposta(uuid, user, trx);
  }

  async updateStatus(
    uuid: string,
    dto: UpdateEncomendaStatusDto,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<Encomenda> {
    const qb = trx ?? this.knex;
    const encomenda = await this.findActiveByUuid(uuid, trx);
    await this.assertWriteAccess(encomenda, user, trx);
    const usuarioEncomenda = encomenda.uuid_usuario;
    const justificativa = dto.justificativa?.trim();

    if (
      dto.status !== EncomendaStatus.RETIRADA &&
      dto.entregue_para_uuid_usuario !== undefined
    ) {
      throw new BadRequestException(
        'O campo entregue_para_uuid_usuario só pode ser informado quando o status for retirada.',
      );
    }

    if (dto.status === EncomendaStatus.RECEBIDA) {
      if (encomenda.status !== EncomendaStatus.PREVISTA) {
        throw new BadRequestException(
          'A encomenda só pode ser marcada como recebida quando estiver com status prevista.',
        );
      }

      const now = new Date();
      const recebidoPorUuidUsuario = dto.recebido_por_uuid_usuario
        ? await this.validateUsuarioPortaria(
            dto.recebido_por_uuid_usuario,
            'recebido_por_uuid_usuario',
            encomenda.uuid_condominio,
            trx,
          )
        : user.sub;

      await qb<Encomenda>(TABLE)
        .where({ uuid })
        .update({
          status: EncomendaStatus.RECEBIDA,
          recebido_em: now,
          recebido_por_uuid_usuario: recebidoPorUuidUsuario,
          ...(dto.entregador_externo_nome !== undefined && {
            entregador_externo_nome: dto.entregador_externo_nome,
          }),
          ...(dto.entregador_externo_cpf !== undefined && {
            entregador_externo_cpf: dto.entregador_externo_cpf,
          }),
          updated_at: now,
          updated_by: user.email,
        });

      if (dto.imagem_base64 && dto.imagem) {
        await this.imagensService.salvarDeBase64(
          {
            imagemBase64: dto.imagem_base64,
            metadados: dto.imagem,
            uuidReferencia: uuid,
            tabelaReferencia: TABLE,
            statusMomentoCaptura: EncomendaStatus.RECEBIDA,
            actorEmail: user.email,
            tipoImagem: 'comum',
          },
          trx,
        );
      }

      if (dto.imagem_dano_base64 && dto.imagem_dano) {
        await this.imagensService.salvarDeBase64(
          {
            imagemBase64: dto.imagem_dano_base64,
            metadados: dto.imagem_dano,
            uuidReferencia: uuid,
            tabelaReferencia: TABLE,
            statusMomentoCaptura: EncomendaStatus.RECEBIDA,
            actorEmail: user.email,
            tipoImagem: 'dano',
          },
          trx,
        );
      }

      await this.registerStatusEvent(
        {
          uuid_encomenda: uuid,
          uuid_usuario: usuarioEncomenda,
          status: EncomendaStatus.RECEBIDA,
          acao: 'atualizada',
          actorEmail: user.email,
          justificativa,
        },
        trx,
      );

      await this.registerStatusNotification(
        {
          uuid_encomenda: uuid,
          uuid_usuario: usuarioEncomenda,
          status: EncomendaStatus.RECEBIDA,
          acao: 'atualizada',
          actorEmail: user.email,
          actorPerfil: user.perfil,
        },
        trx,
      );

      const dataRegistroAguardandoRetirada = new Date(now.getTime() + 60_000);

      await qb<Encomenda>(TABLE).where({ uuid }).update({
        status: EncomendaStatus.AGUARDANDO_RETIRADA,
        updated_at: dataRegistroAguardandoRetirada,
        updated_by: user.email,
      });

      await this.registerStatusEvent(
        {
          uuid_encomenda: uuid,
          uuid_usuario: usuarioEncomenda,
          status: EncomendaStatus.AGUARDANDO_RETIRADA,
          acao: 'atualizada',
          actorEmail: user.email,
          dataRegistro: dataRegistroAguardandoRetirada,
          justificativa,
        },
        trx,
      );

      await this.registerStatusNotification(
        {
          uuid_encomenda: uuid,
          uuid_usuario: usuarioEncomenda,
          status: EncomendaStatus.AGUARDANDO_RETIRADA,
          acao: 'atualizada',
          actorEmail: user.email,
          actorPerfil: user.perfil,
          dataRegistro: dataRegistroAguardandoRetirada,
        },
        trx,
      );

      return this.gravadaParaResposta(uuid, user, trx);
    }

    if (dto.status === EncomendaStatus.RETIRADA) {
      if (encomenda.status !== EncomendaStatus.AGUARDANDO_RETIRADA) {
        throw new BadRequestException(
          'A encomenda só pode ser marcada como retirada quando estiver com status aguardando retirada.',
        );
      }

      if (!dto.entregue_para_uuid_usuario) {
        throw new BadRequestException(
          'O campo entregue_para_uuid_usuario é obrigatório para retirada da encomenda.',
        );
      }

      const entregueParaUuidUsuario = await this.validateEntregueParaUsuario(
        dto.entregue_para_uuid_usuario,
        {
          uuid_usuario: encomenda.uuid_usuario,
          uuid_unidade: encomenda.uuid_unidade,
          uuid_condominio: encomenda.uuid_condominio,
          restricao_retirada: encomenda.restricao_retirada,
        },
        trx,
      );

      await qb<Encomenda>(TABLE).where({ uuid }).update({
        status: dto.status,
        entregue_em: new Date(),
        entregue_por_uuid_usuario: user.sub,
        entregue_para_uuid_usuario: entregueParaUuidUsuario,
        updated_at: new Date(),
        updated_by: user.email,
      });

      if (dto.imagem_base64 && dto.imagem) {
        await this.imagensService.salvarDeBase64(
          {
            imagemBase64: dto.imagem_base64,
            metadados: dto.imagem,
            uuidReferencia: uuid,
            tabelaReferencia: TABLE,
            statusMomentoCaptura: EncomendaStatus.RETIRADA,
            actorEmail: user.email,
            tipoImagem: 'comum',
          },
          trx,
        );
      }

      if (dto.imagem_dano_base64 && dto.imagem_dano) {
        await this.imagensService.salvarDeBase64(
          {
            imagemBase64: dto.imagem_dano_base64,
            metadados: dto.imagem_dano,
            uuidReferencia: uuid,
            tabelaReferencia: TABLE,
            statusMomentoCaptura: EncomendaStatus.RETIRADA,
            actorEmail: user.email,
            tipoImagem: 'dano',
          },
          trx,
        );
      }
    } else {
      await qb<Encomenda>(TABLE).where({ uuid }).update({
        status: dto.status,
        updated_at: new Date(),
        updated_by: user.email,
      });
    }

    await this.registerStatusEvent(
      {
        uuid_encomenda: uuid,
        uuid_usuario: usuarioEncomenda,
        status: dto.status,
        acao: 'atualizada',
        actorEmail: user.email,
        justificativa,
      },
      trx,
    );

    await this.registerStatusNotification(
      {
        uuid_encomenda: uuid,
        uuid_usuario: usuarioEncomenda,
        status: dto.status,
        acao: 'atualizada',
        actorEmail: user.email,
        actorPerfil: user.perfil,
      },
      trx,
    );

    return this.gravadaParaResposta(uuid, user, trx);
  }

  async baixaAdministrativa(
    uuid: string,
    dto: BaixaAdministrativaEncomendaDto,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<Encomenda> {
    const qb = trx ?? this.knex;
    const encomenda = await this.findActiveByUuid(uuid, trx);
    await this.assertWriteAccess(encomenda, user, trx);
    const justificativa = dto.justificativa.trim();
    const statusOrigemPermitidos = [
      EncomendaStatus.PREVISTA,
      EncomendaStatus.RECEBIDA,
      EncomendaStatus.AGUARDANDO_RETIRADA,
    ];

    if (!justificativa) {
      throw new BadRequestException(
        'O campo justificativa é obrigatório para baixa administrativa de encomenda.',
      );
    }

    if (!statusOrigemPermitidos.includes(encomenda.status)) {
      throw new BadRequestException(
        'A baixa administrativa só pode ser aplicada para encomendas com status prevista, recebida ou aguardando retirada.',
      );
    }

    const now = new Date();

    if (dto.status === EncomendaStatus.RETIRADA) {
      if (!dto.entregue_em) {
        throw new BadRequestException(
          'O campo entregue_em é obrigatório para baixa administrativa com status retirada.',
        );
      }

      if (new Date(dto.entregue_em).getTime() > now.getTime()) {
        throw new BadRequestException(
          'O campo entregue_em não pode ser uma data futura.',
        );
      }
    } else if (dto.entregue_em) {
      throw new BadRequestException(
        'O campo entregue_em só pode ser informado para baixa administrativa com status retirada.',
      );
    }

    const payloadAtualizacao: Partial<Encomenda> = {
      status: dto.status,
      justificativa_baixa_administrativa: justificativa,
      baixa_administrativa_em: now,
      updated_at: now,
      updated_by: user.email,
    };

    if (dto.status === EncomendaStatus.RETIRADA) {
      payloadAtualizacao.entregue_em = new Date(dto.entregue_em as string);
      payloadAtualizacao.entregue_por_uuid_usuario = user.sub;
      payloadAtualizacao.entregue_para_uuid_usuario = encomenda.uuid_usuario;
    }

    await qb<Encomenda>(TABLE).where({ uuid }).update(payloadAtualizacao);

    await this.registerStatusEvent(
      {
        uuid_encomenda: uuid,
        uuid_usuario: encomenda.uuid_usuario,
        status: dto.status,
        acao: 'atualizada',
        actorEmail: user.email,
        justificativa,
      },
      trx,
    );

    await this.registerStatusNotification(
      {
        uuid_encomenda: uuid,
        uuid_usuario: encomenda.uuid_usuario,
        status: dto.status,
        acao: 'atualizada',
        actorEmail: user.email,
        actorPerfil: user.perfil,
      },
      trx,
    );

    return this.gravadaParaResposta(uuid, user, trx);
  }

  async restore(
    uuid: string,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<Encomenda> {
    const qb = trx ?? this.knex;
    const encomenda = await qb<Encomenda>(TABLE)
      .where({ uuid })
      .whereNotNull('deleted_at')
      .first();

    if (!encomenda) {
      throw new NotFoundException(
        `Encomenda com uuid ${uuid} não encontrada para restauração.`,
      );
    }

    await this.assertWriteAccess(encomenda, user, trx);

    await qb<Encomenda>(TABLE).where({ uuid }).update({
      deleted_at: null,
      deleted_by: null,
      updated_at: new Date(),
      updated_by: user.email,
    });

    return this.gravadaParaResposta(uuid, user, trx);
  }

  async remove(
    uuid: string,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<void> {
    const qb = trx ?? this.knex;
    const encomenda = await this.findActiveByUuid(uuid, trx);
    await this.assertWriteAccess(encomenda, user, trx);

    if (user.perfil === Perfil.PORTARIA) {
      if (
        encomenda.recebido_por_uuid_usuario !== user.sub &&
        encomenda.created_by !== user.email
      ) {
        throw new ForbiddenException(
          'Você só pode excluir encomendas que foram registradas por você.',
        );
      }

      if (
        encomenda.status === EncomendaStatus.RETIRADA ||
        encomenda.entregue_em
      ) {
        throw new BadRequestException(
          'Esta encomenda já foi retirada por um morador e não pode ser excluída.',
        );
      }

      if (
        encomenda.justificativa_baixa_administrativa &&
        encomenda.justificativa_baixa_administrativa.trim().length > 0
      ) {
        throw new BadRequestException(
          'Esta encomenda sofreu baixa administrativa e não pode ser excluída.',
        );
      }
    }

    await qb<Encomenda>(TABLE).where({ uuid }).update({
      deleted_at: new Date(),
      deleted_by: user.email,
      updated_at: new Date(),
      updated_by: user.email,
    });
  }

  async hardRemove(uuid: string, trx?: Knex.Transaction): Promise<void> {
    const qb = trx ?? this.knex;
    const encomenda = await qb<Encomenda>(TABLE).where({ uuid }).first();

    if (!encomenda) {
      throw new NotFoundException(`Encomenda com uuid ${uuid} não encontrada.`);
    }

    await qb('encomendas_eventos').where({ uuid_encomenda: uuid }).delete();
    await qb('notificacoes').where({ uuid_encomenda: uuid }).delete();
    await qb<Encomenda>(TABLE).where({ uuid }).delete();
  }
}
