import { randomUUID } from 'crypto';
import {
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { Knex } from 'knex';
import twilio, { Twilio } from 'twilio';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { PrivacidadeRespostaService } from '../common/privacidade/privacidade-resposta.service';
import { AcessoCondominioService } from '../common/tenant/acesso-condominio.service';
import { EscopoCondominioService } from '../common/tenant/escopo-condominio.service';
import { KNEX_CONNECTION } from '../database/database.constants';
import { EncomendaStatus } from '../encomendas/enums/encomenda-status.enum';
import { PushService } from '../push/push.service';
import { Perfil } from '../usuarios/enums/perfil.enum';
import { FilterNotificacoesDto } from './dto/filter-notificacoes.dto';
import { PaginationNotificacoesDto } from './dto/pagination-notificacoes.dto';
import { TipoNotificacao } from './enums/tipo-notificacao.enum';
import { Notificacao } from './interfaces/notificacao.interface';

const TABLE = 'notificacoes';
const DEFAULT_LIMIT = 50;
const DEFAULT_PAGE = 1;

const MENSAGEM_ALTERACAO_NOTIFICACAO =
  'Seu perfil não possui permissão para modificar esta notificação.';

interface NotificationInsertInput {
  uuid_usuario: string;
  uuid_encomenda: string | null;
  tipo: TipoNotificacao;
  titulo: string;
  mensagem: string;
  canal: string;
  enviado_em: Date | null;
}

@Injectable()
export class NotificacoesService {
  private readonly logger = new Logger(NotificacoesService.name);
  private readonly twilioClient: Twilio | null;

  constructor(
    @Inject(KNEX_CONNECTION) private readonly knex: Knex,
    private readonly configService: ConfigService,
    private readonly pushService: PushService,
    private readonly acessoCondominio: AcessoCondominioService,
    private readonly escopoCondominio: EscopoCondominioService,
    // A notificação gravada pelo `super` sai como "plataforma" para quem não
    // é `super` (spec `privacidade-dados-em-respostas`, card #239).
    private readonly privacidade: PrivacidadeRespostaService,
  ) {
    const accountSid = this.configService.get<string>('TWILIO_ACCOUNT_SID');
    const authToken = this.configService.get<string>('TWILIO_AUTH_TOKEN');

    this.twilioClient =
      accountSid && authToken ? twilio(accountSid, authToken) : null;
  }

  private schedulePushAfterCommit(
    trx: Knex.Transaction,
    factory: () => Promise<void>,
  ): void {
    const promise = (trx as { executionPromise?: Promise<unknown> })
      .executionPromise;

    if (promise) {
      promise
        .then(() => factory())
        .catch((error) => {
          this.logger.warn(
            `Push pós-commit ignorado por falha na transação: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        });
      return;
    }

    setImmediate(() => {
      factory().catch((error) => {
        this.logger.warn(
          `Push pós-commit (setImmediate) falhou: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
    });
  }

  private formatarCelularE164(celular: string): string | null {
    const digits = celular.replace(/\D/g, '');

    if (digits.length === 13 && digits.startsWith('55')) {
      return `+${digits}`;
    }

    if (digits.length === 11) {
      return `+55${digits}`;
    }

    return null;
  }

  private resolverDestinoWhatsApp(celular: string): string | null {
    const env = this.configService.get<string>('APP_ENV', 'development');

    if (env === 'development') {
      return '+556892810889';
    }

    return this.formatarCelularE164(celular);
  }

  private async enviarWhatsAppAguardandoRetiradaEmTrx(
    params: { uuid_usuario: string; uuid_encomenda: string },
    trx: Knex.Transaction,
  ): Promise<void> {
    if (!this.twilioClient) {
      return;
    }

    const usuario = await trx('usuarios')
      .where({ uuid: params.uuid_usuario })
      .whereNull('deleted_at')
      .first('nome', 'celular');

    if (!usuario?.celular) {
      return;
    }

    const destino = this.resolverDestinoWhatsApp(usuario.celular as string);
    if (!destino) {
      this.logger.warn(
        `Celular inválido para envio de WhatsApp (usuario: ${params.uuid_usuario}).`,
      );
      return;
    }

    const from = this.configService.get<string>(
      'TWILIO_WHATSAPP_FROM',
      'whatsapp:+14155238886',
    );
    const statusCallback = this.configService.get<string>(
      'TWILIO_WHATSAPP_STATUS_CALLBACK_URL',
    );

    const payload: {
      from: string;
      to: string;
      body: string;
      statusCallback?: string;
    } = {
      from,
      to: `whatsapp:${destino}`,
      body: `
      Encomendas RV
      Olá ${usuario.nome}, 
      Sua encomenda #${params.uuid_encomenda.slice(-5)} está aguardando retirada na portaria.
      `,
    };

    // Ready for future webhook tracking of message lifecycle.
    if (statusCallback) {
      payload.statusCallback = statusCallback;
    }

    try {
      const a = await this.twilioClient.messages.create(payload);
      this.logger.debug(
        `WhatsApp enviado para ${destino} (SID: ${a.sid}) sobre encomenda ${params.uuid_encomenda}.`,
      );
      console.log(a);
    } catch (error) {
      this.logger.error(
        `Falha no envio de WhatsApp para encomenda ${params.uuid_encomenda}.`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  private scopedQuery(user: JwtPayload, trx?: Knex.Transaction) {
    const qb = (trx ?? this.knex)<Notificacao>(TABLE).whereNull('deleted_at');

    if (
      user.perfil === Perfil.ADMIN ||
      user.perfil === Perfil.PORTARIA ||
      user.perfil === Perfil.MORADOR
    ) {
      qb.andWhere('uuid_usuario', user.sub);
    }

    return qb;
  }

  private resolvePagination(pagination: PaginationNotificacoesDto): {
    offset: number;
    limit: number;
  } {
    const page = pagination.page ?? DEFAULT_PAGE;
    const limit = pagination.limit ?? DEFAULT_LIMIT;
    const offset = (page - 1) * limit;

    return { offset, limit };
  }

  private assertReadAccess(notificacao: Notificacao, user: JwtPayload): void {
    if (
      (user.perfil === Perfil.ADMIN ||
        user.perfil === Perfil.PORTARIA ||
        user.perfil === Perfil.MORADOR) &&
      notificacao.uuid_usuario !== user.sub
    ) {
      throw new ForbiddenException(
        'Seu perfil não possui permissão para acessar esta notificação.',
      );
    }
  }

  private assertWriteAccess(notificacao: Notificacao, user: JwtPayload): void {
    if (
      (user.perfil === Perfil.ADMIN ||
        user.perfil === Perfil.PORTARIA ||
        user.perfil === Perfil.MORADOR) &&
      notificacao.uuid_usuario !== user.sub
    ) {
      throw new ForbiddenException(MENSAGEM_ALTERACAO_NOTIFICACAO);
    }
  }

  /**
   * Restauração (spec `isolamento-multitenant-notificacoes`, card #208): o
   * admin só restaura notificação de usuário do próprio condomínio, e o admin
   * sem condomínio, nenhuma. O `super` restaura qualquer uma. Notificação cujo
   * dono não existe mais só o `super` restaura.
   */
  private async assertPodeRestaurar(
    notificacao: Notificacao,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<void> {
    const escopo = await this.escopoCondominio.resolver(user, trx);

    if (escopo === null) {
      return;
    }

    const dono = await (trx ?? this.knex)('usuarios')
      .where({ uuid: notificacao.uuid_usuario })
      .first<{ uuid_condominio: string | null } | undefined>('uuid_condominio');

    this.escopoCondominio.assertMesmoCondominio(
      escopo,
      dono?.uuid_condominio ?? null,
      MENSAGEM_ALTERACAO_NOTIFICACAO,
    );
  }

  private async findActiveByUuid(
    uuid: string,
    trx?: Knex.Transaction,
  ): Promise<Notificacao> {
    const qb = trx ?? this.knex;
    const notificacao = await qb<Notificacao>(TABLE)
      .where({ uuid })
      .whereNull('deleted_at')
      .first();

    if (!notificacao) {
      throw new NotFoundException(
        `Notificação com uuid ${uuid} não encontrada.`,
      );
    }

    return notificacao;
  }

  private applyFilters(
    query: Knex.QueryBuilder<Notificacao, Notificacao[]>,
    filters: FilterNotificacoesDto,
  ): void {
    if (filters.uuid) {
      query.andWhere('uuid', filters.uuid);
    }

    if (filters.uuid_usuario) {
      query.andWhere('uuid_usuario', filters.uuid_usuario);
    }

    if (filters.uuid_encomenda) {
      query.andWhere('uuid_encomenda', filters.uuid_encomenda);
    }

    if (filters.tipo) {
      query.andWhere('tipo', filters.tipo);
    }

    if (filters.titulo) {
      query.andWhere('titulo', 'like', `%${filters.titulo}%`);
    }

    if (filters.mensagem) {
      query.andWhere('mensagem', 'like', `%${filters.mensagem}%`);
    }

    if (filters.canal) {
      query.andWhere('canal', filters.canal);
    }

    if (filters.enviado_em_inicial) {
      query.andWhere('enviado_em', '>=', new Date(filters.enviado_em_inicial));
    }

    if (filters.enviado_em_final) {
      query.andWhere('enviado_em', '<=', new Date(filters.enviado_em_final));
    }

    if (filters.lido_em_inicial) {
      query.andWhere('lido_em', '>=', new Date(filters.lido_em_inicial));
    }

    if (filters.lido_em_final) {
      query.andWhere('lido_em', '<=', new Date(filters.lido_em_final));
    }
  }

  /**
   * Destinatários dos avisos automáticos (spec
   * `isolamento-multitenant-notificacoes`, card #208): usuários do perfil com
   * acesso ativo (não excluídos e aprovados) do condomínio do fato. Sem
   * condomínio, ninguém recebe (falha fechada).
   */
  private async funcionariosAtivosDoCondominio(
    perfil: Perfil.ADMIN | Perfil.PORTARIA,
    uuidCondominio: string | null | undefined,
    trx: Knex.Transaction,
  ): Promise<string[]> {
    if (!uuidCondominio) {
      return [];
    }

    const funcionarios = await trx('usuarios')
      .where({ perfil, uuid_condominio: uuidCondominio })
      .whereNull('deleted_at')
      .whereNotNull('aproved_at')
      .select<{ uuid: string }[]>('uuid');

    return funcionarios.map((funcionario) => funcionario.uuid);
  }

  private async insertManyInTrx(
    rows: NotificationInsertInput[],
    actorEmail: string,
    trx: Knex.Transaction,
    dataRegistro?: Date,
  ): Promise<void> {
    if (rows.length === 0) {
      return;
    }

    const timestamp = dataRegistro ?? new Date();

    await trx<Notificacao>(TABLE).insert(
      rows.map((row) => ({
        uuid: randomUUID(),
        uuid_usuario: row.uuid_usuario,
        uuid_encomenda: row.uuid_encomenda,
        tipo: row.tipo,
        titulo: row.titulo,
        mensagem: row.mensagem,
        canal: row.canal,
        enviado_em: row.enviado_em,
        created_at: timestamp,
        created_by: actorEmail,
        updated_at: timestamp,
        updated_by: actorEmail,
      })),
    );
  }

  /**
   * Alerta avulso para um usuário (tipo `ALERTA_SISTEMA`, sem encomenda),
   * gravado na transação de quem chama: some junto se ela for desfeita
   * (change `reservas-de-espacos`, design D6). O push fica com quem chama.
   */
  async registrarAlertaEmTrx(
    params: {
      uuid_usuario: string;
      titulo: string;
      mensagem: string;
      actorEmail: string;
    },
    trx: Knex.Transaction,
  ): Promise<void> {
    await this.insertManyInTrx(
      [
        {
          uuid_usuario: params.uuid_usuario,
          uuid_encomenda: null,
          tipo: TipoNotificacao.ALERTA_SISTEMA,
          titulo: params.titulo,
          mensagem: params.mensagem,
          canal: 'app',
          enviado_em: new Date(),
        },
      ],
      params.actorEmail,
      trx,
    );
  }

  async registrarNotificacoesMovimentacaoEncomendaEmTrx(
    params: {
      acao: 'criada' | 'atualizada';
      status: EncomendaStatus;
      uuid_encomenda: string;
      uuid_usuario: string;
      actorEmail: string;
      actorPerfil: Perfil;
      dataRegistro?: Date;
    },
    trx: Knex.Transaction,
  ): Promise<void> {
    const now = params.dataRegistro ?? new Date();

    if (
      params.acao === 'criada' &&
      params.status === EncomendaStatus.PREVISTA &&
      [Perfil.SUPER, Perfil.ADMIN, Perfil.MORADOR].includes(params.actorPerfil)
    ) {
      // Só as portarias do condomínio da encomenda (#66), lido da própria
      // encomenda, que acabou de ser gravada nesta transação.
      const encomenda = await trx('encomendas')
        .where({ uuid: params.uuid_encomenda })
        .first<
          { uuid_condominio: string | null } | undefined
        >('uuid_condominio');
      const portarias = await this.funcionariosAtivosDoCondominio(
        Perfil.PORTARIA,
        encomenda?.uuid_condominio,
        trx,
      );

      await this.insertManyInTrx(
        portarias.map((uuidPortaria) => ({
          uuid_usuario: uuidPortaria,
          uuid_encomenda: params.uuid_encomenda,
          tipo: TipoNotificacao.ALERTA_SISTEMA,
          titulo: 'Nova encomenda prevista',
          mensagem: `Uma encomenda #${params.uuid_encomenda.slice(-5)} foi cadastrada com status prevista e requer acompanhamento da portaria.`,
          canal: 'app',
          enviado_em: now,
        })),
        params.actorEmail,
        trx,
        now,
      );

      return;
    }

    if (
      params.acao === 'criada' &&
      params.status === EncomendaStatus.RECEBIDA &&
      [Perfil.SUPER, Perfil.ADMIN, Perfil.PORTARIA].includes(params.actorPerfil)
    ) {
      await this.insertManyInTrx(
        [
          {
            uuid_usuario: params.uuid_usuario,
            uuid_encomenda: params.uuid_encomenda,
            tipo: TipoNotificacao.ENCOMENDA_RECEBIDA,
            titulo: 'Encomenda recebida',
            mensagem: `Sua encomenda #${params.uuid_encomenda.slice(-5)} foi recebida pela portaria.`,
            canal: 'app',
            enviado_em: now,
          },
        ],
        params.actorEmail,
        trx,
        now,
      );

      this.schedulePushAfterCommit(trx, () =>
        this.pushService.sendToUser(params.uuid_usuario, {
          title: 'Encomenda recebida',
          body: `Sua encomenda #${params.uuid_encomenda.slice(-5)} foi recebida pela portaria.`,
          data: {
            tipo: TipoNotificacao.ENCOMENDA_RECEBIDA,
            uuid_encomenda: params.uuid_encomenda,
            deep_link: '/app/encomendas/minhas',
          },
        }),
      );

      return;
    }

    if (
      params.acao === 'atualizada' &&
      params.status === EncomendaStatus.AGUARDANDO_RETIRADA &&
      [Perfil.SUPER, Perfil.ADMIN, Perfil.PORTARIA].includes(params.actorPerfil)
    ) {
      await this.insertManyInTrx(
        [
          {
            uuid_usuario: params.uuid_usuario,
            uuid_encomenda: params.uuid_encomenda,
            tipo: TipoNotificacao.ENCOMENDA_LEMBRETE,
            titulo: 'Encomenda aguardando retirada',
            mensagem: `Sua encomenda #${params.uuid_encomenda.slice(-5)} está aguardando retirada na portaria do condomínio.`,
            canal: 'app',
            enviado_em: now,
          },
        ],
        params.actorEmail,
        trx,
        now,
      );

      this.schedulePushAfterCommit(trx, () =>
        this.pushService.sendToUser(params.uuid_usuario, {
          title: 'Encomenda aguardando retirada',
          body: `Sua encomenda #${params.uuid_encomenda.slice(-5)} está aguardando retirada na portaria.`,
          data: {
            tipo: TipoNotificacao.ENCOMENDA_LEMBRETE,
            uuid_encomenda: params.uuid_encomenda,
            deep_link: '/app/encomendas/minhas',
          },
        }),
      );

      // await this.enviarWhatsAppAguardandoRetiradaEmTrx(
      //   {
      //     uuid_usuario: params.uuid_usuario,
      //     uuid_encomenda: params.uuid_encomenda,
      //   },
      //   trx,
      // );

      return;
    }

    if (
      params.acao === 'atualizada' &&
      params.status === EncomendaStatus.RETIRADA &&
      [Perfil.SUPER, Perfil.ADMIN, Perfil.PORTARIA].includes(params.actorPerfil)
    ) {
      await this.insertManyInTrx(
        [
          {
            uuid_usuario: params.uuid_usuario,
            uuid_encomenda: params.uuid_encomenda,
            tipo: TipoNotificacao.ENCOMENDA_ENTREGUE,
            titulo: 'Encomenda retirada',
            mensagem: `Sua encomenda #${params.uuid_encomenda.slice(-5)} foi retirada.`,
            canal: 'app',
            enviado_em: now,
          },
        ],
        params.actorEmail,
        trx,
        now,
      );

      return;
    }

    if (
      params.acao === 'atualizada' &&
      params.status === EncomendaStatus.CANCELADA
    ) {
      await this.insertManyInTrx(
        [
          {
            uuid_usuario: params.uuid_usuario,
            uuid_encomenda: params.uuid_encomenda,
            tipo: TipoNotificacao.ALERTA_SISTEMA,
            titulo: 'Encomenda cancelada',
            mensagem: `Sua encomenda #${params.uuid_encomenda.slice(-5)} foi cancelada.`,
            canal: 'app',
            enviado_em: now,
          },
        ],
        params.actorEmail,
        trx,
        now,
      );
    }
  }

  /**
   * Aviso de novo morador aguardando liberação, só para os admins ativos do
   * condomínio dele (#164). O `super` não recebe, como antes.
   */
  async registrarNotificacoesNovoMoradorEmTrx(
    params: {
      uuid_usuario_novo: string;
      nome_usuario_novo: string;
      /** Condomínio do novo morador, como gravado no cadastro. */
      uuid_condominio: string | null;
      actorEmail: string;
    },
    trx: Knex.Transaction,
  ): Promise<void> {
    const admins = await this.funcionariosAtivosDoCondominio(
      Perfil.ADMIN,
      params.uuid_condominio,
      trx,
    );

    await this.insertManyInTrx(
      admins.map((uuidAdmin) => ({
        uuid_usuario: uuidAdmin,
        uuid_encomenda: null,
        tipo: TipoNotificacao.ALERTA_SISTEMA,
        titulo: 'Novo morador aguardando liberação',
        mensagem: `O usuário ${params.nome_usuario_novo} (uuid: ${params.uuid_usuario_novo}) se cadastrou e aguarda liberação de acesso.`,
        canal: 'app',
        enviado_em: new Date(),
      })),
      params.actorEmail,
      trx,
    );
  }

  /**
   * Lembrete diário das encomendas aguardando retirada. Só de condomínio
   * ativo e não excluído (spec `bloqueio-condominio-inativo`, card #192):
   * condomínio suspenso ou excluído não recebe notificação nem push. As
   * encomendas sem condomínio continuam incluídas, como antes (#169).
   */
  @Cron('0 0 * * *')
  async criarLembretesDiariosPendenciasRetirada(): Promise<void> {
    const encomendasPendentes = await this.knex.transaction(async (trx) => {
      const pendentes = await this.acessoCondominio
        .restringirACondominiosLiberados(
          trx('encomendas as e')
            .where('e.status', EncomendaStatus.AGUARDANDO_RETIRADA)
            .whereNull('e.deleted_at'),
          'e.uuid_condominio',
        )
        .select<
          { uuid: string; uuid_usuario: string }[]
        >('e.uuid', 'e.uuid_usuario');

      await this.insertManyInTrx(
        pendentes.map((encomenda) => ({
          uuid_usuario: encomenda.uuid_usuario,
          uuid_encomenda: encomenda.uuid,
          tipo: TipoNotificacao.ENCOMENDA_LEMBRETE,
          titulo: 'Lembrete diário de retirada',
          mensagem: `Sua encomenda #${encomenda.uuid.slice(-5)} está aguardando retirada. Compareça à portaria para recebimento.`,
          canal: 'app',
          enviado_em: new Date(),
        })),
        'system@cron',
        trx,
      );

      return pendentes;
    });

    if (encomendasPendentes.length === 0) {
      return;
    }

    const uuidsUsuarios = Array.from(
      new Set(encomendasPendentes.map((e) => e.uuid_usuario)),
    );

    await this.pushService.sendToUsers(uuidsUsuarios, {
      title: 'Lembrete: encomenda aguardando retirada',
      body: 'Você possui encomenda(s) aguardando retirada na portaria. Compareça para recebimento.',
      data: {
        tipo: TipoNotificacao.ENCOMENDA_LEMBRETE,
        deep_link: '/app/encomendas/minhas',
      },
    });
  }

  async findAll(
    user: JwtPayload,
    pagination: PaginationNotificacoesDto,
  ): Promise<Notificacao[]> {
    const { offset, limit } = this.resolvePagination(pagination);

    return this.privacidade.mascararAutoria(
      await this.scopedQuery(user)
        .select('*')
        .orderBy('created_at', 'desc')
        .offset(offset)
        .limit(limit),
      user,
    );
  }

  async findByFilters(
    filters: FilterNotificacoesDto,
    user: JwtPayload,
  ): Promise<Notificacao[]> {
    const { offset, limit } = this.resolvePagination(filters);
    const query = this.scopedQuery(user).select('*');
    const effectiveFilters: FilterNotificacoesDto =
      user.perfil === Perfil.MORADOR
        ? { ...filters, uuid_usuario: user.sub }
        : filters;

    this.applyFilters(query, effectiveFilters);

    return this.privacidade.mascararAutoria(
      await query.orderBy('created_at', 'desc').offset(offset).limit(limit),
      user,
    );
  }

  async findNotRead(user: JwtPayload): Promise<Notificacao[]> {
    return this.privacidade.mascararAutoria(
      await this.knex<Notificacao>(TABLE)
        .whereNull('deleted_at')
        .andWhere('uuid_usuario', user.sub)
        .whereNull('lido_em')
        .orderBy('created_at', 'desc')
        .select('*'),
      user,
    );
  }

  async findOne(uuid: string, user: JwtPayload): Promise<Notificacao> {
    const notificacao = await this.findActiveByUuid(uuid);
    this.assertReadAccess(notificacao, user);
    return this.privacidade.mascararAutoriaDe(notificacao, user);
  }

  async markAsRead(
    uuid: string,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<Notificacao> {
    const qb = trx ?? this.knex;
    const notificacao = await this.findActiveByUuid(uuid, trx);
    this.assertWriteAccess(notificacao, user);

    await qb<Notificacao>(TABLE).where({ uuid }).update({
      lido_em: new Date(),
      updated_at: new Date(),
      updated_by: user.email,
    });

    return this.privacidade.mascararAutoriaDe(
      await this.findActiveByUuid(uuid, trx),
      user,
      trx,
    );
  }

  async markManyAsRead(
    uuids: string[],
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<Notificacao[]> {
    const qb = trx ?? this.knex;

    const notificacoes = await qb<Notificacao>(TABLE)
      .whereIn('uuid', uuids)
      .whereNull('deleted_at')
      .select('*');

    if (notificacoes.length !== uuids.length) {
      const uuidsEncontrados = new Set(notificacoes.map((n) => n.uuid));
      const uuidNaoEncontrado = uuids.find(
        (uuid) => !uuidsEncontrados.has(uuid),
      );

      throw new NotFoundException(
        `Notificação com uuid ${uuidNaoEncontrado} não encontrada.`,
      );
    }

    notificacoes.forEach((notificacao) =>
      this.assertWriteAccess(notificacao, user),
    );

    const agora = new Date();

    await qb<Notificacao>(TABLE).whereIn('uuid', uuids).update({
      lido_em: agora,
      updated_at: agora,
      updated_by: user.email,
    });

    return this.privacidade.mascararAutoria(
      await qb<Notificacao>(TABLE)
        .whereIn('uuid', uuids)
        .whereNull('deleted_at')
        .select('*'),
      user,
      trx,
    );
  }

  async markAllAsRead(
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<number> {
    const qb = trx ?? this.knex;
    const agora = new Date();

    return qb<Notificacao>(TABLE)
      .whereNull('deleted_at')
      .andWhere('uuid_usuario', user.sub)
      .whereNull('lido_em')
      .update({
        lido_em: agora,
        updated_at: agora,
        updated_by: user.email,
      });
  }

  async restore(
    uuid: string,
    user: JwtPayload,
    trx?: Knex.Transaction,
  ): Promise<Notificacao> {
    const qb = trx ?? this.knex;

    const removida = await qb<Notificacao>(TABLE)
      .where({ uuid })
      .whereNotNull('deleted_at')
      .first();

    if (!removida) {
      throw new NotFoundException(
        `Notificação com uuid ${uuid} não encontrada para restauração.`,
      );
    }

    await this.assertPodeRestaurar(removida, user, trx);

    await qb<Notificacao>(TABLE).where({ uuid }).update({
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
    const notificacao = await this.findActiveByUuid(uuid, trx);
    this.assertWriteAccess(notificacao, user);

    await qb<Notificacao>(TABLE).where({ uuid }).update({
      deleted_at: new Date(),
      deleted_by: user.email,
      updated_at: new Date(),
      updated_by: user.email,
    });
  }

  async hardRemove(uuid: string, trx?: Knex.Transaction): Promise<void> {
    const qb = trx ?? this.knex;
    const notificacao = await qb<Notificacao>(TABLE).where({ uuid }).first();

    if (!notificacao) {
      throw new NotFoundException(
        `Notificação com uuid ${uuid} não encontrada.`,
      );
    }

    await qb<Notificacao>(TABLE).where({ uuid }).delete();
  }
}
