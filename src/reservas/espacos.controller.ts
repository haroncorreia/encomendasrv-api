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
import {
  ParseUUIDOpcionalPtPipe,
  ParseUUIDPtPipe,
} from '../common/pipes/parse-uuid-pt.pipe';
import { KNEX_CONNECTION } from '../database/database.constants';
import { RequerModulo } from '../modulos/requer-modulo.decorator';
import { Perfil } from '../usuarios/enums/perfil.enum';
import { CreateEspacoDto } from './dto/create-espaco.dto';
import { DisponibilidadeQueryDto } from './dto/disponibilidade-query.dto';
import { UpdateEspacoDto } from './dto/update-espaco.dto';
import { EspacosService } from './espacos.service';
import { ReservasService } from './reservas.service';

/**
 * Espaços reserváveis (change `reservas-de-espacos`, design D5). Todas as
 * rotas dependem do módulo `reservas` no condomínio de quem chama, e a
 * portaria fica de fora de todos os `@Roles`.
 */
@RequerModulo('reservas')
@Controller('reservas/espacos')
export class EspacosController {
  constructor(
    private readonly espacosService: EspacosService,
    private readonly reservasService: ReservasService,
    private readonly auditoriaService: AuditoriaService,
    @Inject(KNEX_CONNECTION) private readonly knex: Knex,
  ) {}

  /**
   * Espaços do condomínio de quem chama, em ordem de nome: o morador só vê os
   * ativos. O `super` informa `uuid_condominio` (400 sem ele); para os demais
   * perfis, o parâmetro é ignorado.
   */
  @Get()
  @Roles(Perfil.MORADOR, Perfil.ADMIN, Perfil.SUPER)
  listar(
    @CurrentUser() user: JwtPayload,
    @Query('uuid_condominio', ParseUUIDOpcionalPtPipe) uuidCondominio?: string,
  ) {
    return this.espacosService.listar(user, uuidCondominio);
  }

  /**
   * Disponibilidade do espaço na data (spec `reservas-de-espacos`): hoje no
   * condomínio, se a data é reservável e os blocos do dia, sem identificar
   * outras unidades para o morador, salvo no espaço com
   * `exibir_quem_reservou` ligado (nome e unidade em `reservado_por`).
   */
  @Get(':id/disponibilidade')
  @Roles(Perfil.MORADOR, Perfil.ADMIN, Perfil.SUPER)
  disponibilidade(
    @Param('id', ParseUUIDPtPipe) id: string,
    @Query() query: DisponibilidadeQueryDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.reservasService.disponibilidade(id, query.data, user);
  }

  @Post()
  @Roles(Perfil.ADMIN, Perfil.SUPER)
  @HttpCode(HttpStatus.CREATED)
  criar(
    @Body() dto: CreateEspacoDto,
    @CurrentUser() user: JwtPayload,
    @AuditoriaCtx() ctx: AuditoriaContext,
  ) {
    return this.knex.transaction(async (trx) => {
      const espaco = await this.espacosService.criar(dto, user, trx);

      await this.auditoriaService.registrarEmTrx(
        {
          ctx,
          user_mail: user.email,
          description: `Espaço criado. (uuid: ${espaco.uuid})`,
        },
        trx,
      );

      return espaco;
    });
  }

  @Patch(':id')
  @Roles(Perfil.ADMIN, Perfil.SUPER)
  alterar(
    @Param('id', ParseUUIDPtPipe) id: string,
    @Body() dto: UpdateEspacoDto,
    @CurrentUser() user: JwtPayload,
    @AuditoriaCtx() ctx: AuditoriaContext,
  ) {
    return this.knex.transaction(async (trx) => {
      const espaco = await this.espacosService.alterar(id, dto, user, trx);

      await this.auditoriaService.registrarEmTrx(
        {
          ctx,
          user_mail: user.email,
          description: `Espaço alterado. (uuid: ${id})`,
        },
        trx,
      );

      return espaco;
    });
  }
}
