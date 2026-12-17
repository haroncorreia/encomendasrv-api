import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Knex } from 'knex';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { AuditoriaCtx } from '../auditoria/decorators/auditoria-ctx.decorator';
import type { AuditoriaContext } from '../auditoria/interfaces/auditoria-context.interface';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { ParseUUIDPtPipe } from '../common/pipes/parse-uuid-pt.pipe';
import { KNEX_CONNECTION } from '../database/database.constants';
import { RequerModulo } from '../modulos/requer-modulo.decorator';
import { AvisosReservaService } from './avisos-reserva.service';
import { Perfil } from '../usuarios/enums/perfil.enum';
import { AgendaQueryDto } from './dto/agenda-query.dto';
import { CancelarReservaDto } from './dto/cancelar-reserva.dto';
import { CreateReservaEmNomeDeMoradorDto } from './dto/create-reserva-em-nome-de-morador.dto';
import { CreateReservaDto } from './dto/create-reserva.dto';
import { RecusarReservaDto } from './dto/recusar-reserva.dto';
import { StatusReserva } from './enums/status-reserva.enum';
import { ReservasService } from './reservas.service';

/** Trecho da auditoria com o motivo, quando há. */
const comMotivo = (motivo: string | null) =>
  motivo ? `: motivo "${motivo}"` : '';

/**
 * Reservas (change `reservas-de-espacos`, design D5): todas as rotas
 * dependem do módulo `reservas`, e a portaria fica de fora de todos os
 * `@Roles`.
 */
@RequerModulo('reservas')
@Controller('reservas')
export class ReservasController {
  constructor(
    private readonly reservasService: ReservasService,
    private readonly avisos: AvisosReservaService,
    private readonly auditoriaService: AuditoriaService,
    @Inject(KNEX_CONNECTION) private readonly knex: Knex,
  ) {}

  /**
   * Agenda do condomínio (admin e super): `?de=&ate=&uuid_espaco=&status=`
   * e `page`/`limit` (padrão 20, máximo 100), no envelope paginado.
   */
  @Get()
  @Roles(Perfil.ADMIN, Perfil.SUPER)
  agenda(@Query() query: AgendaQueryDto, @CurrentUser() user: JwtPayload) {
    return this.reservasService.agenda(query, user);
  }

  /**
   * Reservas da unidade do morador, com `minha` e `pode_cancelar`: as que
   * não terminaram em ordem cronológica, depois as terminadas, da mais
   * recente para a mais antiga.
   */
  @Get('minhas')
  @Roles(Perfil.MORADOR)
  minhas(@CurrentUser() user: JwtPayload) {
    return this.reservasService.minhas(user);
  }

  /**
   * Reserva para a unidade de quem chama, só morador. As recusas de regra
   * trazem `codigo` no corpo (design D5).
   */
  @Post()
  @Roles(Perfil.MORADOR)
  @HttpCode(HttpStatus.CREATED)
  criar(
    @Body() dto: CreateReservaDto,
    @CurrentUser() user: JwtPayload,
    @AuditoriaCtx() ctx: AuditoriaContext,
  ) {
    return this.knex.transaction(async (trx) => {
      const reserva = await this.reservasService.criar(dto, user, trx);

      await this.auditoriaService.registrarEmTrx(
        {
          ctx,
          user_mail: user.email,
          description: `Reserva criada (${reserva.status}). (uuid: ${reserva.uuid})`,
        },
        trx,
      );

      return reserva;
    });
  }

  /**
   * Reserva feita pela administração em nome de um morador (change
   * `reserva-pela-administracao`, design D1, D5 e D7): só admin e super, com
   * as regras do morador escolhido e as mesmas recusas (`codigo`) do
   * `POST /reservas`. Nasce `confirmada` e responde a reserva como a agenda
   * a mostra. A auditoria e o aviso ao morador vão na transação; o push,
   * depois do commit, como nas decisões.
   */
  @Post('em-nome-de-morador')
  @Roles(Perfil.ADMIN, Perfil.SUPER)
  @HttpCode(HttpStatus.CREATED)
  async criarEmNomeDeMorador(
    @Body() dto: CreateReservaEmNomeDeMoradorDto,
    @CurrentUser() user: JwtPayload,
    @AuditoriaCtx() ctx: AuditoriaContext,
  ) {
    const { resposta, aviso } = await this.knex.transaction(async (trx) => {
      const criada = await this.reservasService.criarEmNomeDeMorador(
        dto,
        user,
        trx,
      );
      const { resposta } = criada;

      await this.auditoriaService.registrarEmTrx(
        {
          ctx,
          user_mail: user.email,
          description: `Reserva criada pela administração em nome de ${resposta.reservado_por.nome} (unidade ${resposta.unidade.unidade}) (${resposta.status}). (uuid: ${resposta.uuid})`,
        },
        trx,
      );

      return {
        resposta,
        aviso: await this.avisos.registrarEmTrx(
          'criada_pela_administracao',
          criada.reserva,
          criada.espacoNome,
          user.email,
          trx,
        ),
      };
    });

    this.avisos.enviarPush(aviso);
    return resposta;
  }

  /**
   * Cancela a reserva: o morador só a própria, antes do início; admin e
   * super, com `motivo`, antes do fim.
   */
  @Patch(':id/cancelar')
  @Roles(Perfil.MORADOR, Perfil.ADMIN, Perfil.SUPER)
  async cancelar(
    @Param('id', ParseUUIDPtPipe) id: string,
    @Body() dto: CancelarReservaDto,
    @CurrentUser() user: JwtPayload,
    @AuditoriaCtx() ctx: AuditoriaContext,
  ) {
    const { resposta, aviso } = await this.knex.transaction(async (trx) => {
      const cancelada = await this.reservasService.cancelar(
        id,
        dto.motivo,
        user,
        trx,
      );

      await this.auditoriaService.registrarEmTrx(
        {
          ctx,
          user_mail: user.email,
          description: `Reserva cancelada${comMotivo(cancelada.reserva.motivo)}. (uuid: ${id})`,
        },
        trx,
      );

      // Só o cancelamento pela administração avisa o morador.
      return {
        resposta: cancelada.resposta,
        aviso:
          user.perfil === Perfil.MORADOR
            ? null
            : await this.avisos.registrarEmTrx(
                'cancelada',
                cancelada.reserva,
                cancelada.espacoNome,
                user.email,
                trx,
              ),
      };
    });

    if (aviso) {
      this.avisos.enviarPush(aviso);
    }
    return resposta;
  }

  /** Aprova a reserva pendente: passa a `confirmada`. */
  @Patch(':id/aprovar')
  @Roles(Perfil.ADMIN, Perfil.SUPER)
  async aprovar(
    @Param('id', ParseUUIDPtPipe) id: string,
    @CurrentUser() user: JwtPayload,
    @AuditoriaCtx() ctx: AuditoriaContext,
  ) {
    const { resposta, aviso } = await this.knex.transaction(async (trx) => {
      const aprovada = await this.reservasService.decidir(
        id,
        { status: StatusReserva.CONFIRMADA },
        user,
        trx,
      );

      await this.auditoriaService.registrarEmTrx(
        {
          ctx,
          user_mail: user.email,
          description: `Reserva aprovada. (uuid: ${id})`,
        },
        trx,
      );

      return {
        resposta: aprovada.resposta,
        aviso: await this.avisos.registrarEmTrx(
          'aprovada',
          aprovada.reserva,
          aprovada.espacoNome,
          user.email,
          trx,
        ),
      };
    });

    this.avisos.enviarPush(aviso);
    return resposta;
  }

  /** Recusa a reserva pendente, com `motivo`: o bloco fica livre. */
  @Patch(':id/recusar')
  @Roles(Perfil.ADMIN, Perfil.SUPER)
  async recusar(
    @Param('id', ParseUUIDPtPipe) id: string,
    @Body() dto: RecusarReservaDto,
    @CurrentUser() user: JwtPayload,
    @AuditoriaCtx() ctx: AuditoriaContext,
  ) {
    const { resposta, aviso } = await this.knex.transaction(async (trx) => {
      const recusada = await this.reservasService.decidir(
        id,
        { status: StatusReserva.RECUSADA, motivo: dto.motivo },
        user,
        trx,
      );

      await this.auditoriaService.registrarEmTrx(
        {
          ctx,
          user_mail: user.email,
          description: `Reserva recusada${comMotivo(dto.motivo)}. (uuid: ${id})`,
        },
        trx,
      );

      return {
        resposta: recusada.resposta,
        aviso: await this.avisos.registrarEmTrx(
          'recusada',
          recusada.reserva,
          recusada.espacoNome,
          user.email,
          trx,
        ),
      };
    });

    this.avisos.enviarPush(aviso);
    return resposta;
  }
}
