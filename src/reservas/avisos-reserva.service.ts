import { Injectable, Logger } from '@nestjs/common';
import { Knex } from 'knex';
import { versaoMaiorOuIgual } from '../common/versao/versao-app';
import { TipoNotificacao } from '../notificacoes/enums/tipo-notificacao.enum';
import { NotificacoesService } from '../notificacoes/notificacoes.service';
import { PushService } from '../push/push.service';
import { periodoDaLinha } from './consulta-reservas';
import { Reserva } from './interfaces/reserva.interface';
import { EventoAviso, textoDoAviso } from './regras/aviso-reserva';
import {
  DEEP_LINK_MINHAS_RESERVAS,
  VERSAO_MINIMA_APP_RESERVAS,
} from './reservas.constants';

/** Aviso gravado, pronto para o push depois do commit. */
export interface AvisoReserva {
  uuid_reserva: string;
  uuid_usuario: string;
  titulo: string;
  mensagem: string;
}

/**
 * Aviso ao morador que fez a reserva quando o admin ou o super a cancela,
 * aprova ou recusa (change `reservas-de-espacos`, design D6), ou a faz em
 * nome dele (change `reserva-pela-administracao`, design D7): a notificação
 * `ALERTA_SISTEMA` vai na transação da decisão; o push, depois do commit, e a
 * falha dele nunca desfaz a decisão.
 */
@Injectable()
export class AvisosReservaService {
  private readonly logger = new Logger(AvisosReservaService.name);

  constructor(
    private readonly notificacoes: NotificacoesService,
    private readonly push: PushService,
  ) {}

  /** Grava a notificação na transação da decisão. */
  async registrarEmTrx(
    evento: EventoAviso,
    reserva: Reserva,
    espacoNome: string,
    actorEmail: string,
    trx: Knex.Transaction,
  ): Promise<AvisoReserva> {
    const { titulo, mensagem } = textoDoAviso(
      evento,
      { ...periodoDaLinha(reserva), motivo: reserva.motivo },
      espacoNome,
    );

    await this.notificacoes.registrarAlertaEmTrx(
      { uuid_usuario: reserva.uuid_usuario, titulo, mensagem, actorEmail },
      trx,
    );

    return {
      uuid_reserva: reserva.uuid,
      uuid_usuario: reserva.uuid_usuario,
      titulo,
      mensagem,
    };
  }

  /**
   * Push do aviso, para chamar depois do commit, sem esperar: o `deep_link`
   * das reservas só vai aos aparelhos com app que conhece a tela (design
   * D6). A falha só vai para o log, sem dado pessoal.
   */
  enviarPush(aviso: AvisoReserva): void {
    const data = { tipo: TipoNotificacao.ALERTA_SISTEMA };

    Promise.resolve()
      .then(() =>
        this.push.sendToUser(
          aviso.uuid_usuario,
          { title: aviso.titulo, body: aviso.mensagem, data },
          {
            dataPorVersao: (versao) =>
              versaoMaiorOuIgual(versao, VERSAO_MINIMA_APP_RESERVAS)
                ? { ...data, deep_link: DEEP_LINK_MINHAS_RESERVAS }
                : data,
          },
        ),
      )
      .catch((erro: unknown) => {
        this.logger.warn(
          `Falha no push do aviso da reserva ${aviso.uuid_reserva} (${
            erro instanceof Error ? erro.name : 'erro desconhecido'
          }). A decisão e a notificação continuam gravadas.`,
        );
      });
  }
}
