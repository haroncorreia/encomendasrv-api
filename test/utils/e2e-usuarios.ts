import { randomUUID } from 'crypto';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { Knex } from 'knex';
import request from 'supertest';
import { App } from 'supertest/types';

/**
 * Utilitários de e2e para criação de usuários privilegiados.
 *
 * O auto-cadastro público (`POST /authenticate/sign-up`) deixou de aceitar o
 * campo `perfil` e não emite mais tokens — ele só cria `morador` não aprovado
 * (ver change `fix-signup-privilege-escalation`). Portanto os testes que
 * precisam de `super`/`admin`/`portaria` já aprovados devem criá-los pelo
 * caminho administrativo real (`POST /usuarios`) usando um token super, e
 * forjar os tokens de autorização diretamente via `JwtService`.
 */

export type PerfilE2E = 'super' | 'admin' | 'portaria' | 'morador';
export type PerfilPrivilegiado = Exclude<PerfilE2E, 'morador'>;

/** E-mail do usuário semente (perfil `admin` no banco). */
export const SEEDED_SUPER_EMAIL = 'admin@cfrecantoverde.com.br';

/**
 * `super` de verdade dos e2e: perfil `super` no banco, sem condomínio, como o
 * dono da plataforma. O seed não tem `super`. Desde o #222 (card #259) o
 * perfil efetivo da requisição é o do banco, então um token `super` forjado
 * para o admin do seed passou a valer como `admin`.
 */
export const SUPER_E2E = {
  nome: 'Super Plataforma E2E',
  email: 'super.e2e@cfrecantoverde.com.br',
  senha: 'Senha@123',
  cpf_cnpj: '99999999922',
  celular: '68999999922',
} as const;

export interface UsuarioDoBanco {
  uuid: string;
  nome: string;
  email: string;
}

/**
 * Devolve o `super` real dos e2e, criando-o na primeira chamada da execução
 * (o `globalSetup` recria o banco de teste a cada execução). Idempotente: as
 * chamadas seguintes reaproveitam a mesma linha.
 */
export async function garantirSuperE2E(
  knexInstance: Knex,
): Promise<UsuarioDoBanco> {
  const existente = await knexInstance('usuarios')
    .where({ email: SUPER_E2E.email })
    .first<UsuarioDoBanco | undefined>('uuid', 'nome', 'email');
  if (existente) {
    return existente;
  }

  const agora = new Date();
  const uuid = randomUUID();
  await knexInstance('usuarios').insert({
    uuid,
    uuid_condominio: null,
    uuid_unidade: null,
    nome: SUPER_E2E.nome,
    cpf_cnpj: SUPER_E2E.cpf_cnpj,
    email: SUPER_E2E.email,
    celular: SUPER_E2E.celular,
    senha: await bcrypt.hash(SUPER_E2E.senha, 4),
    perfil: 'super',
    aproved_at: agora,
    activated_at: agora,
    created_by: 'e2e-super',
    updated_by: 'e2e-super',
  });

  return { uuid, nome: SUPER_E2E.nome, email: SUPER_E2E.email };
}

/** Access token do `super` real dos e2e (`garantirSuperE2E`). */
export async function obterTokenSuperE2E(
  knexInstance: Knex,
  jwtService: JwtService,
  configService: ConfigService,
): Promise<string> {
  const superE2E = await garantirSuperE2E(knexInstance);

  return assinarAccessToken(jwtService, configService, {
    sub: superE2E.uuid,
    nome: superE2E.nome,
    email: superE2E.email,
    perfil: 'super',
  });
}

export interface UsuarioPrivilegiadoPayload {
  nome: string;
  email: string;
  celular: string;
  cpf_cnpj: string;
  senha: string;
  perfil: PerfilPrivilegiado;
  unidade?: string;
  rg?: string;
}

export interface UsuarioCriado {
  uuid: string;
  nome: string;
  email: string;
  perfil: string;
}

/** Assina um access token JWT para um usuário arbitrário (uuid real). */
export function assinarAccessToken(
  jwtService: JwtService,
  configService: ConfigService,
  usuario: { sub: string; nome: string; email: string; perfil: PerfilE2E },
): string {
  return jwtService.sign(
    {
      sub: usuario.sub,
      nome: usuario.nome,
      email: usuario.email,
      perfil: usuario.perfil,
    },
    {
      secret: configService.get<string>('JWT_SECRET'),
      expiresIn: '15m',
    },
  );
}

/**
 * Token `super` de bootstrap, usado para criar os demais usuários via `POST
 * /usuarios`. Era forjado para o admin do seed; desde o #222 (card #259) o
 * perfil efetivo é o do banco, e o token é o do `super` real dos e2e
 * (`garantirSuperE2E`), com uuid real para a FK de `aproved_by_uuid_usuario`.
 */
export async function obterTokenSuperSemente(
  knexInstance: Knex,
  jwtService: JwtService,
  configService: ConfigService,
): Promise<string> {
  return obterTokenSuperE2E(knexInstance, jwtService, configService);
}

/**
 * Cria um usuário privilegiado via `POST /usuarios` (auto-aprovado, pois não é
 * `morador`). Retorna os dados públicos do usuário criado.
 */
export async function criarUsuarioPrivilegiado(
  app: INestApplication<App>,
  superToken: string,
  payload: UsuarioPrivilegiadoPayload,
): Promise<UsuarioCriado> {
  const res = await request(app.getHttpServer())
    .post('/usuarios')
    .set('Authorization', `Bearer ${superToken}`)
    .send(payload)
    .expect(201);

  return res.body as UsuarioCriado;
}

/**
 * Conveniência: cria o usuário privilegiado e já devolve um token de acesso
 * assinado para ele mesmo. Cobre o padrão de bootstrap dos testes e2e que
 * precisam de um usuário aprovado + o token correspondente.
 */
export async function criarUsuarioPrivilegiadoComToken(
  app: INestApplication<App>,
  superToken: string,
  jwtService: JwtService,
  configService: ConfigService,
  payload: UsuarioPrivilegiadoPayload,
): Promise<{ usuario: UsuarioCriado; token: string }> {
  const usuario = await criarUsuarioPrivilegiado(app, superToken, payload);
  const token = assinarAccessToken(jwtService, configService, {
    sub: usuario.uuid,
    nome: usuario.nome,
    email: usuario.email,
    perfil: usuario.perfil as PerfilE2E,
  });

  return { usuario, token };
}
