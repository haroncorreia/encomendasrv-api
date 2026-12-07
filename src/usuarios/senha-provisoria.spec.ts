import * as crypto from 'crypto';
import {
  expiracaoDaSenhaProvisoria,
  gerarSenhaProvisoria,
  TAMANHO_SENHA_PROVISORIA,
  VALIDADE_SENHA_PROVISORIA_DIAS,
} from './senha-provisoria';

/**
 * Senha provisória do morador criado pela administração (change
 * `admins-e-moradores-por-condominio`, card #259, decisão 3 do design).
 */
describe('gerarSenhaProvisoria', () => {
  /** A política do `update-password` e do `CreateFuncionarioDto`. */
  const POLITICA_DE_SENHA = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[\W_]).{8,}$/;
  const AMBIGUOS = ['0', 'O', '1', 'l', 'I'];
  const AMOSTRAS = 2000;

  const amostras = () =>
    Array.from({ length: AMOSTRAS }, () => gerarSenhaProvisoria());

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('tem 10 caracteres', () => {
    expect(TAMANHO_SENHA_PROVISORIA).toBe(10);
    for (const senha of amostras()) {
      expect(senha).toHaveLength(10);
    }
  });

  it('sempre atende a política de senha (maiúscula, minúscula, dígito e símbolo)', () => {
    const recusadas = amostras().filter((s) => !POLITICA_DE_SENHA.test(s));

    expect(recusadas).toEqual([]);
  });

  it('nunca usa os caracteres ambíguos 0/O e 1/l/I', () => {
    const comAmbiguos = amostras().filter((s) =>
      AMBIGUOS.some((c) => s.includes(c)),
    );

    expect(comAmbiguos).toEqual([]);
  });

  it('não repete a senha entre gerações', () => {
    expect(new Set(amostras()).size).toBe(AMOSTRAS);
  });

  it('sorteia com crypto.randomInt', () => {
    const randomInt = jest.fn(() => 0);
    let gerar: typeof gerarSenhaProvisoria = () => '';

    jest.isolateModules(() => {
      jest.doMock('crypto', () => ({
        ...jest.requireActual<typeof crypto>('crypto'),
        randomInt,
      }));
      ({ gerarSenhaProvisoria: gerar } = jest.requireActual<{
        gerarSenhaProvisoria: typeof gerarSenhaProvisoria;
      }>('./senha-provisoria'));
    });

    const senha = gerar();

    expect(randomInt).toHaveBeenCalled();
    // Com o sorteio fixo, a senha é sempre a mesma: nada vem de outra fonte.
    expect(gerar()).toBe(senha);
  });
});

describe('expiracaoDaSenhaProvisoria', () => {
  it('vale 7 dias a partir de agora', () => {
    const agora = new Date('2026-12-06T12:00:00.000Z');

    expect(VALIDADE_SENHA_PROVISORIA_DIAS).toBe(7);
    expect(expiracaoDaSenhaProvisoria(agora).toISOString()).toBe(
      '2026-12-13T12:00:00.000Z',
    );
  });
});
