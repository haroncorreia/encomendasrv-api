import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { DataHoraLocal } from '../common/tempo/hora-local';
import { Perfil } from '../usuarios/enums/perfil.enum';
import {
  itemDeAgenda,
  itemDoMorador,
  LinhaReservaComRelacoes,
  quemReservou,
} from './consulta-reservas';
import { ModoEspaco } from './enums/modo-espaco.enum';
import { StatusReserva } from './enums/status-reserva.enum';

/** 10:00 de 10/03/2031 no condomínio. */
const AGORA: DataHoraLocal = { data: '2031-03-10', hora: '10:00' };

const ADMIN: Pick<JwtPayload, 'sub' | 'perfil'> = {
  sub: 'admin-ator',
  perfil: Perfil.ADMIN,
};
const SUPER: Pick<JwtPayload, 'sub' | 'perfil'> = {
  sub: 'super-ator',
  perfil: Perfil.SUPER,
};
const MORADOR: Pick<JwtPayload, 'sub' | 'perfil'> = {
  sub: 'morador-1',
  perfil: Perfil.MORADOR,
};

/** Quem registrou: o admin ou o `super` (gravados também como quem decidiu). */
const REGISTRADORES = {
  admin: { uuid: 'admin-1', nome: 'Admin Que Registrou', perfil: Perfil.ADMIN },
  super: { uuid: 'super-1', nome: 'Super Que Registrou', perfil: Perfil.SUPER },
} as const;

/**
 * Linha da consulta com relações: reserva confirmada de amanhã, das 08:00 às
 * 09:00, do `morador-1`, sem ciência da taxa. Com `registrador`, feita pela
 * administração, como a API a grava (registrada e decidida por quem
 * registrou).
 */
function linha(
  registrador?: keyof typeof REGISTRADORES,
): LinhaReservaComRelacoes {
  const quem = registrador ? REGISTRADORES[registrador] : null;

  return {
    uuid: 'reserva-1',
    uuid_condominio: 'cond-a',
    uuid_espaco: 'espaco-1',
    uuid_unidade: 'unidade-1',
    uuid_usuario: 'morador-1',
    data: '2031-03-11',
    hora_inicio: '08:00:00',
    hora_fim: '09:00:00',
    status: StatusReserva.CONFIRMADA,
    motivo: null,
    cancelada_por: null,
    cancelada_em: null,
    decidida_por: quem?.uuid ?? null,
    decidida_em: quem ? new Date('2031-03-10T15:00:00Z') : null,
    registrada_por: quem?.uuid ?? null,
    ciencia_em: null,
    uuid_historico_espaco: null,
    created_at: new Date('2031-03-10T15:00:00Z'),
    created_by: 'quem@teste.com',
    updated_at: new Date('2031-03-10T15:00:00Z'),
    updated_by: 'quem@teste.com',
    espaco_nome: 'Quadra de tênis',
    espaco_modo: ModoEspaco.HORARIO,
    unidade_codigo: '0303',
    unidade_quadra: '03',
    unidade_lote: '03',
    usuario_nome: 'Morador Um',
    usuario_perfil: Perfil.MORADOR,
    usuario_aproved_at: new Date('2030-01-01T12:00:00Z'),
    usuario_deleted_at: null,
    usuario_uuid_unidade: 'unidade-1',
    cancelador_nome: null,
    cancelador_perfil: null,
    decisor_nome: quem?.nome ?? null,
    decisor_perfil: quem?.perfil ?? null,
    registrador_nome: quem?.nome ?? null,
    registrador_perfil: quem?.perfil ?? null,
  };
}

/**
 * Itens de resposta da reserva feita pela administração (change
 * `reserva-pela-administracao`, tarefa 3.1, design D6): a agenda mostra quem
 * registrou (`registrada_por`, com o `super` como "Plataforma" para quem não
 * é `super`); o morador só sabe que foi feita pela administração.
 */
describe('consulta-reservas: reserva feita pela administração', () => {
  describe('itemDeAgenda: registrada_por', () => {
    it.each<
      [
        string,
        keyof typeof REGISTRADORES | undefined,
        Pick<JwtPayload, 'sub' | 'perfil'>,
        { uuid: string; nome: string } | null,
      ]
    >([
      ['reserva do próprio morador, vista pelo admin', undefined, ADMIN, null],
      ['reserva do próprio morador, vista pelo super', undefined, SUPER, null],
      [
        'registrada pelo admin, vista pelo admin',
        'admin',
        ADMIN,
        { uuid: 'admin-1', nome: 'Admin Que Registrou' },
      ],
      [
        'registrada pelo admin, vista pelo super',
        'admin',
        SUPER,
        { uuid: 'admin-1', nome: 'Admin Que Registrou' },
      ],
      [
        'registrada pelo super, vista pelo admin: "Plataforma"',
        'super',
        ADMIN,
        { uuid: 'super-1', nome: 'Plataforma' },
      ],
      [
        'registrada pelo super, vista pelo super',
        'super',
        SUPER,
        { uuid: 'super-1', nome: 'Super Que Registrou' },
      ],
    ])('%s', (_rotulo, registrador, ator, esperado) => {
      const item = itemDeAgenda(linha(registrador), ator, AGORA);

      expect(item.registrada_por).toEqual(esperado);
      // Quem reservou continua sendo o morador.
      expect(item.reservado_por).toEqual({
        uuid: 'morador-1',
        nome: 'Morador Um',
        situacao: 'ativo',
      });
    });
  });

  describe('itemDoMorador: feita_pela_administracao', () => {
    it('reserva do próprio morador: false', () => {
      expect(itemDoMorador(linha(), MORADOR, AGORA)).toMatchObject({
        feita_pela_administracao: false,
        minha: true,
        pode_cancelar: true,
      });
    });

    it.each(['admin', 'super'] as const)(
      'registrada pelo %s: true, e é do morador (minha e pode_cancelar), sem nenhum dado de quem registrou',
      (registrador) => {
        const item = itemDoMorador(linha(registrador), MORADOR, AGORA);
        const quem = REGISTRADORES[registrador];

        expect(item).toMatchObject({
          feita_pela_administracao: true,
          minha: true,
          pode_cancelar: true,
          reservado_por: { uuid: 'morador-1', nome: 'Morador Um' },
        });
        expect(item).not.toHaveProperty('registrada_por');
        const json = JSON.stringify(item);
        for (const dado of [quem.uuid, quem.nome, 'Plataforma']) {
          expect(json).not.toContain(dado);
        }
      },
    );
  });
});

/**
 * Ciência da taxa (change `ciencia-da-taxa-na-reserva`, card #308, tarefa
 * 2.6, design D7, spec `reservas-de-espacos`, "Agenda do condomínio para o
 * admin", "Ciência na agenda"): o item da agenda traz `ciencia_em`, o
 * instante da ciência ou nulo; o item do morador não muda.
 */
describe('consulta-reservas: ciência da taxa', () => {
  const CIENCIA = new Date('2031-03-10T15:00:00Z');

  const comCiencia = (): LinhaReservaComRelacoes => ({
    ...linha(),
    ciencia_em: CIENCIA,
    uuid_historico_espaco: 'registro-1',
  });

  it.each([ADMIN, SUPER])(
    'Ciência na agenda: a reserva com ciência traz ciencia_em com o instante (visto pelo %o)',
    (ator) => {
      expect(itemDeAgenda(comCiencia(), ator, AGORA)).toMatchObject({
        ciencia_em: CIENCIA,
      });
    },
  );

  it('Ciência na agenda: sem ciência registrada, ciencia_em é nulo', () => {
    expect(itemDeAgenda(linha(), ADMIN, AGORA)).toHaveProperty(
      'ciencia_em',
      null,
    );
  });

  it('a referência ao histórico não vai para a agenda', () => {
    expect(itemDeAgenda(comCiencia(), ADMIN, AGORA)).not.toHaveProperty(
      'uuid_historico_espaco',
    );
  });

  it('o item do morador (POST /reservas e /reservas/minhas) não ganha a ciência', () => {
    const item = itemDoMorador(comCiencia(), MORADOR, AGORA);

    expect(item).not.toHaveProperty('ciencia_em');
    expect(item).not.toHaveProperty('uuid_historico_espaco');
  });
});

/**
 * Quem reservou, na disponibilidade do espaço com `exibir_quem_reservou`
 * (change `exibir-quem-reservou-por-espaco`, card #280, tarefa 2.1, design
 * D2 e D3): o nome completo só de quem ainda é morador ativo da unidade da
 * reserva, a unidade e se a reserva aguarda aprovação; nada além disso.
 */
describe('consulta-reservas: quemReservou', () => {
  const UNIDADE = { unidade: '0303', quadra: '03', lote: '03' };

  it('morador ativo: nome completo e unidade, sem aguardar aprovação', () => {
    expect(quemReservou(linha())).toEqual({
      nome: 'Morador Um',
      unidade: UNIDADE,
      aguardando_aprovacao: false,
    });
  });

  it.each<[string, Partial<LinhaReservaComRelacoes>]>([
    ['revogado', { usuario_aproved_at: null }],
    ['excluído', { usuario_deleted_at: new Date('2031-03-01T12:00:00Z') }],
    ['que mudou de unidade', { usuario_uuid_unidade: 'unidade-2' }],
    ['que ficou sem unidade', { usuario_uuid_unidade: null }],
  ])(
    'quem reservou %s: nome nulo, só a unidade da reserva',
    (_rotulo, mudanca) => {
      expect(quemReservou({ ...linha(), ...mudanca })).toEqual({
        nome: null,
        unidade: UNIDADE,
        aguardando_aprovacao: false,
      });
    },
  );

  it('Reserva aguardando aprovação: pendente traz aguardando_aprovacao verdadeiro, com o nome de quem pediu', () => {
    expect(
      quemReservou({ ...linha(), status: StatusReserva.PENDENTE }),
    ).toEqual({
      nome: 'Morador Um',
      unidade: UNIDADE,
      aguardando_aprovacao: true,
    });
  });

  it.each(['admin', 'super'] as const)(
    'Reserva feita pela administração (%s): o morador em nome de quem foi feita, sem nenhum dado de quem a registrou',
    (registrador) => {
      const quem = REGISTRADORES[registrador];
      const resultado = quemReservou(linha(registrador));

      expect(resultado).toEqual({
        nome: 'Morador Um',
        unidade: UNIDADE,
        aguardando_aprovacao: false,
      });
      const json = JSON.stringify(resultado);
      for (const dado of [quem.uuid, quem.nome, 'Plataforma']) {
        expect(json).not.toContain(dado);
      }
    },
  );

  it('só nome, unidade e aguardando_aprovacao: sem uuid, e-mail, autoria nem quem registrou ou decidiu', () => {
    const resultado = quemReservou(linha('admin'));

    expect(Object.keys(resultado).sort()).toEqual([
      'aguardando_aprovacao',
      'nome',
      'unidade',
    ]);
    expect(Object.keys(resultado.unidade).sort()).toEqual([
      'lote',
      'quadra',
      'unidade',
    ]);
    const json = JSON.stringify(resultado);
    for (const dado of [
      'morador-1',
      'unidade-1',
      'reserva-1',
      'espaco-1',
      'cond-a',
      'quem@teste.com',
    ]) {
      expect(json).not.toContain(dado);
    }
  });
});
