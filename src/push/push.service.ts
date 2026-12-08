import { Inject, Injectable, Logger } from '@nestjs/common';
import admin from 'firebase-admin';
import { Knex } from 'knex';
import { KNEX_CONNECTION } from '../database/database.constants';
import { FIREBASE_ADMIN } from './firebase-admin.constants';
import {
  OpcoesEnvioPush,
  PushPayload,
} from './interfaces/push-payload.interface';

const TABLE_DEVICE_TOKENS = 'device_tokens';
const TABLE_USUARIOS = 'usuarios';

/** Limite de tokens por `sendEachForMulticast` (FCM_MAX_BATCH_SIZE do firebase-admin). */
const TAMANHO_MAXIMO_LOTE_FCM = 500;

const INVALID_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument',
]);

interface DeviceTokenRow {
  uuid: string;
  token: string;
  /** Só é lido quando o envio varia o `data` por versão. */
  app_version?: string | null;
}

/** Tokens que recebem o mesmo `data`. */
interface GrupoDeEnvio {
  data: Record<string, string>;
  tokens: string[];
}

@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);

  constructor(
    @Inject(KNEX_CONNECTION) private readonly knex: Knex,
    @Inject(FIREBASE_ADMIN)
    private readonly firebaseApp: admin.app.App | null,
  ) {}

  async sendToUser(
    uuid_usuario: string,
    payload: PushPayload,
    opcoes: OpcoesEnvioPush = {},
  ): Promise<void> {
    await this.sendToUsers([uuid_usuario], payload, opcoes);
  }

  async sendToUsers(
    uuids: string[],
    payload: PushPayload,
    opcoes: OpcoesEnvioPush = {},
  ): Promise<void> {
    if (!this.firebaseApp) {
      return;
    }

    const uniqueUuids = Array.from(new Set(uuids)).filter(Boolean);
    if (uniqueUuids.length === 0) {
      return;
    }

    let tokens: DeviceTokenRow[];
    try {
      // Só entrega a usuário com acesso ativo: não excluído e aprovado, o mesmo
      // critério do `JwtStrategy` (spec `push-dispositivos`, Issue #229).
      // Revogar ou excluir não mexe nos tokens; reaprovar ou restaurar o
      // usuário volta a entregar nos que ele já tinha. As colunas vão
      // qualificadas porque `deleted_at` existe nas duas tabelas do JOIN.
      tokens = await this.knex(TABLE_DEVICE_TOKENS)
        .join(
          TABLE_USUARIOS,
          `${TABLE_DEVICE_TOKENS}.uuid_usuario`,
          `${TABLE_USUARIOS}.uuid`,
        )
        .whereIn(`${TABLE_DEVICE_TOKENS}.uuid_usuario`, uniqueUuids)
        .whereNull(`${TABLE_DEVICE_TOKENS}.invalido_em`)
        .whereNull(`${TABLE_DEVICE_TOKENS}.deleted_at`)
        .whereNull(`${TABLE_USUARIOS}.deleted_at`)
        .whereNotNull(`${TABLE_USUARIOS}.aproved_at`)
        .select<DeviceTokenRow[]>(
          `${TABLE_DEVICE_TOKENS}.uuid`,
          `${TABLE_DEVICE_TOKENS}.token`,
          ...(opcoes.dataPorVersao
            ? [`${TABLE_DEVICE_TOKENS}.app_version`]
            : []),
        );
    } catch (error) {
      this.logger.error(
        'Falha ao buscar device_tokens para envio de push.',
        error instanceof Error ? error.stack : undefined,
      );
      return;
    }

    if (tokens.length === 0) {
      return;
    }

    const grupos = this.agruparPorData(tokens, payload, opcoes);
    const message = {
      notification: {
        title: payload.title,
        body: payload.body,
      },
      android: {
        priority: 'high' as const,
        notification: {
          channelId: 'encomendas',
          sound: 'default',
        },
      },
      apns: {
        payload: {
          aps: {
            sound: 'default',
            badge: 1,
          },
        },
      },
    };

    // O FCM aceita no máximo 500 tokens por envio, e o firebase-admin recusa
    // a chamada inteira acima disso. Por isso o envio vai em lotes, um de
    // cada vez, e a falha de um lote não impede os outros (spec
    // `push-dispositivos`, card #237). Com `data` por versão, cada grupo de
    // `data` vai nos seus próprios lotes.
    const lotes = grupos.flatMap(({ data, tokens: doGrupo }) =>
      Array.from(
        { length: Math.ceil(doGrupo.length / TAMANHO_MAXIMO_LOTE_FCM) },
        (_, numero) => ({
          data,
          tokens: doGrupo.slice(
            numero * TAMANHO_MAXIMO_LOTE_FCM,
            (numero + 1) * TAMANHO_MAXIMO_LOTE_FCM,
          ),
        }),
      ),
    );
    const invalidTokens: string[] = [];
    let successCount = 0;
    let failureCount = 0;
    const totalLotes = lotes.length;

    for (let numero = 0; numero < totalLotes; numero++) {
      const { data, tokens: lote } = lotes[numero];

      try {
        const response = await this.firebaseApp
          .messaging()
          .sendEachForMulticast({ tokens: lote, ...message, data });

        successCount += response.successCount;
        failureCount += response.failureCount;

        // O índice da resposta é relativo ao lote.
        response.responses.forEach((res, index) => {
          if (!res.success && res.error) {
            const code = res.error.code;
            if (INVALID_TOKEN_CODES.has(code)) {
              invalidTokens.push(lote[index]);
            } else {
              this.logger.warn(
                `Falha de push (token=${lote[index].slice(0, 12)}…): ${code} - ${res.error.message}`,
              );
            }
          }
        });
      } catch (error) {
        failureCount += lote.length;
        this.logger.error(
          `Falha geral ao enviar push via FCM (lote ${numero + 1} de ${totalLotes}, ${lote.length} tokens).`,
          error instanceof Error ? error.stack : undefined,
        );
      }
    }

    this.logger.debug(
      `Push enviado: success=${successCount} failure=${failureCount} lotes=${totalLotes} (usuarios=${uniqueUuids.length})`,
    );

    if (invalidTokens.length > 0) {
      await this.markTokensInvalid(invalidTokens);
    }
  }

  /**
   * Agrupa os tokens pelo `data` que cada um recebe: um grupo só, com o
   * `payload.data`, sem `dataPorVersao`; senão, um por `data` distinto.
   */
  private agruparPorData(
    tokens: DeviceTokenRow[],
    payload: PushPayload,
    opcoes: OpcoesEnvioPush,
  ): GrupoDeEnvio[] {
    const { dataPorVersao } = opcoes;

    if (!dataPorVersao) {
      return [{ data: payload.data ?? {}, tokens: tokens.map((t) => t.token) }];
    }

    const grupos = new Map<string, GrupoDeEnvio>();
    for (const { token, app_version } of tokens) {
      const data = dataPorVersao(app_version ?? null);
      const chave = JSON.stringify(Object.entries(data).sort());
      const grupo = grupos.get(chave) ?? { data, tokens: [] };
      grupo.tokens.push(token);
      grupos.set(chave, grupo);
    }

    return [...grupos.values()];
  }

  private async markTokensInvalid(tokens: string[]): Promise<void> {
    try {
      await this.knex(TABLE_DEVICE_TOKENS).whereIn('token', tokens).update({
        invalido_em: new Date(),
        updated_at: new Date(),
        updated_by: 'system@push',
      });
      this.logger.debug(`${tokens.length} token(s) marcados como inválidos.`);
    } catch (error) {
      this.logger.error(
        'Falha ao marcar tokens FCM como inválidos.',
        error instanceof Error ? error.stack : undefined,
      );
    }
  }
}
