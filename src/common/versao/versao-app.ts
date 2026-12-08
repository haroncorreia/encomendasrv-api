/**
 * Versão do app informada pelo aparelho (`device_tokens.app_version`), no
 * formato `MAJOR.MINOR.PATCH` (change `reservas-de-espacos`, design D6).
 */
const FORMATO_VERSAO = /^(\d+)\.(\d+)\.(\d+)$/;

function partes(versao: string): [number, number, number] | null {
  const encontrada = FORMATO_VERSAO.exec(versao.trim());
  return encontrada
    ? [Number(encontrada[1]), Number(encontrada[2]), Number(encontrada[3])]
    : null;
}

/**
 * `versao` ≥ `minima`, comparando número a número (1.10.0 > 1.5.0). Versão
 * ausente ou fora do formato `MAJOR.MINOR.PATCH` (inclusive com sufixo de
 * pré-lançamento ou de build) conta como antiga: devolve `false`.
 */
export function versaoMaiorOuIgual(
  versao: string | null | undefined,
  minima: string,
): boolean {
  const atual = versao ? partes(versao) : null;
  const alvo = partes(minima);

  if (!atual || !alvo) {
    return false;
  }

  for (let i = 0; i < 3; i++) {
    if (atual[i] !== alvo[i]) {
      return atual[i] > alvo[i];
    }
  }
  return true;
}
