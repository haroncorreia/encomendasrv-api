import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import type { Request } from 'express';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { requireJwtSecret } from '../../common/auth/require-jwt-secret.util';
import {
  AcessoCondominioService,
  CondominioInativoException,
} from '../../common/tenant/acesso-condominio.service';
import { UsuariosService } from '../../usuarios/usuarios.service';
import { JwtPayload } from '../interfaces/jwt-payload.interface';
import {
  exigeTrocaDeSenha,
  TrocaDeSenhaObrigatoriaException,
} from '../troca-de-senha-obrigatoria';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    configService: ConfigService,
    private readonly usuariosService: UsuariosService,
    private readonly acessoCondominio: AcessoCondominioService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: requireJwtSecret(
        configService.get<string>('JWT_SECRET'),
        'JWT_SECRET',
      ),
      // A requisição decide a troca obrigatória (header e rota, card #259).
      passReqToCallback: true,
    });
  }

  /**
   * Relê o usuário e o condomínio dele numa consulta só, a cada requisição:
   * revogado ou removido continua 401 com a mensagem de sempre; condomínio
   * suspenso ou excluído dá o 401 `CONDOMINIO_INATIVO` na hora, mesmo com
   * token emitido antes (spec `bloqueio-condominio-inativo`, card #192). O
   * `super` nunca é bloqueado. O `JwtAuthGuard` repassa o corpo da exceção.
   *
   * O perfil devolvido é o do banco, e não o do token (spec
   * `validacao-sessao-jwt`, #222): o `RolesGuard`, o escopo de condomínio e os
   * controllers leem `request.user.perfil`, então uma troca de perfil vale na
   * requisição seguinte.
   *
   * Com a senha ainda provisória, quem manda `X-App-Version` recebe o 403
   * `TROCA_DE_SENHA_OBRIGATORIA` fora das rotas de troca e de sessão (card
   * #259). Sem o header, nada muda. A leitura do usuário é a mesma: nenhuma
   * consulta a mais.
   */
  async validate(req: Request, payload: JwtPayload): Promise<JwtPayload> {
    const usuario = await this.usuariosService.findParaSessao(payload.sub);
    if (!usuario || !usuario.aproved_at) {
      throw new UnauthorizedException(
        'Sessão inválida: acesso revogado ou conta removida.',
      );
    }
    if (this.acessoCondominio.usuarioBloqueado(usuario)) {
      throw new CondominioInativoException();
    }
    if (exigeTrocaDeSenha(req, usuario)) {
      throw new TrocaDeSenhaObrigatoriaException();
    }
    return { ...payload, perfil: usuario.perfil };
  }
}
