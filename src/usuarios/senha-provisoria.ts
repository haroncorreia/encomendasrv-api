import { randomInt } from 'crypto';

/**
 * Senha provisória do morador criado pela administração (change
 * `admins-e-moradores-por-condominio`, card #259, decisão 3 do design). A API
 * gera a senha, grava só o hash e a devolve uma única vez, na resposta da
 * criação ou da regeneração. Ela nunca vai para log nem para auditoria.
 */
export const TAMANHO_SENHA_PROVISORIA = 10;

/** Depois disso, o sign-in recusa a senha provisória (decisão 4). */
export const VALIDADE_SENHA_PROVISORIA_DIAS = 7;

const MS_POR_DIA = 24 * 60 * 60 * 1000;

// Sem os caracteres ambíguos 0/O e 1/l/I, porque o admin entrega a senha
// pessoalmente e o morador a digita. Os símbolos também evitam `*`, `_`, `~` e
// a crase, que formatam texto no WhatsApp.
const MINUSCULAS = 'abcdefghijkmnopqrstuvwxyz';
const MAIUSCULAS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const DIGITOS = '23456789';
const SIMBOLOS = '@#$%&!?+=';

/** Uma classe de cada, para passar na política do `update-password`. */
const CLASSES = [MINUSCULAS, MAIUSCULAS, DIGITOS, SIMBOLOS];
const TODOS = CLASSES.join('');

function sortear(alfabeto: string): string {
  return alfabeto[randomInt(alfabeto.length)];
}

/**
 * 10 caracteres sorteados com `crypto.randomInt`: um de cada classe
 * (minúscula, maiúscula, dígito e símbolo) e o resto do alfabeto inteiro, em
 * ordem embaralhada (Fisher-Yates).
 */
export function gerarSenhaProvisoria(): string {
  const caracteres = CLASSES.map(sortear);

  while (caracteres.length < TAMANHO_SENHA_PROVISORIA) {
    caracteres.push(sortear(TODOS));
  }

  for (let i = caracteres.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [caracteres[i], caracteres[j]] = [caracteres[j], caracteres[i]];
  }

  return caracteres.join('');
}

/** Fim da validade de uma senha provisória gerada em `agora`. */
export function expiracaoDaSenhaProvisoria(agora: Date = new Date()): Date {
  return new Date(
    agora.getTime() + VALIDADE_SENHA_PROVISORIA_DIAS * MS_POR_DIA,
  );
}
