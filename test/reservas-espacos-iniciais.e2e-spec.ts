import { randomUUID } from 'crypto';
import knexFactory, { Knex } from 'knex';
import { assertBancoDeTeste } from '../src/common/database/assert-banco-de-teste.util';
import { semearEspacosIniciais } from '../src/reservas/espacos-iniciais';

/** Colunas de regra, para comparar os espaços com a spec. */
const REGRAS = [
  'nome',
  'modo',
  'ativo',
  'hora_abertura',
  'hora_fechamento',
  'duracao_bloco_minutos',
  'antecedencia_min_dias',
  'antecedencia_max_dias',
  'limite_tipo',
  'limite_valor',
  'quem_pode_reservar',
  'requer_aprovacao',
  'capacidade_pessoas',
  'taxa_valor',
  'prazo_cancelamento_sem_taxa_dias',
  'observacoes',
  // Change `termos-de-uso-por-espaco` (card #307): os espaços iniciais
  // começam sem termos de uso.
  'termos_uso',
  'created_by',
];

const QUADRA = {
  modo: 'horario',
  ativo: 1,
  hora_abertura: '06:00:00',
  hora_fechamento: '22:00:00',
  duracao_bloco_minutos: 60,
  antecedencia_min_dias: 1,
  antecedencia_max_dias: 30,
  limite_tipo: 'horas_por_dia',
  limite_valor: 1,
  quem_pode_reservar: 'proprietario',
  requer_aprovacao: 0,
  capacidade_pessoas: null,
  taxa_valor: null,
  prazo_cancelamento_sem_taxa_dias: null,
  observacoes: null,
  termos_uso: null,
  created_by: 'system',
};

/**
 * Espaços iniciais do Recanto Verde (change `reservas-de-espacos`, tarefa
 * 5.1, design D8, spec `espacos-reservaveis`, "Espaços iniciais do Recanto
 * Verde"): a função do script `reservas:espacos-iniciais`, rodada no banco de
 * teste num condomínio criado aqui.
 */
describe('Reservas: espaços iniciais do Recanto Verde (integração)', () => {
  let knex: Knex;
  const condominio = randomUUID();

  const espacos = () =>
    knex('espacos')
      .where({ uuid_condominio: condominio })
      .orderBy('nome')
      .select(REGRAS);

  /**
   * Histórico das informações dos espaços do condomínio (change
   * `ciencia-da-taxa-na-reserva`, card #308), na ordem do nome do espaço e
   * do registro.
   */
  const historico = () =>
    knex('espaco_historico_informacoes as h')
      .join('espacos as e', 'e.uuid', 'h.uuid_espaco')
      .where('e.uuid_condominio', condominio)
      .orderBy('e.nome')
      .orderBy('h.id')
      .select(
        'e.nome',
        'h.uuid',
        'h.uuid_condominio',
        'h.taxa_valor',
        'h.prazo_cancelamento_sem_taxa_dias',
        'h.termos_uso',
        'h.created_by',
      );

  /** Bloqueios do salão como DD/MM, com a marca de anual e o motivo. */
  const bloqueiosDoSalao = async () =>
    (
      await knex('espaco_bloqueios as b')
        .join('espacos as e', 'e.uuid', 'b.uuid_espaco')
        .where('b.uuid_condominio', condominio)
        .where('e.nome', 'Salão de festas')
        .orderByRaw("DATE_FORMAT(b.data_inicio, '%m%d')")
        .select(
          knex.raw("DATE_FORMAT(b.data_inicio, '%d/%m') as inicio"),
          knex.raw("DATE_FORMAT(b.data_fim, '%d/%m') as fim"),
          'b.recorrente_anual',
          'b.motivo',
          'b.created_by',
        )
    ).map((b) => ({ ...b }));

  beforeAll(async () => {
    assertBancoDeTeste(process.env, 'e2e dos espaços iniciais de reservas');

    knex = knexFactory({
      client: 'mysql2',
      connection: {
        host: process.env.DB_HOST || 'localhost',
        port: Number(process.env.DB_PORT) || 3306,
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASSWORD || '',
        database: process.env.DB_NAME || '',
      },
    });

    await knex('condominios').insert({
      uuid: condominio,
      nome: `Espaços iniciais e2e ${condominio.slice(0, 8)}`,
      created_by: 'e2e-espacos-iniciais',
      updated_by: 'e2e-espacos-iniciais',
    });
  });

  afterAll(async () => {
    await knex('espaco_bloqueios').where({ uuid_condominio: condominio }).del();
    // O histórico (card #308) tem FK RESTRICT para espaços e condomínios.
    await knex('espaco_historico_informacoes')
      .where({ uuid_condominio: condominio })
      .del();
    await knex('espacos').where({ uuid_condominio: condominio }).del();
    await knex('condominios').where({ uuid: condominio }).del();
    await knex.destroy();
  });

  it('Condomínio novo começa sem espaços', async () => {
    expect(await espacos()).toEqual([]);
  });

  it('Espaços criados: os seis do regimento, com as regras da spec, e o resumo do que criou', async () => {
    const resumo = await semearEspacosIniciais(knex, condominio, 2026);

    expect(resumo).toEqual({
      espacosCriados: [
        'Salão de festas',
        'Quadra de tênis',
        'Quadra poliesportiva',
        'Quadra de areia',
        'Paredão',
        'Academia',
      ],
      espacosExistentes: [],
      bloqueiosCriados: ['24/12', '25/12', '31/12', '01/01'],
      bloqueiosExistentes: [],
    });

    expect(await espacos()).toEqual([
      {
        ...QUADRA,
        nome: 'Academia',
        modo: 'livre',
        hora_abertura: null,
        hora_fechamento: null,
        duracao_bloco_minutos: null,
        antecedencia_min_dias: null,
        antecedencia_max_dias: null,
        limite_tipo: null,
        limite_valor: null,
        quem_pode_reservar: null,
      },
      { ...QUADRA, nome: 'Paredão', hora_abertura: '07:00:00' },
      // A quadra de areia tem as mesmas regras da de tênis.
      { ...QUADRA, nome: 'Quadra de areia' },
      { ...QUADRA, nome: 'Quadra de tênis' },
      { ...QUADRA, nome: 'Quadra poliesportiva' },
      {
        ...QUADRA,
        nome: 'Salão de festas',
        modo: 'dia_inteiro',
        hora_abertura: null,
        hora_fechamento: null,
        duracao_bloco_minutos: null,
        antecedencia_min_dias: 2,
        antecedencia_max_dias: 150,
        limite_tipo: 'reservas_ativas',
        limite_valor: 1,
        quem_pode_reservar: 'proprietario_e_locatario',
        capacidade_pessoas: 80,
        // Taxa do regimento (card #306): o prazo exige taxa maior que zero.
        taxa_valor: '273.00',
        prazo_cancelamento_sem_taxa_dias: 21,
      },
    ]);
  });

  /**
   * Card #308 (change `ciencia-da-taxa-na-reserva`, tarefa 1.6, spec
   * `espacos-reservaveis`, "Quando o histórico do espaço é gravado", "Espaço
   * criado"): cada espaço inicial nasce com um registro no histórico.
   */
  it('Espaço criado: cada espaço inicial tem um registro no histórico, no condomínio dele, com os valores com que nasceu e a autoria do procedimento', async () => {
    const semInformacoes = {
      uuid_condominio: condominio,
      taxa_valor: null,
      prazo_cancelamento_sem_taxa_dias: null,
      termos_uso: null,
      created_by: 'system',
    };

    expect(
      (await historico()).map(({ uuid: _uuid, ...resto }) => resto),
    ).toEqual([
      { ...semInformacoes, nome: 'Academia' },
      { ...semInformacoes, nome: 'Paredão' },
      { ...semInformacoes, nome: 'Quadra de areia' },
      { ...semInformacoes, nome: 'Quadra de tênis' },
      { ...semInformacoes, nome: 'Quadra poliesportiva' },
      {
        ...semInformacoes,
        nome: 'Salão de festas',
        taxa_valor: '273.00',
        prazo_cancelamento_sem_taxa_dias: 21,
      },
    ]);
  });

  it('Bloqueios anuais do salão: 24/12, 25/12, 31/12 e 01/01, de um dia cada', async () => {
    const anual = (dia: string, motivo: string) => ({
      inicio: dia,
      fim: dia,
      recorrente_anual: 1,
      motivo,
      created_by: 'system',
    });

    expect(await bloqueiosDoSalao()).toEqual([
      anual('01/01', 'Ano-Novo'),
      anual('24/12', 'Véspera de Natal'),
      anual('25/12', 'Natal'),
      anual('31/12', 'Véspera de Ano-Novo'),
    ]);
  });

  it('Rodar duas vezes: um único espaço de cada nome, um único bloqueio de cada data e um único registro de histórico de cada espaço', async () => {
    const antes = {
      espacos: await espacos(),
      bloqueios: await bloqueiosDoSalao(),
      historico: await historico(),
    };
    expect(antes.historico).toHaveLength(6);

    const resumo = await semearEspacosIniciais(knex, condominio, 2027);

    expect(resumo).toEqual({
      espacosCriados: [],
      espacosExistentes: [
        'Salão de festas',
        'Quadra de tênis',
        'Quadra poliesportiva',
        'Quadra de areia',
        'Paredão',
        'Academia',
      ],
      bloqueiosCriados: [],
      bloqueiosExistentes: ['24/12', '25/12', '31/12', '01/01'],
    });
    expect({
      espacos: await espacos(),
      bloqueios: await bloqueiosDoSalao(),
      historico: await historico(),
    }).toEqual(antes);
  });

  it('completa o que falta sem mexer no que o admin ajustou', async () => {
    await knex('espacos')
      .where({ uuid_condominio: condominio, nome: 'Quadra de tênis' })
      .update({ hora_abertura: '05:00:00' });
    const salao = await knex('espacos')
      .where({ uuid_condominio: condominio, nome: 'Salão de festas' })
      .first('uuid');
    await knex('espaco_bloqueios')
      .where({ uuid_espaco: salao.uuid })
      .whereRaw("DATE_FORMAT(data_inicio, '%m-%d') = '12-25'")
      .del();
    const academia = knex('espacos').where({
      uuid_condominio: condominio,
      nome: 'Academia',
    });
    // O histórico (card #308) tem FK RESTRICT para o espaço: sai antes.
    await knex('espaco_historico_informacoes')
      .whereIn('uuid_espaco', academia.clone().select('uuid'))
      .del();
    await academia.del();
    const historicoAntes = await historico();

    const resumo = await semearEspacosIniciais(knex, condominio, 2026);

    expect(resumo.espacosCriados).toEqual(['Academia']);
    expect(resumo.bloqueiosCriados).toEqual(['25/12']);
    expect(
      await knex('espacos')
        .where({ uuid_condominio: condominio, nome: 'Quadra de tênis' })
        .first('hora_abertura'),
    ).toEqual({ hora_abertura: '05:00:00' });
    // Só a academia recriada ganha registro; o ajuste do admin feito direto
    // no banco não é taxa, prazo nem termos.
    const historicoDepois = await historico();
    expect(historicoDepois).toHaveLength(6);
    expect(historicoDepois.filter((r) => r.nome !== 'Academia')).toEqual(
      historicoAntes,
    );
    expect(historicoDepois.filter((r) => r.nome === 'Academia')).toMatchObject([
      { taxa_valor: null, created_by: 'system' },
    ]);
  });

  it('condomínio inexistente ou excluído: erro, sem gravar nada', async () => {
    const outro = randomUUID();

    await expect(semearEspacosIniciais(knex, outro, 2026)).rejects.toThrow(
      `Condomínio ${outro} não encontrado ou excluído.`,
    );
    expect(await knex('espacos').where({ uuid_condominio: outro })).toEqual([]);
  });
});
