import knexFactory from 'knex';
import configuracoes from '../knexfile';
import {
  ResumoEspacosIniciais,
  semearEspacosIniciais,
} from '../src/reservas/espacos-iniciais';

/**
 * Espaços iniciais do Recanto Verde (change `reservas-de-espacos`, design
 * D8): cria, num condomínio, os espaços e os bloqueios anuais do salão do
 * regimento que ainda não existem, numa transação, e imprime o resumo.
 * Idempotente: pode rodar de novo, e o que já existe (inclusive ajustado pelo
 * admin) fica como está. Não liga o módulo `reservas`: quem liga é o `super`.
 *
 * Uso: `npm run reservas:espacos-iniciais -- --condominio <uuid>`
 * O banco e o ambiente seguem o `knexfile.ts`, como no `migrate:latest`:
 * `.env` e `NODE_ENV` (padrão `development`), ou `--env test` com o
 * `.env.test`.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const USO =
  'Uso: npm run reservas:espacos-iniciais -- --condominio <uuid> [--env <ambiente do knexfile>]';

/** Valor de `--nome <valor>` ou `--nome=<valor>`. */
function argumento(nome: string): string | undefined {
  const args = process.argv.slice(2);
  const comIgual = args.find((arg) => arg.startsWith(`--${nome}=`));
  if (comIgual) {
    return comIgual.slice(nome.length + 3);
  }
  const indice = args.indexOf(`--${nome}`);
  return indice >= 0 ? args[indice + 1] : undefined;
}

const lista = (itens: string[]) =>
  `(${itens.length}): ${itens.length ? itens.join(', ') : 'nenhum'}`;

function imprimir(resumo: ResumoEspacosIniciais): void {
  console.log(`  Espaços criados ${lista(resumo.espacosCriados)}`);
  console.log(`  Espaços que já existiam ${lista(resumo.espacosExistentes)}`);
  console.log(
    `  Bloqueios anuais do salão criados ${lista(resumo.bloqueiosCriados)}`,
  );
  console.log(
    `  Bloqueios anuais do salão que já existiam ${lista(resumo.bloqueiosExistentes)}`,
  );
}

async function main(): Promise<void> {
  const condominio = argumento('condominio');
  if (!condominio || !UUID.test(condominio)) {
    console.error(
      condominio ? `"${condominio}" não é um uuid de condomínio.\n${USO}` : USO,
    );
    process.exitCode = 1;
    return;
  }

  const ambiente = argumento('env') ?? process.env.NODE_ENV ?? 'development';
  const configuracao = configuracoes[ambiente];
  if (!configuracao) {
    console.error(`Ambiente "${ambiente}" não existe no knexfile.ts.\n${USO}`);
    process.exitCode = 1;
    return;
  }

  const knex = knexFactory(configuracao);
  try {
    const resumo = await semearEspacosIniciais(knex, condominio);
    const { nome } = await knex('condominios')
      .where({ uuid: condominio })
      .first('nome');

    console.log(
      `Espaços iniciais do Recanto Verde em "${nome}" (${condominio}), ambiente ${ambiente}:`,
    );
    imprimir(resumo);
    console.log(
      'O módulo "reservas" não foi alterado: quem o liga é o super, na Plataforma.',
    );
  } finally {
    await knex.destroy();
  }
}

main().catch((erro: unknown) => {
  console.error(erro instanceof Error ? erro.message : erro);
  process.exitCode = 1;
});
