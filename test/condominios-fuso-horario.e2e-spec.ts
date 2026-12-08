import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { Knex } from 'knex';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { KNEX_CONNECTION } from '../src/database/database.constants';
import { criarGeradorDeCnpj } from './utils/e2e-cnpj';
import {
  ContagemFixture,
  contarTabelasDaFixture,
  FixturePlataforma,
  UsuarioPlataforma,
} from './utils/e2e-plataforma';

const BASE_URL = '/condominios';
const FUSO_PADRAO = 'America/Rio_Branco';
const PREFIXO_NOME = 'Fuso e2e';

const MENSAGEM_FUSO_INVALIDO =
  'Informe um fuso horário válido (ex.: America/Rio_Branco).';
const MENSAGEM_403_FUSO =
  'Seu perfil não possui permissão para alterar o fuso horário do condomínio.';

/**
 * Fuso horário do condomínio (change `reservas-de-espacos`, tarefa 1.3, spec
 * `gestao-condominios`): só o `super` informa ou altera; payloads sem o campo
 * continuam valendo como antes; quem não é `super` não recebe o campo.
 */
describe('Condomínios: fuso horário (e2e)', () => {
  let app: INestApplication<App>;
  let knex: Knex;
  let fx: FixturePlataforma;
  let contagemAntes: ContagemFixture;

  const gerarCnpj = criarGeradorDeCnpj();
  let sequenciaNome = 0;
  const nomeNovo = (rotulo: string) => {
    sequenciaNome += 1;
    return `${PREFIXO_NOME} ${rotulo} ${sequenciaNome}`.slice(0, 50);
  };

  let superUsuario: UsuarioPlataforma;
  let condominio: string;
  let admin: UsuarioPlataforma;
  let morador: UsuarioPlataforma;

  const http = () => request(app.getHttpServer());
  const comToken = (token: string, req: request.Test) =>
    req.set('Authorization', `Bearer ${token}`);

  const fusoNoBanco = async (uuid: string) =>
    (
      await knex('condominios')
        .where({ uuid })
        .first<{ fuso_horario: string }>('fuso_horario')
    ).fuso_horario;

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
    contagemAntes = await contarTabelasDaFixture(knex);
    fx = new FixturePlataforma(
      knex,
      app.get(JwtService),
      app.get(ConfigService),
      'FH',
    );

    superUsuario = await fx.inserirUsuario({
      perfil: 'super',
      uuidCondominio: null,
      rotulo: 'superfuso',
    });
    condominio = await fx.inserirCondominio({ nome: nomeNovo('admin') });
    admin = await fx.inserirUsuario({
      perfil: 'admin',
      uuidCondominio: condominio,
      rotulo: 'adminfuso',
    });
    morador = await fx.inserirUsuario({
      perfil: 'morador',
      uuidCondominio: condominio,
      rotulo: 'moradorfuso',
    });
  });

  afterAll(async () => {
    if (fx) {
      const soltos = await knex('condominios')
        .where('nome', 'like', `${PREFIXO_NOME}%`)
        .pluck('uuid');
      soltos.forEach((uuid: string) => fx.registrarCondominio(uuid));
      await fx.remover();
    }

    const contagemDepois = await contarTabelasDaFixture(knex);

    await app.close();
    await knex.destroy();

    expect(contagemDepois).toEqual(contagemAntes);
  });

  describe('POST /condominios (só super)', () => {
    it('Criar condomínio pela Plataforma sem mexer no fuso: 201 com America/Rio_Branco (payload de antes, retrocompatível)', async () => {
      const res = await comToken(
        superUsuario.token,
        http()
          .post(BASE_URL)
          .send({ nome: nomeNovo('padrao'), cnpj: gerarCnpj() }),
      ).expect(201);
      fx.registrarCondominio(res.body.uuid as string);

      expect(res.body.fuso_horario).toBe(FUSO_PADRAO);
      expect(await fusoNoBanco(res.body.uuid as string)).toBe(FUSO_PADRAO);
    });

    it('Super cria com America/Sao_Paulo: 201 e o fuso gravado', async () => {
      const res = await comToken(
        superUsuario.token,
        http()
          .post(BASE_URL)
          .send({
            nome: nomeNovo('saopaulo'),
            cnpj: gerarCnpj(),
            fuso_horario: 'America/Sao_Paulo',
          }),
      ).expect(201);
      fx.registrarCondominio(res.body.uuid as string);

      expect(res.body.fuso_horario).toBe('America/Sao_Paulo');
      expect(await fusoNoBanco(res.body.uuid as string)).toBe(
        'America/Sao_Paulo',
      );
    });

    it('Fuso inválido na criação: 400 e nada criado', async () => {
      const nome = nomeNovo('invalido');
      const res = await comToken(
        superUsuario.token,
        http()
          .post(BASE_URL)
          .send({ nome, cnpj: gerarCnpj(), fuso_horario: 'Marte/Base' }),
      ).expect(400);

      expect(res.body.message).toEqual([MENSAGEM_FUSO_INVALIDO]);
      expect(await knex('condominios').where({ nome }).first()).toBeUndefined();
    });
  });

  describe('PATCH /condominios/:id', () => {
    it('Super altera o fuso: 200, gravado, e a resposta do super traz o fuso', async () => {
      const res = await comToken(
        superUsuario.token,
        http()
          .patch(`${BASE_URL}/${condominio}`)
          .send({ fuso_horario: 'America/Sao_Paulo' }),
      ).expect(200);

      expect(res.body.fuso_horario).toBe('America/Sao_Paulo');
      expect(await fusoNoBanco(condominio)).toBe('America/Sao_Paulo');

      // Volta ao padrão para os demais testes.
      await knex('condominios')
        .where({ uuid: condominio })
        .update({ fuso_horario: FUSO_PADRAO });
    });

    it('Fuso inválido: 400 sem gravar nada', async () => {
      const res = await comToken(
        superUsuario.token,
        http()
          .patch(`${BASE_URL}/${condominio}`)
          .send({ nome: 'Não deve gravar', fuso_horario: 'Marte/Base' }),
      ).expect(400);

      expect(res.body.message).toEqual([MENSAGEM_FUSO_INVALIDO]);
      expect(await fusoNoBanco(condominio)).toBe(FUSO_PADRAO);
      expect(
        await knex('condominios').where({ uuid: condominio }).first('nome'),
      ).not.toEqual({ nome: 'Não deve gravar' });
    });

    it('Admin tenta alterar o fuso do próprio condomínio: 403 sem gravar nada', async () => {
      const res = await comToken(
        admin.token,
        http()
          .patch(`${BASE_URL}/${condominio}`)
          .send({ cidade: 'Outra Cidade', fuso_horario: 'America/Sao_Paulo' }),
      ).expect(403);

      expect(res.body.message).toBe(MENSAGEM_403_FUSO);
      expect(await fusoNoBanco(condominio)).toBe(FUSO_PADRAO);
      expect(
        await knex('condominios').where({ uuid: condominio }).first('cidade'),
      ).not.toEqual({ cidade: 'Outra Cidade' });
    });

    it('Admin com o payload de antes (sem fuso_horario): 200, como na 1.4.8, sem o fuso na resposta', async () => {
      const res = await comToken(
        admin.token,
        http()
          .patch(`${BASE_URL}/${condominio}`)
          .send({ cidade: 'Rio Branco', uf: 'AC' }),
      ).expect(200);

      expect(res.body).toMatchObject({ cidade: 'Rio Branco', uf: 'AC' });
      expect(res.body).not.toHaveProperty('fuso_horario');
    });
  });

  describe('leitura', () => {
    it('Só o super recebe o fuso: GET /condominios/:id do admin e do morador vem sem fuso_horario', async () => {
      for (const usuario of [admin, morador]) {
        const res = await comToken(
          usuario.token,
          http().get(`${BASE_URL}/${condominio}`),
        ).expect(200);
        expect(res.body).not.toHaveProperty('fuso_horario');
      }

      const doSuper = await comToken(
        superUsuario.token,
        http().get(`${BASE_URL}/${condominio}`),
      ).expect(200);
      expect(doSuper.body.fuso_horario).toBe(FUSO_PADRAO);
    });
  });
});
