import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Knex } from 'knex';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { PrivacidadeRespostaService } from '../common/privacidade/privacidade-resposta.service';
import { KNEX_CONNECTION } from '../database/database.constants';
import { UpsertDeviceTokenDto } from './dto/upsert-device-token.dto';
import { DeviceToken } from './interfaces/device-token.interface';

const TABLE = 'device_tokens';

type EstadoDoToken = 'ativo' | 'removido' | 'inválido';

/**
 * Estado do token antes de uma reatribuição. Removido no logout vale mais que
 * inválido pelo FCM, caso o token esteja nos dois.
 */
function estadoDoToken(
  token: Pick<DeviceToken, 'deleted_at' | 'invalido_em'>,
): EstadoDoToken {
  if (token.deleted_at) {
    return 'removido';
  }
  return token.invalido_em ? 'inválido' : 'ativo';
}

@Injectable()
export class DeviceTokensService {
  private readonly logger = new Logger(DeviceTokensService.name);

  constructor(
    @Inject(KNEX_CONNECTION) private readonly knex: Knex,
    // Na reatribuição, o `created_by` continua o do primeiro dono: o do
    // `super` sai como "plataforma" para quem não é `super` (card #239).
    private readonly privacidade: PrivacidadeRespostaService,
  ) {}

  /**
   * Registra o token do aparelho para quem chama. O token identifica a
   * instalação do app, não a pessoa: quem o registra por último passa a ser o
   * dono, mesmo que ele estivesse com outro usuário. A reatribuição é
   * intencional (card #67, spec `push-dispositivos`). O logout do app ignora a
   * falha do `DELETE /device-tokens/:token` (sessão expirada, sem rede) desde a
   * 1.1.0; recusar a troca deixaria o aparelho compartilhado recebendo os
   * avisos do usuário anterior. Por isso a troca de dono só fica no log, com o
   * estado anterior do token: `warn` se o dono anterior ainda o tinha ativo (a
   * troca de verdade, sem logout); `log` se ele já o tinha removido no logout
   * ou o FCM o tinha invalidado.
   */
  async upsert(
    dto: UpsertDeviceTokenDto,
    user: JwtPayload,
  ): Promise<DeviceToken> {
    const now = new Date();

    const existente = await this.knex<DeviceToken>(TABLE)
      .where({ token: dto.token })
      .first();

    if (existente) {
      const donoAnterior = existente.uuid_usuario;
      const estadoAnterior = estadoDoToken(existente);

      await this.knex<DeviceToken>(TABLE)
        .where({ uuid: existente.uuid })
        .update({
          uuid_usuario: user.sub,
          platform: dto.platform,
          app_version: dto.app_version ?? existente.app_version ?? null,
          ultimo_uso_em: now,
          invalido_em: null,
          deleted_at: null,
          deleted_by: null,
          updated_at: now,
          updated_by: user.email,
        });

      if (donoAnterior !== user.sub) {
        // Só uuids: o token inteiro não vai para o log.
        const mensagem = `Device token ${existente.uuid} reatribuído (estado anterior: ${estadoAnterior}): dono anterior ${donoAnterior}, novo dono ${user.sub}.`;

        if (estadoAnterior === 'ativo') {
          this.logger.warn(mensagem);
        } else {
          this.logger.log(mensagem);
        }
      }

      return this.privacidade.mascararAutoriaDe(
        await this.findByUuid(existente.uuid),
        user,
      );
    }

    const uuid = randomUUID();

    await this.knex<DeviceToken>(TABLE).insert({
      uuid,
      uuid_usuario: user.sub,
      token: dto.token,
      platform: dto.platform,
      app_version: dto.app_version ?? null,
      ultimo_uso_em: now,
      invalido_em: null,
      created_at: now,
      created_by: user.email,
      updated_at: now,
      updated_by: user.email,
    });

    return this.privacidade.mascararAutoriaDe(
      await this.findByUuid(uuid),
      user,
    );
  }

  async removeByToken(token: string, user: JwtPayload): Promise<void> {
    const existente = await this.knex<DeviceToken>(TABLE)
      .where({ token })
      .andWhere({ uuid_usuario: user.sub })
      .whereNull('deleted_at')
      .first();

    if (!existente) {
      throw new NotFoundException('Device token não encontrado.');
    }

    const now = new Date();

    await this.knex<DeviceToken>(TABLE).where({ uuid: existente.uuid }).update({
      deleted_at: now,
      deleted_by: user.email,
      updated_at: now,
      updated_by: user.email,
    });
  }

  private async findByUuid(uuid: string): Promise<DeviceToken> {
    const row = await this.knex<DeviceToken>(TABLE).where({ uuid }).first();

    if (!row) {
      throw new NotFoundException(
        `Device token com uuid ${uuid} não encontrado.`,
      );
    }

    return row;
  }
}
