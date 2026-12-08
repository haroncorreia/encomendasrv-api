import type { Knex } from 'knex';
import { assertSafeEnvironment } from '../../common/database/assert-safe-environment.util';
import { ChaveModulo } from '../../modulos/catalogo-modulos';
import { semearEspacosIniciais } from '../../reservas/espacos-iniciais';

const MODULO: ChaveModulo = 'reservas';

/**
 * Reservas no condomínio do seed (change `reservas-de-espacos`, design D8):
 * os espaços iniciais do Recanto Verde, pela mesma função do script
 * `reservas:espacos-iniciais`, e o módulo `reservas` ligado, para os e2e e o
 * Playwright terem espaços. Roda depois dos seeds de condomínio e usuários.
 */
export async function seed(knex: Knex): Promise<void> {
  assertSafeEnvironment('seed reservas_init');

  const condominio = await knex('condominios')
    .whereNull('deleted_at')
    .orderBy('created_at', 'asc')
    .first<{ uuid: string } | undefined>('uuid');

  if (!condominio) {
    throw new Error(
      'Seed de reservas: nenhum condomínio no banco (o seed de condomínios roda antes).',
    );
  }

  await semearEspacosIniciais(knex, condominio.uuid);

  await knex('condominio_modulos')
    .insert({
      uuid_condominio: condominio.uuid,
      modulo: MODULO,
      ativo: true,
      created_by: 'seed',
      updated_by: 'seed',
    })
    .onConflict(['uuid_condominio', 'modulo'])
    .merge(['ativo', 'updated_by']);
}
