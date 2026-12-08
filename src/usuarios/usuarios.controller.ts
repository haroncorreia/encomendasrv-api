import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Knex } from 'knex';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { AuditoriaCtx } from '../auditoria/decorators/auditoria-ctx.decorator';
import type { AuditoriaContext } from '../auditoria/interfaces/auditoria-context.interface';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { KNEX_CONNECTION } from '../database/database.constants';
import {
  ParseUUIDOpcionalPtPipe,
  ParseUUIDPtPipe,
} from '../common/pipes/parse-uuid-pt.pipe';
import { Perfil } from './enums/perfil.enum';
import { CreateFuncionarioDto } from './dto/create-funcionario.dto';
import { UpdatePasswordDto } from './dto/update-password.dto';
import { UpdateUnidadeUsuarioDto } from './dto/update-unidade-usuario.dto';
import { UpdateUsuarioRoleDto } from './dto/update-usuario-role.dto';
import { UpdateUsuarioDto } from './dto/update-usuario.dto';
import { UpdateVinculoUsuarioDto } from './dto/update-vinculo-usuario.dto';
import { VinculoMorador } from './enums/vinculo-morador.enum';
import { podeExcluirOuRestaurar } from './regras-de-perfil';
import { UsuariosService } from './usuarios.service';

/** Vínculo como a auditoria o descreve: nulo é "não informado". */
const rotuloDoVinculo = (vinculo: VinculoMorador | null): string =>
  vinculo ?? 'não informado';

@Controller('usuarios')
@UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
export class UsuariosController {
  constructor(
    private readonly usuariosService: UsuariosService,
    private readonly auditoriaService: AuditoriaService,
    @Inject(KNEX_CONNECTION) private readonly knex: Knex,
  ) {}

  /**
   * `uuid_condominio` (opcional, card #259) filtra a lista só para o `super`,
   * para a aba "Administradores" da Plataforma; para o admin o escopo já é o
   * próprio condomínio e o filtro é ignorado. Lido como parâmetro avulso:
   * outros parâmetros de query continuam ignorados, como antes.
   */
  @Get()
  @Roles(Perfil.SUPER, Perfil.ADMIN)
  async findAll(
    @CurrentUser() user: JwtPayload,
    @Query('uuid_condominio', ParseUUIDOpcionalPtPipe) uuidCondominio?: string,
  ) {
    const result = await this.usuariosService.findAll(user, uuidCondominio);
    if (user.perfil === Perfil.SUPER) return result;
    return result.filter((u) => u.perfil !== Perfil.SUPER);
  }

  @Get('removed')
  @Roles(Perfil.ADMIN, Perfil.SUPER)
  async findRemoved(@CurrentUser() user: JwtPayload) {
    const result = await this.usuariosService.findRemoved(user);
    if (user.perfil === Perfil.SUPER) return result;
    return result.filter((u) => u.perfil !== Perfil.SUPER);
  }

  @Get('moradores')
  @Roles(Perfil.SUPER, Perfil.ADMIN, Perfil.PORTARIA)
  findMoradores(@CurrentUser() user: JwtPayload) {
    return this.usuariosService.findMoradores(user);
  }

  @Get('moradores/pendentes')
  @Roles(Perfil.SUPER, Perfil.ADMIN)
  findMoradoresPendentes(@CurrentUser() user: JwtPayload) {
    return this.usuariosService.findMoradoresPendentes(user);
  }

  @Get('porteiros')
  @Roles(Perfil.SUPER, Perfil.ADMIN, Perfil.PORTARIA)
  findPorteiros(@CurrentUser() user: JwtPayload) {
    return this.usuariosService.findPorteiros(user);
  }

  @Get(':id')
  async findOne(
    @Param('id', ParseUUIDPtPipe) id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    const podeConsultar =
      user.sub === id ||
      user.perfil === Perfil.SUPER ||
      user.perfil === Perfil.ADMIN;
    if (!podeConsultar) {
      throw new ForbiddenException(
        'Você não tem permissão para consultar informações de outro usuário.',
      );
    }

    // Com o chamador, na forma que ele recebe (card #239).
    const result = await this.usuariosService.findOne(id, user);
    if (result.perfil === Perfil.SUPER && user.perfil !== Perfil.SUPER) {
      throw new NotFoundException(`Usuário com uuid ${id} não encontrado.`);
    }

    // Depois do 404 acima, para um 403 não revelar um super de outro
    // condomínio. O próprio usuário sempre consulta o próprio perfil.
    if (user.sub !== id) {
      await this.usuariosService.assertMesmoCondominio(user, result);
    }
    return result;
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles(Perfil.ADMIN, Perfil.SUPER)
  create(
    @Body() createFuncionarioDto: CreateFuncionarioDto,
    @CurrentUser() user: JwtPayload,
    @AuditoriaCtx() ctx: AuditoriaContext,
  ) {
    if (
      user.perfil === Perfil.ADMIN &&
      createFuncionarioDto.perfil === Perfil.SUPER
    ) {
      throw new ForbiddenException(
        'Usuário admin não pode criar usuário com perfil super.',
      );
    }

    return this.knex.transaction(async (trx) => {
      // Com o ator, o service grava o condomínio do funcionário (card #167).
      const usuario = await this.usuariosService.create(
        createFuncionarioDto,
        user.email,
        trx,
        user.sub,
        user,
      );
      await this.auditoriaService.registrarEmTrx(
        {
          ctx,
          user_mail: user.email,
          description: `Usuário criado via admin. (uuid: ${usuario.uuid})`,
        },
        trx,
      );
      return usuario;
    });
  }

  @Patch(':id')
  update(
    @Param('id', ParseUUIDPtPipe) id: string,
    @Body() updateUsuarioDto: UpdateUsuarioDto,
    @CurrentUser() user: JwtPayload,
    @AuditoriaCtx() ctx: AuditoriaContext,
  ) {
    if (user.sub !== id) {
      throw new ForbiddenException(
        'Você não tem permissão para editar informações de outro usuário.',
      );
    }

    return this.knex.transaction(async (trx) => {
      const usuario = await this.usuariosService.update(
        id,
        updateUsuarioDto,
        user.email,
        trx,
        user,
      );
      await this.auditoriaService.registrarEmTrx(
        {
          ctx,
          user_mail: user.email,
          description: `Usuário atualizado. (uuid: ${id})`,
        },
        trx,
      );
      return usuario;
    });
  }

  @Patch(':id/aprove-user')
  @Roles(Perfil.SUPER, Perfil.ADMIN)
  aprovarUsuario(
    @Param('id', ParseUUIDPtPipe) id: string,
    @CurrentUser() user: JwtPayload,
    @AuditoriaCtx() ctx: AuditoriaContext,
  ) {
    return this.knex.transaction(async (trx) => {
      const usuarioAlvo = await this.usuariosService.findByIdInterno(id, trx);
      if (!usuarioAlvo) {
        throw new NotFoundException(`Usuário com uuid ${id} não encontrado.`);
      }

      await this.usuariosService.assertMesmoCondominio(user, usuarioAlvo, trx);

      if (usuarioAlvo.perfil === Perfil.SUPER) {
        throw new ForbiddenException(
          'Recurso não permitido para o seu perfil de usuário.',
        );
      }

      if (user.perfil === Perfil.ADMIN && usuarioAlvo.perfil === Perfil.ADMIN) {
        throw new ForbiddenException(
          'Recurso não permitido para o seu perfil de usuário.',
        );
      }

      const usuario = await this.usuariosService.aprovarUsuario(id, user, trx);
      await this.auditoriaService.registrarEmTrx(
        {
          ctx,
          user_mail: user.email,
          description: `Acesso do usuário aprovado. (uuid: ${id})`,
        },
        trx,
      );
      return usuario;
    });
  }

  @Patch(':id/revoke-user')
  @Roles(Perfil.SUPER, Perfil.ADMIN)
  revogarUsuario(
    @Param('id', ParseUUIDPtPipe) id: string,
    @CurrentUser() user: JwtPayload,
    @AuditoriaCtx() ctx: AuditoriaContext,
  ) {
    return this.knex.transaction(async (trx) => {
      const usuarioAlvo = await this.usuariosService.findByIdInterno(id, trx);
      if (!usuarioAlvo) {
        throw new NotFoundException(`Usuário com uuid ${id} não encontrado.`);
      }

      await this.usuariosService.assertMesmoCondominio(user, usuarioAlvo, trx);

      if (usuarioAlvo.perfil === Perfil.SUPER) {
        throw new ForbiddenException(
          'Recurso não permitido para o seu perfil de usuário.',
        );
      }

      if (user.perfil === Perfil.ADMIN && usuarioAlvo.perfil === Perfil.ADMIN) {
        throw new ForbiddenException(
          'Recurso não permitido para o seu perfil de usuário.',
        );
      }

      const usuario = await this.usuariosService.revogarUsuario(id, user, trx);
      await this.auditoriaService.registrarEmTrx(
        {
          ctx,
          user_mail: user.email,
          description: `Acesso do usuário revogado. (uuid: ${id})`,
        },
        trx,
      );
      return usuario;
    });
  }

  @Patch(':id/update-role')
  @Roles(Perfil.SUPER, Perfil.ADMIN)
  updateRole(
    @Param('id', ParseUUIDPtPipe) id: string,
    @Body() dto: UpdateUsuarioRoleDto,
    @CurrentUser() user: JwtPayload,
    @AuditoriaCtx() ctx: AuditoriaContext,
  ) {
    return this.knex.transaction(async (trx) => {
      const usuarioAlvo = await this.usuariosService.findByIdInterno(id, trx);
      if (!usuarioAlvo) {
        throw new NotFoundException(`Usuário com uuid ${id} não encontrado.`);
      }

      await this.usuariosService.assertMesmoCondominio(user, usuarioAlvo, trx);

      const perfilAlvoAtual = usuarioAlvo.perfil;
      const novoPerfil = dto.perfil;

      if (user.perfil === Perfil.SUPER) {
        if (perfilAlvoAtual === Perfil.SUPER) {
          throw new ForbiddenException(
            'Recurso não permitido para o seu perfil de usuário.',
          );
        }
      }

      if (user.perfil === Perfil.ADMIN) {
        if (
          perfilAlvoAtual === Perfil.SUPER ||
          perfilAlvoAtual === Perfil.ADMIN
        ) {
          throw new ForbiddenException(
            'Recurso não permitido para o seu perfil de usuário.',
          );
        }

        if (novoPerfil === Perfil.SUPER) {
          throw new ForbiddenException(
            'Recurso não permitido para o seu perfil de usuário.',
          );
        }
      }

      if (user.perfil === Perfil.PORTARIA || user.perfil === Perfil.MORADOR) {
        throw new ForbiddenException(
          'Recurso não permitido para o seu perfil de usuário.',
        );
      }

      const usuario = await this.usuariosService.updateRole(
        id,
        novoPerfil,
        user,
        trx,
      );

      await this.auditoriaService.registrarEmTrx(
        {
          ctx,
          user_mail: user.email,
          description: `Perfil de usuário atualizado de ${perfilAlvoAtual} para ${novoPerfil}. (uuid: ${id})`,
        },
        trx,
      );

      return usuario;
    });
  }

  @Patch(':id/unidade')
  @Roles(Perfil.SUPER, Perfil.ADMIN)
  updateUnidade(
    @Param('id', ParseUUIDPtPipe) id: string,
    @Body() dto: UpdateUnidadeUsuarioDto,
    @CurrentUser() user: JwtPayload,
    @AuditoriaCtx() ctx: AuditoriaContext,
  ) {
    return this.knex.transaction(async (trx) => {
      const usuarioAlvo = await this.usuariosService.findByIdInterno(id, trx);
      if (!usuarioAlvo) {
        throw new NotFoundException(`Usuário com uuid ${id} não encontrado.`);
      }

      await this.usuariosService.assertMesmoCondominio(user, usuarioAlvo, trx);

      if (usuarioAlvo.perfil === Perfil.SUPER) {
        throw new ForbiddenException(
          'Recurso não permitido para o seu perfil de usuário.',
        );
      }

      if (user.perfil === Perfil.ADMIN && usuarioAlvo.perfil === Perfil.ADMIN) {
        throw new ForbiddenException(
          'Recurso não permitido para o seu perfil de usuário.',
        );
      }

      // O service procura a unidade no condomínio do alvo (#159): a de outro
      // condomínio responde como inexistente (400).
      const usuario = await this.usuariosService.updateUnidade(
        id,
        dto.unidade,
        user,
        trx,
      );

      await this.auditoriaService.registrarEmTrx(
        {
          ctx,
          user_mail: user.email,
          description: `Unidade do usuário corrigida para '${dto.unidade}'. (uuid: ${id})`,
        },
        trx,
      );

      return usuario;
    });
  }

  /**
   * Vínculo do morador (change `reservas-de-espacos`, spec `vinculo-morador`,
   * design D7): endpoint próprio, para não mexer nos DTOs de `aprove-user` e
   * de `PATCH /usuarios/:id`. O admin altera só moradores do próprio
   * condomínio (403 fora dele) e o `super`, de qualquer um; alvo que não é
   * morador dá 400. Devolve o usuário, com o `vinculo`, e registra a
   * auditoria na mesma transação.
   */
  @Patch(':id/vinculo')
  @Roles(Perfil.SUPER, Perfil.ADMIN)
  definirVinculo(
    @Param('id', ParseUUIDPtPipe) id: string,
    @Body() dto: UpdateVinculoUsuarioDto,
    @CurrentUser() user: JwtPayload,
    @AuditoriaCtx() ctx: AuditoriaContext,
  ) {
    return this.knex.transaction(async (trx) => {
      const { anterior, usuario } = await this.usuariosService.definirVinculo(
        id,
        dto.vinculo,
        user,
        trx,
      );

      await this.auditoriaService.registrarEmTrx(
        {
          ctx,
          user_mail: user.email,
          description: `Vínculo do morador alterado de ${rotuloDoVinculo(anterior)} para ${rotuloDoVinculo(dto.vinculo)}. (uuid: ${id})`,
        },
        trx,
      );

      return usuario;
    });
  }

  /**
   * Nova senha provisória para um morador (spec
   * `cadastro-moradores-pelo-admin`, card #259): devolve
   * `{ senha_provisoria }` uma única vez. A auditoria registra só o fato,
   * nunca a senha.
   */
  @Post(':id/senha-provisoria')
  @HttpCode(HttpStatus.OK)
  @Roles(Perfil.SUPER, Perfil.ADMIN)
  gerarNovaSenhaProvisoria(
    @Param('id', ParseUUIDPtPipe) id: string,
    @CurrentUser() user: JwtPayload,
    @AuditoriaCtx() ctx: AuditoriaContext,
  ) {
    return this.knex.transaction(async (trx) => {
      const resposta = await this.usuariosService.gerarNovaSenhaProvisoria(
        id,
        user,
        trx,
      );
      await this.auditoriaService.registrarEmTrx(
        {
          ctx,
          user_mail: user.email,
          description: `Nova senha provisória gerada para o morador. (uuid: ${id})`,
        },
        trx,
      );
      return resposta;
    });
  }

  @Post('update-password')
  @HttpCode(HttpStatus.OK)
  updatePassword(
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpdatePasswordDto,
  ) {
    return this.usuariosService.updatePassword(
      user.sub,
      dto.senha_atual,
      dto.nova_senha,
    );
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(
    @Param('id', ParseUUIDPtPipe) id: string,
    @CurrentUser() user: JwtPayload,
    @AuditoriaCtx() ctx: AuditoriaContext,
  ) {
    return this.knex.transaction(async (trx) => {
      const usuarioAlvo = await this.usuariosService.findByIdInterno(id, trx);
      if (!usuarioAlvo) {
        throw new NotFoundException(`Usuário com uuid ${id} não encontrado.`);
      }

      const ehProprioUsuario = user.sub === id;

      // O próprio usuário sempre pode se excluir, com ou sem condomínio.
      if (!ehProprioUsuario) {
        await this.usuariosService.assertMesmoCondominio(
          user,
          usuarioAlvo,
          trx,
        );
      }

      // A regra de perfil é a mesma da restauração (#221); o próprio usuário
      // é a exceção desta rota.
      const podeExcluir =
        ehProprioUsuario ||
        podeExcluirOuRestaurar(user.perfil, usuarioAlvo.perfil);

      if (!podeExcluir) {
        throw new ForbiddenException(
          'Seu perfil não possui permissão para excluir este usuário.',
        );
      }

      await this.usuariosService.remove(id, user, trx);
      await this.auditoriaService.registrarEmTrx(
        {
          ctx,
          user_mail: user.email,
          description: `Usuário removido (soft delete). (uuid: ${id})`,
        },
        trx,
      );
    });
  }

  @Delete(':id/hard')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(Perfil.SUPER)
  hardRemove(
    @Param('id', ParseUUIDPtPipe) id: string,
    @CurrentUser() user: JwtPayload,
    @AuditoriaCtx() ctx: AuditoriaContext,
  ) {
    if (user.perfil !== Perfil.SUPER) {
      throw new ForbiddenException(
        'Apenas usuários com perfil super podem executar hard delete.',
      );
    }

    return this.knex.transaction(async (trx) => {
      await this.usuariosService.hardRemove(id, user.email, trx);
      await this.auditoriaService.registrarEmTrx(
        {
          ctx,
          user_mail: user.email,
          description: `Usuário removido permanentemente (hard delete). (uuid: ${id})`,
        },
        trx,
      );
    });
  }

  @Patch(':id/restore')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(Perfil.SUPER, Perfil.ADMIN)
  restore(
    @Param('id', ParseUUIDPtPipe) id: string,
    @CurrentUser() user: JwtPayload,
    @AuditoriaCtx() ctx: AuditoriaContext,
  ) {
    return this.knex.transaction(async (trx) => {
      // O alvo está excluído: a busca precisa incluir excluídos.
      const usuarioAlvo =
        await this.usuariosService.findByIdInternoIncluindoExcluidos(id, trx);
      if (!usuarioAlvo) {
        throw new NotFoundException(`Usuário com uuid ${id} não encontrado.`);
      }

      await this.usuariosService.assertMesmoCondominio(user, usuarioAlvo, trx);

      // Mesma regra de perfil da exclusão (spec
      // `isolamento-multitenant-usuarios`, #221): o admin não restaura admin
      // nem super, e o super não restaura super.
      if (!podeExcluirOuRestaurar(user.perfil, usuarioAlvo.perfil)) {
        throw new ForbiddenException(
          'Seu perfil não possui permissão para restaurar este usuário.',
        );
      }

      await this.usuariosService.restore(id, user, trx);
      await this.auditoriaService.registrarEmTrx(
        {
          ctx,
          user_mail: user.email,
          description: `Usuário restaurado (soft delete revertido). (uuid: ${id})`,
        },
        trx,
      );
    });
  }
}
