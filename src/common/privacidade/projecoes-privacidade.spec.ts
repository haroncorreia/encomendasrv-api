import {
  Condominio,
  StatusCondominio,
} from '../../condominios/interfaces/condominio.interface';
import { Perfil } from '../../usuarios/enums/perfil.enum';
import { NOME_PLATAFORMA } from './privacidade.constants';
import {
  projetarAprovador,
  projetarCondominio,
  projetarFuncionarioEncomenda,
} from './projecoes-privacidade';

/**
 * Projeções dos objetos embutidos para quem não é `super` (spec
 * `privacidade-dados-em-respostas`, card #239, Issues #193 e #223): funções
 * puras, sem banco. O `super` recebe os objetos como hoje.
 */
describe('Projeções de privacidade dos objetos embutidos', () => {
  const QUEM_NAO_E_SUPER = [Perfil.ADMIN, Perfil.PORTARIA, Perfil.MORADOR];
  const ator = (perfil: Perfil) => ({ perfil });
  const QUANDO = new Date('2026-12-05T12:00:00Z');

  describe('projetarCondominio', () => {
    const CONDOMINIO: Condominio = {
      uuid: 'condo-a',
      nome: 'Recanto Verde',
      cnpj: '12345678000195',
      cep: '69915676',
      endereco: 'Avenida Tucunaré, 411',
      bairro: 'Portal da Amazônia',
      cidade: 'Rio Branco',
      uf: 'AC',
      telefone: '68992226858',
      email: 'contato@recantoverdeac.com.br',
      status: StatusCondominio.SUSPENSO,
      motivo_suspensao: 'Contrato em revisão',
      status_alterado_em: QUANDO,
      status_alterado_por: 'dono@plataforma.com',
      cadastro_publico: true,
      fuso_horario: 'America/Rio_Branco',
      created_at: QUANDO,
      created_by: 'seed',
      updated_at: QUANDO,
      updated_by: 'dono@plataforma.com',
      deleted_at: null,
      deleted_by: null,
    };

    it.each(QUEM_NAO_E_SUPER)(
      '%s recebe só os campos de negócio, com o endereço',
      (perfil) => {
        expect(projetarCondominio(CONDOMINIO, ator(perfil))).toEqual({
          uuid: 'condo-a',
          nome: 'Recanto Verde',
          cnpj: '12345678000195',
          cep: '69915676',
          endereco: 'Avenida Tucunaré, 411',
          bairro: 'Portal da Amazônia',
          cidade: 'Rio Branco',
          uf: 'AC',
          telefone: '68992226858',
          email: 'contato@recantoverdeac.com.br',
        });
      },
    );

    it('super recebe o objeto completo, como hoje', () => {
      expect(projetarCondominio(CONDOMINIO, ator(Perfil.SUPER))).toBe(
        CONDOMINIO,
      );
    });

    it.each([...QUEM_NAO_E_SUPER, Perfil.SUPER])(
      '%s: condomínio ausente continua null',
      (perfil) => {
        expect(projetarCondominio(null, ator(perfil))).toBeNull();
      },
    );
  });

  describe('projetarAprovador', () => {
    /** Linha do aprovador sem as credenciais, como o service já a entrega. */
    const aprovador = (perfil: Perfil) => ({
      uuid: 'uuid-aprovador',
      uuid_condominio: perfil === Perfil.SUPER ? null : 'condo-a',
      uuid_unidade: null,
      nome: 'Ana Aprovadora',
      cpf_cnpj: '12345678901',
      rg: '1234567',
      email: 'ana@condominio.com',
      celular: '68999990000',
      perfil,
      aproved_at: QUANDO,
      aproved_by_uuid_usuario: null,
      activated_at: QUANDO,
      created_at: QUANDO,
      created_by: 'seed',
      updated_at: QUANDO,
      updated_by: 'seed',
      deleted_at: null,
      deleted_by: null,
    });

    it.each(QUEM_NAO_E_SUPER)(
      '%s: aprovador comum vem como {uuid, nome, email}, sem CPF, RG, celular nem perfil',
      (perfil) => {
        expect(
          projetarAprovador(aprovador(Perfil.ADMIN), ator(perfil)),
        ).toEqual({
          uuid: 'uuid-aprovador',
          nome: 'Ana Aprovadora',
          email: 'ana@condominio.com',
        });
      },
    );

    it.each(QUEM_NAO_E_SUPER)(
      '%s: aprovador super vem como {uuid, nome: "Plataforma"}, sem email',
      (perfil) => {
        const projetado = projetarAprovador(
          aprovador(Perfil.SUPER),
          ator(perfil),
        );

        expect(projetado).toEqual({
          uuid: 'uuid-aprovador',
          nome: NOME_PLATAFORMA,
        });
        expect(projetado).not.toHaveProperty('email');
      },
    );

    it.each([Perfil.ADMIN, Perfil.SUPER])(
      'super recebe o aprovador (%s) como hoje',
      (perfilDoAprovador) => {
        const linha = aprovador(perfilDoAprovador);

        expect(projetarAprovador(linha, ator(Perfil.SUPER))).toBe(linha);
      },
    );

    it.each([...QUEM_NAO_E_SUPER, Perfil.SUPER])(
      '%s: usuário sem aprovação continua com aprovado_por null',
      (perfil) => {
        expect(projetarAprovador(null, ator(perfil))).toBeNull();
      },
    );
  });

  describe('projetarFuncionarioEncomenda (decisão 6 do design)', () => {
    const funcionario = (perfil: Perfil) => ({
      uuid: 'uuid-funcionario',
      uuid_condominio: perfil === Perfil.SUPER ? null : 'condo-a',
      nome: 'Paulo Porteiro',
      email: 'paulo@condominio.com',
      celular: '68988887777',
      perfil,
    });

    it.each([Perfil.ADMIN, Perfil.PORTARIA])(
      '%s, funcionário comum: {uuid, uuid_condominio, nome, email, perfil}, sem celular',
      (perfil) => {
        expect(
          projetarFuncionarioEncomenda(
            funcionario(Perfil.PORTARIA),
            ator(perfil),
          ),
        ).toEqual({
          uuid: 'uuid-funcionario',
          uuid_condominio: 'condo-a',
          nome: 'Paulo Porteiro',
          email: 'paulo@condominio.com',
          perfil: Perfil.PORTARIA,
        });
      },
    );

    it.each([Perfil.ADMIN, Perfil.PORTARIA])(
      '%s, funcionário super: {uuid, nome: "Plataforma"}, sem email nem celular',
      (perfil) => {
        expect(
          projetarFuncionarioEncomenda(funcionario(Perfil.SUPER), ator(perfil)),
        ).toEqual({ uuid: 'uuid-funcionario', nome: NOME_PLATAFORMA });
      },
    );

    it('morador, funcionário comum: só {nome}', () => {
      expect(
        projetarFuncionarioEncomenda(
          funcionario(Perfil.PORTARIA),
          ator(Perfil.MORADOR),
        ),
      ).toEqual({ nome: 'Paulo Porteiro' });
    });

    it('morador, funcionário super: {nome: "Plataforma"}', () => {
      expect(
        projetarFuncionarioEncomenda(
          funcionario(Perfil.SUPER),
          ator(Perfil.MORADOR),
        ),
      ).toEqual({ nome: NOME_PLATAFORMA });
    });

    it.each([Perfil.PORTARIA, Perfil.ADMIN, Perfil.SUPER])(
      'super recebe o funcionário (%s) como hoje',
      (perfilDoFuncionario) => {
        const linha = funcionario(perfilDoFuncionario);

        expect(projetarFuncionarioEncomenda(linha, ator(Perfil.SUPER))).toBe(
          linha,
        );
      },
    );

    it.each([...QUEM_NAO_E_SUPER, Perfil.SUPER])(
      '%s: sem funcionário, continua null',
      (perfil) => {
        expect(projetarFuncionarioEncomenda(null, ator(perfil))).toBeNull();
      },
    );
  });
});
