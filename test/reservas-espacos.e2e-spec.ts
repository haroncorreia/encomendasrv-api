import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { Knex } from 'knex';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { KNEX_CONNECTION } from '../src/database/database.constants';
import {
  criarFixtureDoisCondominios,
  FixtureDoisCondominios,
  inserirUsuarioFixture,
  removerFixtureDoisCondominios,
  tokenDoUsuarioFixture,
} from './utils/e2e-dois-condominios';
import {
  definirModuloReservas,
  fotografarModuloReservas,
  FotoModuloReservas,
  inserirEspacoE2E,
  novoRegistroReservas,
  removerReservasE2E,
  restaurarModuloReservas,
} from './utils/e2e-reservas';

const BASE_URL = '/reservas/espacos';

const MENSAGEM_403_PERFIL =
  'Recurso não permitido para o seu perfil de usuário.';
const MENSAGEM_403_CRIAR_OUTRO =
  'Seu perfil não possui permissão para criar espaços em outro condomínio.';
const MENSAGEM_403_OUTRO =
  'Seu perfil não possui permissão para acessar espaços de outro condomínio.';
const MENSAGEM_409_NOME = 'Já existe um espaço com este nome no condomínio.';
const MENSAGEM_400_SUPER_SEM_CONDOMINIO =
  'Informe o condomínio (uuid_condominio).';
const MENSAGEM_400_EXIBIR_QUEM_RESERVOU =
  'O campo exibir_quem_reservou deve ser verdadeiro ou falso.';

/** Campos do espaço para todos os perfis. */
const CAMPOS_ESPACO = [
  'uuid',
  'uuid_condominio',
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
  // Change `exibir-quem-reservou-por-espaco` (card #280).
  'exibir_quem_reservou',
  'capacidade_pessoas',
  'taxa_valor',
  'prazo_cancelamento_sem_taxa_dias',
  'observacoes',
];
/** Autoria, só para quem gere os espaços (admin e super). */
const CAMPOS_AUTORIA = ['created_at', 'created_by', 'updated_at', 'updated_by'];

interface EspacoResposta {
  uuid: string;
  uuid_condominio: string;
  nome: string;
  ativo: boolean;
  [campo: string]: unknown;
}

/**
 * Espaços reserváveis (change `reservas-de-espacos`, tarefas 2.2 e 2.4, specs
 * `espacos-reservaveis` e `isolamento-multitenant-reservas`), com a fixture de
 * dois condomínios: o B é o da fixture, com o módulo ligado; o A é o do seed,
 * com o módulo como o seed o deixou durante o arquivo e restaurado no fim.
 */
describe('Reservas: espaços (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let jwtService: JwtService;
  let configService: ConfigService;
  let fx: FixtureDoisCondominios;
  const registro = novoRegistroReservas();
  const fotos: FotoModuloReservas[] = [];

  let moradorBToken: string;

  const http = () => request(app.getHttpServer());
  const comToken = (token: string, req: request.Test) =>
    req.set('Authorization', `Bearer ${token}`);

  const listar = (token: string, query = '') =>
    comToken(token, http().get(`${BASE_URL}${query}`));
  const criar = (token: string, corpo: object) =>
    comToken(token, http().post(BASE_URL).send(corpo));
  const alterar = (token: string, uuid: string, corpo: object) =>
    comToken(token, http().patch(`${BASE_URL}/${uuid}`).send(corpo));

  let sequencia = 0;
  const nomeNovo = (rotulo: string) => {
    sequencia += 1;
    return `E2E ${rotulo} ${sequencia}`;
  };

  /** Corpo de uma quadra válida, com nome único. */
  const quadra = (rotulo: string, extra: object = {}) => ({
    nome: nomeNovo(rotulo),
    modo: 'horario',
    hora_abertura: '06:00',
    hora_fechamento: '22:00',
    duracao_bloco_minutos: 60,
    antecedencia_min_dias: 1,
    antecedencia_max_dias: 30,
    limite_tipo: 'horas_por_dia',
    limite_valor: 1,
    quem_pode_reservar: 'proprietario',
    ...extra,
  });

  /**
   * Corpo completo que o web 1.5.0 envia (`NovoEspacoInput` da tag v1.5.0):
   * todos os campos que ele conhece, sem `exibir_quem_reservou`.
   */
  const corpoDoWeb150 = (rotulo: string) =>
    quadra(rotulo, {
      ativo: true,
      requer_aprovacao: false,
      capacidade_pessoas: 4,
      taxa_valor: null,
      prazo_cancelamento_sem_taxa_dias: null,
      observacoes: null,
    });

  const registrar = (res: request.Response) => {
    const uuid = (res.body as { uuid?: string }).uuid;
    if (uuid) {
      registro.espacos.push(uuid);
    }
    return res;
  };

  const espacoNoBanco = (uuid: string) =>
    knex('espacos').where({ uuid }).first();

  const auditoriaDe = (uuid: string) =>
    knex('auditoria')
      .where('description', 'like', `%${uuid}%`)
      .orderBy('created_at', 'asc')
      .select<
        { method: string; user_mail: string; description: string }[]
      >('method', 'user_mail', 'description');

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();

    knex = app.get<Knex>(KNEX_CONNECTION);
    jwtService = app.get(JwtService);
    configService = app.get(ConfigService);
    fx = await criarFixtureDoisCondominios(knex, jwtService, configService);

    fotos.push(await fotografarModuloReservas(knex, fx.condominioA.uuid));
    await definirModuloReservas(knex, fx.condominioA.uuid, true);
    await definirModuloReservas(knex, fx.condominioB.uuid, true);

    moradorBToken = tokenDoUsuarioFixture(
      jwtService,
      configService,
      fx.b.moradorAtivo,
    );
  });

  afterAll(async () => {
    if (fx) {
      await removerReservasE2E(knex, registro);
      for (const foto of fotos) {
        await restaurarModuloReservas(knex, foto);
      }
      await removerFixtureDoisCondominios(knex, fx);
    }
    await app.close();
    await knex.destroy();
  });

  describe('POST /reservas/espacos', () => {
    it('Admin cria um espaço: 201 no condomínio do admin, com aprovação desligada e ativo por padrão, e auditoria', async () => {
      const corpo = quadra('Quadra de tênis', {
        capacidade_pessoas: 4,
        taxa_valor: 25.5,
        observacoes: 'Usar calçado adequado.',
      });

      const res = registrar(await criar(fx.tokens.adminB, corpo).expect(201));

      expect(Object.keys(res.body as object).sort()).toEqual(
        [...CAMPOS_ESPACO, ...CAMPOS_AUTORIA].sort(),
      );
      expect(res.body).toMatchObject({
        ...corpo,
        uuid_condominio: fx.condominioB.uuid,
        ativo: true,
        requer_aprovacao: false,
        exibir_quem_reservou: false,
        taxa_valor: 25.5,
        prazo_cancelamento_sem_taxa_dias: null,
        created_by: fx.b.admin.email,
      });
      expect(await espacoNoBanco(res.body.uuid as string)).toMatchObject({
        uuid_condominio: fx.condominioB.uuid,
        hora_abertura: '06:00:00',
        requer_aprovacao: 0,
        exibir_quem_reservou: 0,
      });
      expect(await auditoriaDe(res.body.uuid as string)).toEqual([
        {
          method: 'POST',
          user_mail: fx.b.admin.email,
          description: `Espaço criado. (uuid: ${res.body.uuid})`,
        },
      ]);
    });

    it('Quem reservou oculto por padrão: o corpo completo do web 1.5.0, sem exibir_quem_reservou, continua 201 com a opção desligada', async () => {
      const res = registrar(
        await criar(fx.tokens.adminB, corpoDoWeb150('Web 1.5.0')).expect(201),
      );

      expect(res.body).toMatchObject({ exibir_quem_reservou: false });
      expect(await espacoNoBanco(res.body.uuid as string)).toMatchObject({
        exibir_quem_reservou: 0,
      });
    });

    it('Admin cria a quadra mostrando quem reservou: 201 com a opção ligada', async () => {
      const res = registrar(
        await criar(
          fx.tokens.adminB,
          quadra('Quadra visível', { exibir_quem_reservou: true }),
        ).expect(201),
      );

      expect(res.body).toMatchObject({ exibir_quem_reservou: true });
      expect(await espacoNoBanco(res.body.uuid as string)).toMatchObject({
        exibir_quem_reservou: 1,
      });
    });

    it('espaço de uso livre aceita a opção (sem efeito, porque não tem blocos)', async () => {
      const res = registrar(
        await criar(fx.tokens.adminB, {
          nome: nomeNovo('Academia visível'),
          modo: 'livre',
          exibir_quem_reservou: true,
        }).expect(201),
      );

      expect(res.body).toMatchObject({
        modo: 'livre',
        exibir_quem_reservou: true,
      });
    });

    it('Valor inválido: exibir_quem_reservou "sim" dá 400 sem gravar nada', async () => {
      const corpo = quadra('Opção inválida', { exibir_quem_reservou: 'sim' });

      const res = await criar(fx.tokens.adminB, corpo).expect(400);

      expect(res.body.message).toEqual([MENSAGEM_400_EXIBIR_QUEM_RESERVOU]);
      expect(
        await knex('espacos').where({ nome: corpo.nome }).first(),
      ).toBeUndefined();
    });

    it('Salão de dia inteiro: o horário enviado é ignorado (gravado nulo)', async () => {
      const res = registrar(
        await criar(fx.tokens.adminB, {
          nome: nomeNovo('Salão'),
          modo: 'dia_inteiro',
          hora_abertura: '08:00',
          hora_fechamento: '20:00',
          duracao_bloco_minutos: 60,
          antecedencia_min_dias: 2,
          antecedencia_max_dias: 150,
          limite_tipo: 'reservas_ativas',
          limite_valor: 1,
          quem_pode_reservar: 'proprietario_e_locatario',
          capacidade_pessoas: 80,
          // O prazo exige taxa maior que zero (card #306).
          taxa_valor: 273,
          prazo_cancelamento_sem_taxa_dias: 21,
        }).expect(201),
      );

      expect(res.body).toMatchObject({
        modo: 'dia_inteiro',
        hora_abertura: null,
        hora_fechamento: null,
        duracao_bloco_minutos: null,
      });
    });

    it('Academia de uso livre: sem regras, e as enviadas são ignoradas', async () => {
      const res = registrar(
        await criar(fx.tokens.adminB, {
          nome: nomeNovo('Academia'),
          modo: 'livre',
          antecedencia_min_dias: 1,
        }).expect(201),
      );

      expect(res.body).toMatchObject({
        modo: 'livre',
        antecedencia_min_dias: null,
        limite_tipo: null,
        quem_pode_reservar: null,
        requer_aprovacao: false,
      });
    });

    it.each<[string, object, string[]]>([
      [
        'Modo horário sem horário de funcionamento',
        {
          hora_abertura: undefined,
          hora_fechamento: undefined,
          duracao_bloco_minutos: undefined,
        },
        [
          'Informe a hora de abertura (HH:MM) do espaço de modo horário.',
          'Informe a hora de fechamento (HH:MM) do espaço de modo horário.',
          'Informe a duração do bloco, em minutos, do espaço de modo horário.',
        ],
      ],
      [
        'Antecedência mínima maior que a máxima',
        { antecedencia_min_dias: 10, antecedencia_max_dias: 5 },
        ['A antecedência mínima não pode ser maior que a máxima.'],
      ],
      [
        'fechamento antes da abertura',
        { hora_abertura: '22:00', hora_fechamento: '06:00' },
        ['A hora de fechamento deve ser posterior à hora de abertura.'],
      ],
      [
        'intervalo sem nenhum bloco',
        { hora_fechamento: '06:30' },
        ['O horário de funcionamento precisa comportar ao menos um bloco.'],
      ],
      [
        'limite zero',
        { limite_valor: 0 },
        ['O valor do limite deve ser um número inteiro de 1 a 999.'],
      ],
    ])('%s: 400 sem gravar nada', async (_rotulo, mudanca, mensagens) => {
      const corpo = quadra('Inválido', mudanca);

      const res = await criar(fx.tokens.adminB, corpo).expect(400);

      expect(res.body.message).toEqual(mensagens);
      expect(
        await knex('espacos').where({ nome: corpo.nome }).first(),
      ).toBeUndefined();
    });

    it('Nome repetido no mesmo condomínio: 409 sem gravar, mesmo com outra caixa', async () => {
      const corpo = quadra('Repetido');
      registrar(await criar(fx.tokens.adminB, corpo).expect(201));

      const res = await criar(fx.tokens.adminB, {
        ...corpo,
        nome: corpo.nome.toUpperCase(),
      }).expect(409);

      expect(res.body.message).toBe(MENSAGEM_409_NOME);
      expect(
        await knex('espacos')
          .where({ uuid_condominio: fx.condominioB.uuid, nome: corpo.nome })
          .count({ total: '*' }),
      ).toEqual([{ total: 1 }]);
    });

    it('o mesmo nome em outro condomínio é aceito', async () => {
      const corpo = quadra('Dois condomínios');
      registrar(await criar(fx.tokens.adminB, corpo).expect(201));

      const res = registrar(await criar(fx.tokens.adminA, corpo).expect(201));
      expect(res.body.uuid_condominio).toBe(fx.condominioA.uuid);
    });

    it('admin com uuid_condominio de outro condomínio: 403 sem gravar', async () => {
      const corpo = quadra('Outro condomínio', {
        uuid_condominio: fx.condominioA.uuid,
      });

      const res = await criar(fx.tokens.adminB, corpo).expect(403);

      expect(res.body.message).toBe(MENSAGEM_403_CRIAR_OUTRO);
      expect(
        await knex('espacos').where({ nome: corpo.nome }).first(),
      ).toBeUndefined();
    });

    it('super com uuid_condominio: 201 no condomínio informado', async () => {
      const res = registrar(
        await criar(
          fx.tokens.super,
          quadra('Do super', { uuid_condominio: fx.condominioB.uuid }),
        ).expect(201),
      );

      expect(res.body.uuid_condominio).toBe(fx.condominioB.uuid);
    });

    it('super sem uuid_condominio, com mais de um condomínio: 400', async () => {
      const res = await criar(fx.tokens.super, quadra('Super sem')).expect(400);

      expect(res.body.message).toBe(MENSAGEM_400_SUPER_SEM_CONDOMINIO);
    });

    it.each<[string, () => string]>([
      ['morador', () => moradorBToken],
      ['portaria', () => fx.tokens.portariaB],
    ])('%s: 403', async (_rotulo, token) => {
      const res = await criar(token(), quadra('Perfil')).expect(403);
      expect(res.body.message).toBe(MENSAGEM_403_PERFIL);
    });
  });

  describe('PATCH /reservas/espacos/:id', () => {
    let espacoB: string;

    beforeAll(async () => {
      espacoB = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: nomeNovo('Alterável'),
      });
    });

    it('Admin altera as regras: 200 com as regras novas e auditoria', async () => {
      const res = await alterar(fx.tokens.adminB, espacoB, {
        antecedencia_max_dias: 60,
        requer_aprovacao: true,
      }).expect(200);

      expect(res.body).toMatchObject({
        uuid: espacoB,
        antecedencia_max_dias: 60,
        requer_aprovacao: true,
        hora_abertura: '06:00',
        updated_by: fx.b.admin.email,
      });
      expect(await auditoriaDe(espacoB)).toContainEqual({
        method: 'PATCH',
        user_mail: fx.b.admin.email,
        description: `Espaço alterado. (uuid: ${espacoB})`,
      });
    });

    describe('exibir_quem_reservou', () => {
      let visivel: string;

      beforeAll(async () => {
        visivel = await inserirEspacoE2E(knex, registro, {
          uuidCondominio: fx.condominioB.uuid,
          nome: nomeNovo('Quadra para ligar'),
        });
      });

      const opcaoNoBanco = async (uuid: string) =>
        (await espacoNoBanco(uuid)).exibir_quem_reservou as number;

      it('Admin liga a opção: 200 com a opção ligada; um PATCH seguinte sem o campo não a altera', async () => {
        const ligou = await alterar(fx.tokens.adminB, visivel, {
          exibir_quem_reservou: true,
        }).expect(200);
        expect(ligou.body).toMatchObject({
          uuid: visivel,
          exibir_quem_reservou: true,
        });
        expect(await opcaoNoBanco(visivel)).toBe(1);

        // PATCH como o do web 1.5.0: só os campos que ele conhece.
        const outro = await alterar(fx.tokens.adminB, visivel, {
          observacoes: 'Sem mexer na opção.',
          requer_aprovacao: false,
          ativo: true,
        }).expect(200);
        expect(outro.body).toMatchObject({
          observacoes: 'Sem mexer na opção.',
          exibir_quem_reservou: true,
        });
        expect(await opcaoNoBanco(visivel)).toBe(1);
      });

      it('Admin desliga a opção: 200 com a opção desligada', async () => {
        await alterar(fx.tokens.adminB, visivel, {
          exibir_quem_reservou: true,
        }).expect(200);

        const res = await alterar(fx.tokens.adminB, visivel, {
          exibir_quem_reservou: false,
        }).expect(200);

        expect(res.body).toMatchObject({ exibir_quem_reservou: false });
        expect(await opcaoNoBanco(visivel)).toBe(0);
      });

      it('super liga a opção em espaço de qualquer condomínio: 200', async () => {
        const res = await alterar(fx.tokens.super, visivel, {
          exibir_quem_reservou: true,
        }).expect(200);

        expect(res.body).toMatchObject({ exibir_quem_reservou: true });
        expect(await opcaoNoBanco(visivel)).toBe(1);
      });

      it('Valor inválido: "sim" dá 400 sem gravar nada', async () => {
        const antes = await espacoNoBanco(visivel);

        const res = await alterar(fx.tokens.adminB, visivel, {
          exibir_quem_reservou: 'sim',
        }).expect(400);

        expect(res.body.message).toEqual([MENSAGEM_400_EXIBIR_QUEM_RESERVOU]);
        expect(await espacoNoBanco(visivel)).toEqual(antes);
      });

      it.each<[string, () => string]>([
        ['morador', () => moradorBToken],
        ['portaria', () => fx.tokens.portariaB],
        ['admin de outro condomínio', () => fx.tokens.adminA],
      ])(
        '%s tenta ligar a opção: 403 sem gravar nada',
        async (_rotulo, token) => {
          await alterar(fx.tokens.adminB, visivel, {
            exibir_quem_reservou: false,
          }).expect(200);
          const antes = await espacoNoBanco(visivel);

          await alterar(token(), visivel, {
            exibir_quem_reservou: true,
          }).expect(403);

          expect(await espacoNoBanco(visivel)).toEqual(antes);
        },
      );
    });

    it('o PATCH valida o estado final: mínimo acima do máximo gravado dá 400', async () => {
      await alterar(fx.tokens.adminB, espacoB, {
        antecedencia_max_dias: 30,
      }).expect(200);

      const res = await alterar(fx.tokens.adminB, espacoB, {
        antecedencia_min_dias: 31,
      }).expect(400);

      expect(res.body.message).toEqual([
        'A antecedência mínima não pode ser maior que a máxima.',
      ]);
      expect(await espacoNoBanco(espacoB)).toMatchObject({
        antecedencia_min_dias: 1,
      });
    });

    it('livre passando a horário sem informar o horário: 400', async () => {
      const livre = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: nomeNovo('Livre'),
        modo: 'livre',
        hora_abertura: null,
        hora_fechamento: null,
        duracao_bloco_minutos: null,
      });

      await alterar(fx.tokens.adminB, livre, {
        modo: 'horario',
        antecedencia_min_dias: 1,
      }).expect(400);
      expect(await espacoNoBanco(livre)).toMatchObject({ modo: 'livre' });
    });

    it('Nome repetido ao renomear: 409', async () => {
      const outro = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: nomeNovo('Nome ocupado'),
      });
      const nomeOcupado = (await espacoNoBanco(outro)).nome as string;

      const res = await alterar(fx.tokens.adminB, espacoB, {
        nome: nomeOcupado,
      }).expect(409);

      expect(res.body.message).toBe(MENSAGEM_409_NOME);
    });

    it('Admin de outro condomínio: 403 e nada muda', async () => {
      const antes = await espacoNoBanco(espacoB);

      const res = await alterar(fx.tokens.adminA, espacoB, {
        ativo: false,
      }).expect(403);

      expect(res.body.message).toBe(MENSAGEM_403_OUTRO);
      expect(await espacoNoBanco(espacoB)).toEqual(antes);
    });

    it('super altera espaço de qualquer condomínio', async () => {
      await alterar(fx.tokens.super, espacoB, {
        observacoes: 'Alterado pelo super.',
      }).expect(200);
    });

    it('espaço inexistente: 404', async () => {
      await alterar(fx.tokens.adminB, '00000000-0000-4000-8000-000000000000', {
        ativo: false,
      }).expect(404);
    });

    it.each<[string, () => string]>([
      ['morador', () => moradorBToken],
      ['portaria', () => fx.tokens.portariaB],
    ])('%s: 403', async (_rotulo, token) => {
      await alterar(token(), espacoB, { ativo: false }).expect(403);
    });
  });

  /**
   * Taxa obrigatória com prazo de cancelamento (card #306, change
   * `exigir-taxa-com-prazo-de-cancelamento`, spec `espacos-reservaveis`): o
   * prazo exige taxa maior que zero, no estado final; a alteração que não traz
   * taxa nem prazo (como a de `ativo`) não é recusada por essa regra.
   */
  describe('Taxa obrigatória com prazo de cancelamento', () => {
    const MENSAGEM_400_TAXA_COM_PRAZO = [
      'Informe uma taxa de uso maior que zero para definir o prazo de cancelamento sem taxa.',
    ];

    it.each<[string, object]>([
      ['taxa nula', { taxa_valor: null }],
      ['sem a taxa no corpo', {}],
      ['taxa 0', { taxa_valor: 0 }],
    ])('POST com prazo e %s: 400 sem gravar', async (_rotulo, taxa) => {
      const corpo = quadra('Prazo sem taxa', {
        prazo_cancelamento_sem_taxa_dias: 21,
        ...taxa,
      });

      const res = await criar(fx.tokens.adminB, corpo).expect(400);

      expect(res.body.message).toEqual(MENSAGEM_400_TAXA_COM_PRAZO);
      expect(
        await knex('espacos').where({ nome: corpo.nome }).first(),
      ).toBeUndefined();
    });

    it('POST com taxa sem prazo: 201', async () => {
      const res = registrar(
        await criar(
          fx.tokens.adminB,
          quadra('Taxa sem prazo', { taxa_valor: 150 }),
        ).expect(201),
      );

      expect(res.body).toMatchObject({
        taxa_valor: 150,
        prazo_cancelamento_sem_taxa_dias: null,
      });
    });

    it('POST com taxa e prazo: 201', async () => {
      const res = registrar(
        await criar(
          fx.tokens.adminB,
          quadra('Taxa e prazo', {
            taxa_valor: 273,
            prazo_cancelamento_sem_taxa_dias: 21,
          }),
        ).expect(201),
      );

      expect(res.body).toMatchObject({
        taxa_valor: 273,
        prazo_cancelamento_sem_taxa_dias: 21,
      });
    });

    it('PATCH só do prazo em espaço sem taxa: 400 e nada muda', async () => {
      const espaco = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: nomeNovo('Sem taxa'),
      });

      const res = await alterar(fx.tokens.adminB, espaco, {
        prazo_cancelamento_sem_taxa_dias: 21,
      }).expect(400);

      expect(res.body.message).toEqual(MENSAGEM_400_TAXA_COM_PRAZO);
      expect(await espacoNoBanco(espaco)).toMatchObject({
        taxa_valor: null,
        prazo_cancelamento_sem_taxa_dias: null,
      });
    });

    it.each<[string, object]>([
      ['apaga a taxa', { taxa_valor: null }],
      ['zera a taxa', { taxa_valor: 0 }],
    ])(
      'PATCH que %s de um espaço com prazo: 400 e nada muda',
      async (_rotulo, corpo) => {
        const espaco = await inserirEspacoE2E(knex, registro, {
          uuidCondominio: fx.condominioB.uuid,
          nome: nomeNovo('Com taxa e prazo'),
          taxa_valor: 273,
          prazo_cancelamento_sem_taxa_dias: 21,
        });

        const res = await alterar(fx.tokens.adminB, espaco, corpo).expect(400);

        expect(res.body.message).toEqual(MENSAGEM_400_TAXA_COM_PRAZO);
        expect(await espacoNoBanco(espaco)).toMatchObject({
          taxa_valor: '273.00',
          prazo_cancelamento_sem_taxa_dias: 21,
        });
      },
    );

    it('PATCH com a taxa num espaço que já tem prazo sem taxa: 200 (o admin corrige o espaço)', async () => {
      const espaco = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: nomeNovo('Corrigir taxa'),
        prazo_cancelamento_sem_taxa_dias: 21,
      });

      const res = await alterar(fx.tokens.adminB, espaco, {
        taxa_valor: 273,
      }).expect(200);

      expect(res.body).toMatchObject({
        taxa_valor: 273,
        prazo_cancelamento_sem_taxa_dias: 21,
      });
    });

    it('PATCH { ativo: false } em espaço gravado com prazo e sem taxa: 200', async () => {
      const espaco = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: nomeNovo('Antigo prazo sem taxa'),
        prazo_cancelamento_sem_taxa_dias: 21,
      });

      await alterar(fx.tokens.adminB, espaco, { ativo: false }).expect(200);

      expect(await espacoNoBanco(espaco)).toMatchObject({
        ativo: 0,
        taxa_valor: null,
        prazo_cancelamento_sem_taxa_dias: 21,
      });
    });

    it('PATCH que apaga a taxa e o prazo juntos: 200', async () => {
      const espaco = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: nomeNovo('Apagar taxa e prazo'),
        taxa_valor: 273,
        prazo_cancelamento_sem_taxa_dias: 21,
      });

      const res = await alterar(fx.tokens.adminB, espaco, {
        taxa_valor: null,
        prazo_cancelamento_sem_taxa_dias: null,
      }).expect(200);

      expect(res.body).toMatchObject({
        taxa_valor: null,
        prazo_cancelamento_sem_taxa_dias: null,
      });
    });

    it('o formulário inteiro do web 1.5.0 com prazo e sem taxa: 400 com a mensagem', async () => {
      const espaco = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: nomeNovo('Web 1.5.0'),
      });

      const res = await alterar(fx.tokens.adminB, espaco, {
        ...corpoDoWeb150('Web 1.5.0 renomeado'),
        prazo_cancelamento_sem_taxa_dias: 21,
      }).expect(400);

      expect(res.body.message).toEqual(MENSAGEM_400_TAXA_COM_PRAZO);
    });
  });

  describe('GET /reservas/espacos', () => {
    let ativo: string;
    let inativo: string;
    let espacoA: string;

    beforeAll(async () => {
      // Nomes que ordenam antes dos demais deste arquivo.
      ativo = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: 'AAA Ativo',
      });
      inativo = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: 'AAA Inativo',
        ativo: false,
      });
      espacoA = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioA.uuid,
        nome: 'AAA Do condomínio A',
      });
    });

    it('Morador não vê espaço inativo: só os ativos do condomínio dele, em ordem de nome, sem autoria', async () => {
      const res = await listar(moradorBToken).expect(200);
      const lista = res.body as EspacoResposta[];

      const uuids = lista.map((e) => e.uuid);
      expect(uuids).toContain(ativo);
      expect(uuids).not.toContain(inativo);
      expect(uuids).not.toContain(espacoA);
      expect(lista.every((e) => e.ativo === true)).toBe(true);
      expect(lista.map((e) => e.nome)).toEqual(
        [...lista.map((e) => e.nome)].sort((x, y) =>
          x.localeCompare(y, 'pt-BR'),
        ),
      );
      expect(Object.keys(lista[0]).sort()).toEqual([...CAMPOS_ESPACO].sort());
    });

    it('a listagem do morador traz exibir_quem_reservou como booleano', async () => {
      const visivel = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: 'AAA Visível',
        exibir_quem_reservou: true,
      });

      const res = await listar(moradorBToken).expect(200);
      const lista = res.body as EspacoResposta[];

      expect(lista.find((e) => e.uuid === visivel)).toMatchObject({
        exibir_quem_reservou: true,
      });
      expect(lista.find((e) => e.uuid === ativo)).toMatchObject({
        exibir_quem_reservou: false,
      });
    });

    it('Dois condomínios: o admin vê ativos e inativos do próprio, e nenhum do outro', async () => {
      const res = await listar(fx.tokens.adminB).expect(200);
      const uuids = (res.body as EspacoResposta[]).map((e) => e.uuid);

      expect(uuids).toEqual(expect.arrayContaining([ativo, inativo]));
      expect(uuids).not.toContain(espacoA);
      expect(
        (res.body as EspacoResposta[]).every(
          (e) => e.uuid_condominio === fx.condominioB.uuid,
        ),
      ).toBe(true);

      const doA = await listar(fx.tokens.adminA).expect(200);
      expect((doA.body as EspacoResposta[]).map((e) => e.uuid)).not.toEqual(
        expect.arrayContaining([ativo]),
      );
    });

    it('admin que manda uuid_condominio de outro condomínio continua vendo só o próprio', async () => {
      const res = await listar(
        fx.tokens.adminB,
        `?uuid_condominio=${fx.condominioA.uuid}`,
      ).expect(200);

      expect(
        (res.body as EspacoResposta[]).every(
          (e) => e.uuid_condominio === fx.condominioB.uuid,
        ),
      ).toBe(true);
    });

    it('super com uuid_condominio vê o condomínio informado, inclusive os inativos', async () => {
      const res = await listar(
        fx.tokens.super,
        `?uuid_condominio=${fx.condominioB.uuid}`,
      ).expect(200);
      const uuids = (res.body as EspacoResposta[]).map((e) => e.uuid);

      expect(uuids).toEqual(expect.arrayContaining([ativo, inativo]));
      expect(uuids).not.toContain(espacoA);
    });

    it('super sem uuid_condominio: 400', async () => {
      const res = await listar(fx.tokens.super).expect(400);
      expect(res.body.message).toBe(MENSAGEM_400_SUPER_SEM_CONDOMINIO);
    });

    it('portaria: 403', async () => {
      const res = await listar(fx.tokens.portariaB).expect(403);
      expect(res.body.message).toBe(MENSAGEM_403_PERFIL);
    });

    it('Desativar um espaço: depois de { ativo: false }, o morador não o vê mais', async () => {
      const espaco = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: 'AAA Para desativar',
      });

      await alterar(fx.tokens.adminB, espaco, { ativo: false }).expect(200);

      const res = await listar(moradorBToken).expect(200);
      expect((res.body as EspacoResposta[]).map((e) => e.uuid)).not.toContain(
        espaco,
      );
    });
  });

  describe('módulo desligado', () => {
    afterEach(async () => {
      await definirModuloReservas(knex, fx.condominioB.uuid, true);
    });

    it.each<[string, () => string]>([
      ['morador', () => moradorBToken],
      ['admin', () => fx.tokens.adminB],
    ])(
      'Módulo desligado: %s recebe 403 MODULO_INATIVO',
      async (_rotulo, token) => {
        await definirModuloReservas(knex, fx.condominioB.uuid, false);

        const res = await listar(token()).expect(403);

        expect(res.body).toMatchObject({
          codigo: 'MODULO_INATIVO',
          modulo: 'reservas',
        });
      },
    );

    it('o super passa mesmo com o módulo desligado no condomínio', async () => {
      await definirModuloReservas(knex, fx.condominioB.uuid, false);

      await listar(
        fx.tokens.super,
        `?uuid_condominio=${fx.condominioB.uuid}`,
      ).expect(200);
    });
  });

  it('Usuário sem condomínio: o morador sem condomínio recebe 403 MODULO_INATIVO, sem lista', async () => {
    const semCondominio = await inserirUsuarioFixture(knex, fx, {
      perfil: 'morador',
      condominio: null,
      aprovado: true,
      rotulo: 'semcondesp',
    });

    const res = await listar(
      tokenDoUsuarioFixture(jwtService, configService, semCondominio),
    ).expect(403);
    expect(res.body).toMatchObject({
      codigo: 'MODULO_INATIVO',
      modulo: 'reservas',
    });
  });
});
