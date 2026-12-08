import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { agoraLocal, DataHoraLocal } from '../common/tempo/hora-local';
import { Relogio } from '../common/tempo/relogio';
import { KNEX_CONNECTION } from '../database/database.constants';

/** Padrão da coluna `condominios.fuso_horario`. */
const FUSO_PADRAO = 'America/Rio_Branco';

/**
 * "Agora" na hora local de um condomínio (change `reservas-de-espacos`,
 * design D1 e D2): o único ponto em que o instante vira data e hora locais,
 * com o `Relogio` injetável para os testes fixarem o "agora".
 */
@Injectable()
export class TempoCondominioService {
  constructor(
    @Inject(KNEX_CONNECTION) private readonly knex: Knex,
    private readonly relogio: Relogio,
  ) {}

  async fusoDe(
    uuidCondominio: string,
    trx?: Knex.Transaction,
  ): Promise<string> {
    const condominio = await (trx ?? this.knex)('condominios')
      .where({ uuid: uuidCondominio })
      .first<{ fuso_horario: string } | undefined>('fuso_horario');

    return condominio?.fuso_horario ?? FUSO_PADRAO;
  }

  async agoraNo(
    uuidCondominio: string,
    trx?: Knex.Transaction,
  ): Promise<DataHoraLocal> {
    return agoraLocal(await this.fusoDe(uuidCondominio, trx), this.relogio);
  }
}
