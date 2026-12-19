import sanitizeHtml from 'sanitize-html';

/**
 * Termos de uso do espaço (change `termos-de-uso-por-espaco`, card #307,
 * design D1 e D2, spec `espacos-reservaveis`, "Termos de uso sem HTML
 * perigoso"): o HTML do editor da administração fica só com a formatação
 * simples, sem nenhum atributo. O `div` entra porque o QEditor quebra as
 * linhas com ele. A lista é a mesma que o app usa para exibir os termos.
 */
const TAGS_PERMITIDAS = [
  'p',
  'br',
  'div',
  'strong',
  'b',
  'em',
  'i',
  'u',
  'ul',
  'ol',
  'li',
];

/**
 * As tags fora da lista saem e o texto delas fica (`discard`), salvo o de
 * `script`, `style`, `textarea` e `option`, que sai junto (`nonTextTags`
 * padrão). O `sanitize-html` está fixado na 2.17.5: a partir da 2.17.6 ele
 * exige Node 22.12 (htmlparser2 12, só ESM), e a VPS roda Node 18. Os alertas
 * da 2.17.x dependem de tags ou atributos fora desta lista (os payloads deles
 * estão em `termos-de-uso.spec.ts`).
 */
const OPCOES: sanitizeHtml.IOptions = {
  allowedTags: TAGS_PERMITIDAS,
  allowedAttributes: {},
  disallowedTagsMode: 'discard',
};

/** Uma tag do HTML limpo (sem atributos, não tem `>` dentro). */
const TAG = /<[^>]*>/g;

/**
 * Os termos limpos, ou nulo quando não sobra texto visível (só tags,
 * `&nbsp;` e espaços, como o `<p><br></p>` do editor vazio). O HTML sai bem
 * formado, com o texto escapado (`&lt;`, `&amp;`), as entidades decodificadas
 * (o `&nbsp;` vira U+00A0) e a quebra de linha como `<br />`.
 */
export function limparTermosDeUso(html: string | null): string | null {
  if (html === null) {
    return null;
  }

  const limpo = sanitizeHtml(html, OPCOES);
  const texto = limpo
    .replace(TAG, '')
    .replace(/&nbsp;/gi, ' ')
    .trim();

  return texto === '' ? null : limpo;
}
