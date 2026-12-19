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
import { garantirSuperE2E } from './utils/e2e-usuarios';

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
  // Change `termos-de-uso-por-espaco` (card #307).
  'termos_uso',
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
   * todos os campos que ele conhece, sem `exibir_quem_reservou` nem
   * `termos_uso`.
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

  /**
   * Termos de uso do espaço (card #307, change `termos-de-uso-por-espaco`,
   * tarefa 1.4, spec `espacos-reservaveis`, "Termos de uso do espaço" e
   * "Termos de uso sem HTML perigoso"): o HTML recebido (até 20.000
   * caracteres) vai limpo para o banco e para as respostas, de todos os
   * perfis; o PATCH sem o campo, como o do web e do app 1.5.0, mantém os
   * termos gravados.
   */
  describe('Termos de uso', () => {
    const MENSAGEM_400_TERMOS_USO = [
      'Os termos de uso devem ser um texto de até 20.000 caracteres.',
    ];

    /** Negrito e lista numerada, como o editor do admin os envia. */
    const TERMOS_FORMATADOS =
      '<div>Use o espaço com <b>cuidado</b>:</div>' +
      '<ol><li>Limpe ao sair</li><li>Devolva a <strong>chave</strong></li></ol>';

    const termosNoBanco = async (uuid: string) =>
      (await espacoNoBanco(uuid)).termos_uso as string | null;

    const daLista = (lista: EspacoResposta[], uuid: string) =>
      lista.find((e) => e.uuid === uuid);

    it('Admin grava os termos com formatação: 201 com o negrito e a lista, na resposta, no banco e na listagem', async () => {
      const res = registrar(
        await criar(
          fx.tokens.adminB,
          quadra('Termos formatados', { termos_uso: TERMOS_FORMATADOS }),
        ).expect(201),
      );

      expect(res.body.termos_uso).toBe(TERMOS_FORMATADOS);
      expect(await termosNoBanco(res.body.uuid as string)).toBe(
        TERMOS_FORMATADOS,
      );
      const lista = (await listar(fx.tokens.adminB).expect(200))
        .body as EspacoResposta[];
      expect(daLista(lista, res.body.uuid as string)).toMatchObject({
        termos_uso: TERMOS_FORMATADOS,
      });
    });

    it('Script e atributos de evento: o POST grava e devolve a versão limpa, sem script, imagem, iframe, atributo nem link, com o texto "link"', async () => {
      const res = registrar(
        await criar(
          fx.tokens.adminB,
          quadra('Termos perigosos', {
            termos_uso:
              '<p onclick="alert(1)" style="color:red">Regras ' +
              '<strong class="x">gerais</strong></p>' +
              '<script>alert(1)</script><img src=x onerror=alert(1)>' +
              '<iframe src="https://exemplo.com"></iframe>' +
              '<p><a href="javascript:alert(1)">link</a><br></p>',
          }),
        ).expect(201),
      );

      const limpo = '<p>Regras <strong>gerais</strong></p><p>link<br /></p>';
      expect(res.body.termos_uso).toBe(limpo);
      expect(await termosNoBanco(res.body.uuid as string)).toBe(limpo);
    });

    it('Só formatação vazia: <p><br></p> com &nbsp; e espaços é gravado nulo', async () => {
      const res = registrar(
        await criar(
          fx.tokens.adminB,
          quadra('Termos vazios', { termos_uso: '<p><br></p> &nbsp; ' }),
        ).expect(201),
      );

      expect(res.body.termos_uso).toBeNull();
      expect(await termosNoBanco(res.body.uuid as string)).toBeNull();
    });

    it('o corpo do web 1.5.0, sem termos_uso, continua 201, com o espaço sem termos', async () => {
      const res = registrar(
        await criar(
          fx.tokens.adminB,
          corpoDoWeb150('Web 1.5.0 sem termos'),
        ).expect(201),
      );

      expect(res.body).toMatchObject({ termos_uso: null });
      expect(await termosNoBanco(res.body.uuid as string)).toBeNull();
    });

    it('o limite é do HTML recebido: 20.000 caracteres são aceitos, e o HTML limpo, maior, é gravado inteiro', async () => {
      // 20.000 caracteres; cada "&" vira "&amp;" na limpeza.
      const res = registrar(
        await criar(
          fx.tokens.adminB,
          quadra('Termos no limite', {
            termos_uso: `<p>${'&'.repeat(19993)}</p>`,
          }),
        ).expect(201),
      );

      const limpo = `<p>${'&amp;'.repeat(19993)}</p>`;
      expect(res.body.termos_uso).toBe(limpo);
      expect(await termosNoBanco(res.body.uuid as string)).toBe(limpo);
    });

    it.each<[string, unknown]>([
      ['mais de 20.000 caracteres', `<p>${'x'.repeat(19994)}</p>`],
      ['um número', 123],
      ['uma lista', ['<p>Regras</p>']],
    ])(
      'Termos longos demais ou que não são texto: POST com %s dá 400 sem gravar nada',
      async (_rotulo, termos) => {
        const corpo = quadra('Termos inválidos', { termos_uso: termos });

        const res = await criar(fx.tokens.adminB, corpo).expect(400);

        expect(res.body.message).toEqual(MENSAGEM_400_TERMOS_USO);
        expect(
          await knex('espacos').where({ nome: corpo.nome }).first(),
        ).toBeUndefined();
      },
    );

    describe('PATCH', () => {
      const TERMOS_GRAVADOS = '<p>Termos <b>gravados</b></p>';
      let espaco: string;

      beforeEach(async () => {
        espaco = await inserirEspacoE2E(knex, registro, {
          uuidCondominio: fx.condominioB.uuid,
          nome: nomeNovo('Termos PATCH'),
          termos_uso: TERMOS_GRAVADOS,
        });
      });

      it('Admin altera os termos: 200 com os termos novos, limpos', async () => {
        const res = await alterar(fx.tokens.adminB, espaco, {
          termos_uso: '<p>Termos <u>novos</u><script>alert(1)</script></p>',
        }).expect(200);

        expect(res.body).toMatchObject({
          uuid: espaco,
          termos_uso: '<p>Termos <u>novos</u></p>',
          updated_by: fx.b.admin.email,
        });
        expect(await termosNoBanco(espaco)).toBe('<p>Termos <u>novos</u></p>');
      });

      it('Alteração sem o campo: o formulário do web 1.5.0 e o { ativo } do app 1.5.0 mantêm os termos gravados', async () => {
        await alterar(
          fx.tokens.adminB,
          espaco,
          corpoDoWeb150('Web 1.5.0 com termos'),
        ).expect(200);
        expect(await termosNoBanco(espaco)).toBe(TERMOS_GRAVADOS);

        const res = await alterar(fx.tokens.adminB, espaco, {
          ativo: false,
        }).expect(200);

        expect(res.body).toMatchObject({
          ativo: false,
          termos_uso: TERMOS_GRAVADOS,
        });
        expect(await termosNoBanco(espaco)).toBe(TERMOS_GRAVADOS);
      });

      it.each<[string, string | null]>([
        ['nulo', null],
        ['o HTML do editor vazio', '<div><br></div>'],
        ['texto vazio', ''],
      ])(
        'termos_uso %s apaga os termos: 200 com termos_uso nulo',
        async (_rotulo, termos) => {
          const res = await alterar(fx.tokens.adminB, espaco, {
            termos_uso: termos,
          }).expect(200);

          expect(res.body).toMatchObject({ termos_uso: null });
          expect(await termosNoBanco(espaco)).toBeNull();
        },
      );

      it.each<[string, unknown]>([
        ['mais de 20.000 caracteres', 'x'.repeat(20001)],
        ['um número', 123],
        ['um objeto', { html: '<p>Regras</p>' }],
      ])(
        'Termos longos demais ou que não são texto: PATCH com %s dá 400 e nada muda',
        async (_rotulo, termos) => {
          const antes = await espacoNoBanco(espaco);

          const res = await alterar(fx.tokens.adminB, espaco, {
            termos_uso: termos,
          }).expect(400);

          expect(res.body.message).toEqual(MENSAGEM_400_TERMOS_USO);
          expect(await espacoNoBanco(espaco)).toEqual(antes);
        },
      );
    });

    it('Morador lê os termos: a listagem do morador traz termos_uso, com a formatação', async () => {
      const res = registrar(
        await criar(
          fx.tokens.adminB,
          quadra('Termos do morador', { termos_uso: TERMOS_FORMATADOS }),
        ).expect(201),
      );

      const lista = (await listar(moradorBToken).expect(200))
        .body as EspacoResposta[];

      expect(daLista(lista, res.body.uuid as string)).toMatchObject({
        termos_uso: TERMOS_FORMATADOS,
      });
    });

    it('Dois condomínios: os termos do espaço do B não chegam ao admin nem ao morador do A, e o admin do A não os altera (403, nada muda)', async () => {
      const TERMOS_DO_B = '<p>Termos só do condomínio B</p>';
      const espaco = await inserirEspacoE2E(knex, registro, {
        uuidCondominio: fx.condominioB.uuid,
        nome: nomeNovo('Termos do B'),
        termos_uso: TERMOS_DO_B,
      });

      for (const token of [fx.tokens.adminA, fx.tokens.moradorA]) {
        const lista = (await listar(token).expect(200))
          .body as EspacoResposta[];
        expect(lista.map((e) => e.uuid)).not.toContain(espaco);
        expect(lista.map((e) => e.termos_uso)).not.toContain(TERMOS_DO_B);
      }

      const antes = await espacoNoBanco(espaco);
      const res = await alterar(fx.tokens.adminA, espaco, {
        termos_uso: '<p>Termos do A</p>',
      }).expect(403);

      expect(res.body.message).toBe(MENSAGEM_403_OUTRO);
      expect(await espacoNoBanco(espaco)).toEqual(antes);
    });
  });

  /**
   * Histórico das informações do espaço (card #308, change
   * `ciencia-da-taxa-na-reserva`, tarefa 1.4, design D1 e D2, spec
   * `espacos-reservaveis`, "Histórico das informações do espaço" e "Quando o
   * histórico do espaço é gravado"): a criação grava um registro; a
   * alteração, só quando muda a taxa, o prazo ou os termos, com os termos
   * completos e limpos, iguais aos do espaço. Não há rota de leitura do
   * histórico: os testes leem o banco.
   */
  describe('Histórico das informações do espaço', () => {
    const TABELA_HISTORICO = 'espaco_historico_informacoes';

    /** Salão com taxa, prazo e termos. */
    const SALAO = {
      taxa_valor: 273,
      prazo_cancelamento_sem_taxa_dias: 21,
      termos_uso: '<p>Termos do <b>salão</b></p>',
    };

    const historicoDe = (uuidEspaco: string) =>
      knex(TABELA_HISTORICO)
        .where({ uuid_espaco: uuidEspaco })
        .orderBy('id', 'asc')
        .select<
          Array<{
            uuid: string;
            uuid_condominio: string;
            uuid_espaco: string;
            taxa_valor: string | null;
            prazo_cancelamento_sem_taxa_dias: number | null;
            termos_uso: string | null;
            created_by: string;
            created_at: Date;
          }>
        >('uuid', 'uuid_condominio', 'uuid_espaco', 'taxa_valor', 'prazo_cancelamento_sem_taxa_dias', 'termos_uso', 'created_by', 'created_at');

    /** Os três valores do espaço gravado, como o registro deve repeti-los. */
    const valoresDoEspaco = async (uuid: string) => {
      const espaco = await espacoNoBanco(uuid);
      return {
        taxa_valor: espaco.taxa_valor as string | null,
        prazo_cancelamento_sem_taxa_dias:
          espaco.prazo_cancelamento_sem_taxa_dias as number | null,
        termos_uso: espaco.termos_uso as string | null,
      };
    };

    const criarSalao = async (rotulo: string) =>
      (
        registrar(
          await criar(fx.tokens.adminB, quadra(rotulo, SALAO)).expect(201),
        ).body as EspacoResposta
      ).uuid;

    it('Espaço criado: o POST grava um registro com os valores com que o espaço nasceu, o condomínio dele, quem criou e o instante', async () => {
      const uuid = await criarSalao('Histórico criado');

      expect(await historicoDe(uuid)).toEqual([
        {
          uuid: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
          uuid_condominio: fx.condominioB.uuid,
          uuid_espaco: uuid,
          taxa_valor: '273.00',
          prazo_cancelamento_sem_taxa_dias: 21,
          termos_uso: '<p>Termos do <b>salão</b></p>',
          created_by: fx.b.admin.email,
          created_at: expect.any(Date) as unknown,
        },
      ]);
    });

    it('o espaço criado pelo corpo do web 1.5.0, sem taxa, prazo nem termos, também ganha o registro, com os três nulos', async () => {
      const res = registrar(
        await criar(
          fx.tokens.adminB,
          corpoDoWeb150('Histórico web 1.5.0'),
        ).expect(201),
      );

      expect(await historicoDe(res.body.uuid as string)).toMatchObject([
        {
          taxa_valor: null,
          prazo_cancelamento_sem_taxa_dias: null,
          termos_uso: null,
          created_by: fx.b.admin.email,
        },
      ]);
    });

    it('Alteração da taxa: o PATCH de R$ 273,00 para R$ 300,00 grava um registro com a taxa nova, o prazo e os termos vigentes, quem alterou e o instante', async () => {
      const uuid = await criarSalao('Histórico taxa');
      const superE2E = await garantirSuperE2E(knex);

      await alterar(fx.tokens.super, uuid, { taxa_valor: 300 }).expect(200);

      const registros = await historicoDe(uuid);
      expect(registros).toHaveLength(2);
      expect(registros[1]).toEqual({
        uuid: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
        uuid_condominio: fx.condominioB.uuid,
        uuid_espaco: uuid,
        taxa_valor: '300.00',
        prazo_cancelamento_sem_taxa_dias: 21,
        termos_uso: '<p>Termos do <b>salão</b></p>',
        created_by: superE2E.email,
        created_at: expect.any(Date) as unknown,
      });
      expect(registros[1].uuid).not.toBe(registros[0].uuid);
      expect(registros[0]).toMatchObject({ taxa_valor: '273.00' });
      expect(await valoresDoEspaco(uuid)).toEqual({
        taxa_valor: registros[1].taxa_valor,
        prazo_cancelamento_sem_taxa_dias:
          registros[1].prazo_cancelamento_sem_taxa_dias,
        termos_uso: registros[1].termos_uso,
      });
    });

    it.each<[string, object]>([
      ['do prazo', { prazo_cancelamento_sem_taxa_dias: 30 }],
      ['dos termos', { termos_uso: '<p>Termos <u>novos</u></p>' }],
      ['que apaga os termos', { termos_uso: null }],
    ])(
      'o PATCH %s grava um registro igual ao espaço gravado',
      async (_rotulo, corpo) => {
        const uuid = await criarSalao('Histórico outro valor');

        await alterar(fx.tokens.adminB, uuid, corpo).expect(200);

        const registros = await historicoDe(uuid);
        expect(registros).toHaveLength(2);
        expect(registros[1]).toMatchObject({
          ...(await valoresDoEspaco(uuid)),
          created_by: fx.b.admin.email,
        });
      },
    );

    it('Termos longos: o PATCH com termos de mais de 2.048 caracteres grava no registro os termos completos e limpos, idênticos a espacos.termos_uso', async () => {
      const uuid = await criarSalao('Histórico termos longos');
      // 20.000 caracteres recebidos (o limite do DTO); cada "&" vira "&amp;"
      // na limpeza, e o script sai.
      const recebidos = `<p>${'&'.repeat(19968)}</p><script>alert(1)</script>`;
      expect(recebidos).toHaveLength(20000);

      await alterar(fx.tokens.adminB, uuid, { termos_uso: recebidos }).expect(
        200,
      );

      const { termos_uso: gravados } = await valoresDoEspaco(uuid);
      expect(gravados).toBe(`<p>${'&amp;'.repeat(19968)}</p>`);
      expect(gravados!.length).toBeGreaterThan(2048);
      const registros = await historicoDe(uuid);
      expect(registros).toHaveLength(2);
      expect(registros[1].termos_uso).toBe(gravados);
    });

    it.each<[string, () => object]>([
      ['só o nome', () => ({ nome: nomeNovo('Histórico renomeado') })],
      ['só ativo (o PATCH do app 1.5.0)', () => ({ ativo: false })],
      ['só a capacidade', () => ({ capacidade_pessoas: 90 })],
      [
        'a taxa e o prazo reenviados iguais',
        () => ({ taxa_valor: 273, prazo_cancelamento_sem_taxa_dias: 21 }),
      ],
      [
        'o formulário completo do web/app 1.5.0, com a taxa e o prazo iguais',
        () => ({
          ...corpoDoWeb150('Histórico formulário 1.5.0'),
          taxa_valor: 273,
          prazo_cancelamento_sem_taxa_dias: 21,
          observacoes: 'Sem mexer na taxa.',
        }),
      ],
      ['os termos reenviados iguais', () => ({ termos_uso: SALAO.termos_uso })],
    ])(
      'Alteração de outro campo: o PATCH com %s não grava registro',
      async (_rotulo, corpo) => {
        const uuid = await criarSalao('Histórico sem mudança');

        await alterar(fx.tokens.adminB, uuid, corpo()).expect(200);

        expect(await historicoDe(uuid)).toHaveLength(1);
      },
    );

    it('PATCH recusado (400 de prazo sem taxa) não grava registro', async () => {
      const uuid = await criarSalao('Histórico recusado');

      await alterar(fx.tokens.adminB, uuid, { taxa_valor: null }).expect(400);

      expect(await historicoDe(uuid)).toHaveLength(1);
    });

    it('Registro no condomínio do espaço: o super cria e altera um espaço do A e outro do B, e cada registro leva o condomínio do próprio espaço; o admin do A não altera o do B (403, nada gravado)', async () => {
      const doA = (
        registrar(
          await criar(
            fx.tokens.super,
            quadra('Histórico do A', {
              ...SALAO,
              uuid_condominio: fx.condominioA.uuid,
            }),
          ).expect(201),
        ).body as EspacoResposta
      ).uuid;
      const doB = (
        registrar(
          await criar(
            fx.tokens.super,
            quadra('Histórico do B', {
              ...SALAO,
              uuid_condominio: fx.condominioB.uuid,
            }),
          ).expect(201),
        ).body as EspacoResposta
      ).uuid;

      await alterar(fx.tokens.super, doA, { taxa_valor: 350 }).expect(200);
      await alterar(fx.tokens.super, doB, {
        prazo_cancelamento_sem_taxa_dias: 30,
      }).expect(200);
      await alterar(fx.tokens.adminA, doB, { taxa_valor: 999 }).expect(403);

      expect((await historicoDe(doA)).map((r) => r.uuid_condominio)).toEqual([
        fx.condominioA.uuid,
        fx.condominioA.uuid,
      ]);
      expect((await historicoDe(doB)).map((r) => r.uuid_condominio)).toEqual([
        fx.condominioB.uuid,
        fx.condominioB.uuid,
      ]);
      expect((await historicoDe(doB)).map((r) => r.taxa_valor)).toEqual([
        '273.00',
        '273.00',
      ]);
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
