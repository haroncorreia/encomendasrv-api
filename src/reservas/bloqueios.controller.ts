import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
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
import {
  ParseUUIDOpcionalPtPipe,
  ParseUUIDPtPipe,
} from '../common/pipes/parse-uuid-pt.pipe';
import { KNEX_CONNECTION } from '../database/database.constants';
import { RequerModulo } from '../modulos/requer-modulo.decorator';
import { Perfil } from '../usuarios/enums/perfil.enum';
import { BloqueiosService } from './bloqueios.service';
import { CreateBloqueioDto } from './dto/create-bloqueio.dto';
import { descreverPeriodoDoBloqueio } from './regras/bloqueio';

/**
 * Bloqueios de datas (change `reservas-de-espacos`, design D5): só admin e
 * super, com o módulo `reservas` ligado no condomínio de quem chama.
 */
@RequerModulo('reservas')
@Controller('reservas/bloqueios')
export class BloqueiosController {
  constructor(
    private readonly bloqueiosService: BloqueiosService,
    private readonly auditoriaService: AuditoriaService,
    @Inject(KNEX_CONNECTION) private readonly knex: Knex,
  ) {}

  /**
   * Bloqueios do condomínio, por data de início. O `super` informa
   * `uuid_condominio` (400 sem ele); para o admin, o parâmetro é ignorado.
   */
  @Get()
  @Roles(Perfil.ADMIN, Perfil.SUPER)
  listar(
    @CurrentUser() user: JwtPayload,
    @Query('uuid_condominio', ParseUUIDOpcionalPtPipe) uuidCondominio?: string,
  ) {
    return this.bloqueiosService.listar(user, uuidCondominio);
  }

  /**
   * Cria o bloqueio e devolve, em `conflitos`, as reservas ativas nele. A
   * auditoria descreve o período, com os dias e a faixa (change
   * `bloqueios-recorrentes-por-horario`, design D8).
   */
  @Post()
  @Roles(Perfil.ADMIN, Perfil.SUPER)
  @HttpCode(HttpStatus.CREATED)
  criar(
    @Body() dto: CreateBloqueioDto,
    @CurrentUser() user: JwtPayload,
    @AuditoriaCtx() ctx: AuditoriaContext,
  ) {
    return this.knex.transaction(async (trx) => {
      const bloqueio = await this.bloqueiosService.criar(dto, user, trx);

      await this.auditoriaService.registrarEmTrx(
        {
          ctx,
          user_mail: user.email,
          description: `Bloqueio criado: ${descreverPeriodoDoBloqueio(bloqueio)}, motivo "${bloqueio.motivo}". (uuid: ${bloqueio.uuid})`,
        },
        trx,
      );

      return bloqueio;
    });
  }

  /**
   * Remove o bloqueio: as datas voltam a aceitar reserva. A auditoria
   * registra o período (o do bloqueio antigo, "início a fim", como antes; o
   * semanal e o por faixa, com os dias e a faixa) e o motivo.
   */
  @Delete(':id')
  @Roles(Perfil.ADMIN, Perfil.SUPER)
  @HttpCode(HttpStatus.NO_CONTENT)
  async remover(
    @Param('id', ParseUUIDPtPipe) id: string,
    @CurrentUser() user: JwtPayload,
    @AuditoriaCtx() ctx: AuditoriaContext,
  ): Promise<void> {
    await this.knex.transaction(async (trx) => {
      const removido = await this.bloqueiosService.remover(id, user, trx);

      await this.auditoriaService.registrarEmTrx(
        {
          ctx,
          user_mail: user.email,
          description: `Bloqueio removido: ${descreverPeriodoDoBloqueio(removido)}, motivo "${removido.motivo}". (uuid: ${id})`,
        },
        trx,
      );
    });
  }
}
