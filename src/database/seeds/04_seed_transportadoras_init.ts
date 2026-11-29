import { v4 as uuidv4 } from 'uuid';
import type { Knex } from 'knex';
import { assertSafeEnvironment } from '../../common/database/assert-safe-environment.util';

export async function seed(knex: Knex): Promise<void> {
  assertSafeEnvironment('seed transportadoras_init');
  await knex('transportadoras').del();
  // O catálogo é por condomínio (card #220): o do seed fica no primeiro, como
  // as unidades do `01_seed_unidades_init.ts`.
  const UUID_CONDOMINIO = await knex('condominios')
    .select('uuid')
    .first()
    .then((row) => row?.uuid);

  await knex('transportadoras').insert([
    {
      uuid: uuidv4(),
      uuid_condominio: UUID_CONDOMINIO,
      nome: 'Correios',
      created_by: 'seed',
      updated_by: 'seed',
      deleted_at: null,
      deleted_by: null,
    },
    {
      uuid: uuidv4(),
      uuid_condominio: UUID_CONDOMINIO,
      nome: 'Amazon',
      created_by: 'seed',
      updated_by: 'seed',
      deleted_at: null,
      deleted_by: null,
    },
    {
      uuid: uuidv4(),
      uuid_condominio: UUID_CONDOMINIO,
      nome: 'Mercado Livre',
      created_by: 'seed',
      updated_by: 'seed',
      deleted_at: null,
      deleted_by: null,
    },
    // {
    //   uuid: uuidv4(),
    //   uuid_condominio: UUID_CONDOMINIO,
    //   nome: 'Shopee',
    //   created_by: 'seed',
    //   updated_by: 'seed',
    //   deleted_at: null,
    //   deleted_by: null,
    // },
    // {
    //   uuid: uuidv4(),
    //   uuid_condominio: UUID_CONDOMINIO,
    //   nome: 'Jadlog',
    //   created_by: 'seed',
    //   updated_by: 'seed',
    //   deleted_at: null,
    //   deleted_by: null,
    // },
    // {
    //   uuid: uuidv4(),
    //   uuid_condominio: UUID_CONDOMINIO,
    //   nome: 'Loggi',
    //   created_by: 'seed',
    //   updated_by: 'seed',
    //   deleted_at: null,
    //   deleted_by: null,
    // },
    // {
    //   uuid: uuidv4(),
    //   uuid_condominio: UUID_CONDOMINIO,
    //   nome: 'Total Express',
    //   created_by: 'seed',
    //   updated_by: 'seed',
    //   deleted_at: null,
    //   deleted_by: null,
    // },
    // {
    //   uuid: uuidv4(),
    //   uuid_condominio: UUID_CONDOMINIO,
    //   nome: 'Fedex',
    //   created_by: 'seed',
    //   updated_by: 'seed',
    //   deleted_at: null,
    //   deleted_by: null,
    // },
    // {
    //   uuid: uuidv4(),
    //   uuid_condominio: UUID_CONDOMINIO,
    //   nome: 'UPS',
    //   created_by: 'seed',
    //   updated_by: 'seed',
    //   deleted_at: null,
    //   deleted_by: null,
    // },
    // {
    //   uuid: uuidv4(),
    //   uuid_condominio: UUID_CONDOMINIO,
    //   nome: 'DHL',
    //   created_by: 'seed',
    //   updated_by: 'seed',
    //   deleted_at: null,
    //   deleted_by: null,
    // },
    // {
    //   uuid: uuidv4(),
    //   uuid_condominio: UUID_CONDOMINIO,
    //   nome: 'Outra',
    //   created_by: 'seed',
    //   updated_by: 'seed',
    //   deleted_at: null,
    //   deleted_by: null,
    // },
  ]);
}
