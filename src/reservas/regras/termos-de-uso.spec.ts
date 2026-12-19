import { limparTermosDeUso } from './termos-de-uso';

/**
 * Limpeza dos termos de uso do espaço (change `termos-de-uso-por-espaco`,
 * card #307, tarefa 1.2, design D1 e D2, spec `espacos-reservaveis`, "Termos
 * de uso sem HTML perigoso"): só a formatação simples do editor, sem nenhum
 * atributo; termos que ficam sem texto viram nulo.
 */
describe('limparTermosDeUso', () => {
  it('Admin grava os termos com formatação: parágrafos, negrito, itálico, sublinhado e listas ficam como vieram', () => {
    const html =
      '<p>Regras do <strong>salão</strong> e da <b>quadra</b>:</p>' +
      '<div><em>Leia</em> com <i>atenção</i> e <u>assine</u>.</div>' +
      '<ul><li>Sem som alto</li></ul>' +
      '<ol><li>Limpar</li><li>Devolver a chave</li></ol>';

    expect(limparTermosDeUso(html)).toBe(html);
  });

  it('a quebra de linha fica, no formato <br />', () => {
    expect(limparTermosDeUso('<div>Linha 1<br>Linha 2</div>')).toBe(
      '<div>Linha 1<br />Linha 2</div>',
    );
  });

  it.each([
    ['script', '<p>Antes</p><script>alert(1)</script><p>Depois</p>'],
    ['style', '<p>Antes</p><style>p { color: red }</style><p>Depois</p>'],
  ])('remove <%s> junto com o conteúdo', (_tag, html) => {
    expect(limparTermosDeUso(html)).toBe('<p>Antes</p><p>Depois</p>');
  });

  it('remove <img onerror> e <iframe>', () => {
    expect(
      limparTermosDeUso(
        '<p>Texto<img src=x onerror=alert(1)></p>' +
          '<iframe src="https://exemplo.com/x"></iframe>',
      ),
    ).toBe('<p>Texto</p>');
  });

  it('remove os atributos style e class (e qualquer outro) das tags permitidas', () => {
    expect(
      limparTermosDeUso(
        '<p style="color:red" class="destaque" onclick="alert(1)">Texto ' +
          '<strong style="font-size:40px">forte</strong></p>',
      ),
    ).toBe('<p>Texto <strong>forte</strong></p>');
  });

  it('remove o link javascript:, mas mantém o texto do link', () => {
    expect(
      limparTermosDeUso(
        '<p>Veja o <a href="javascript:alert(1)">link</a>.</p>',
      ),
    ).toBe('<p>Veja o link.</p>');
  });

  it('Script e atributos de evento: sem script, imagem, atributo de evento nem link, e o texto "link" continua', () => {
    expect(
      limparTermosDeUso(
        '<script>alert(1)</script><img src=x onerror=alert(1)>' +
          '<a href="javascript:alert(1)">link</a>',
      ),
    ).toBe('link');
  });

  it('as tags fora da lista saem e o texto delas fica', () => {
    expect(
      limparTermosDeUso(
        '<h1>Título</h1><p><span style="color:red">Texto</span> ' +
          '<font color="red">colorido</font></p>',
      ),
    ).toBe('Título<p>Texto colorido</p>');
  });

  it('o texto sai escapado: "<" e "&" digitados viram entidades', () => {
    expect(limparTermosDeUso('<p>Crianças < 12 anos & acompanhante</p>')).toBe(
      '<p>Crianças &lt; 12 anos &amp; acompanhante</p>',
    );
  });

  it('o &nbsp; entre palavras vira o caractere de espaço não separável (U+00A0)', () => {
    expect(limparTermosDeUso('<p>das&nbsp;8h</p>')).toBe('<p>das\u00a08h</p>');
  });

  it('as tags abertas sem fechamento são fechadas', () => {
    expect(limparTermosDeUso('<p><strong>Atenção')).toBe(
      '<p><strong>Atenção</strong></p>',
    );
  });

  it('Só formatação vazia: <p><br></p> com &nbsp; e espaços vira nulo', () => {
    expect(
      limparTermosDeUso('<p><br></p> &nbsp; <div>&nbsp;</div>\n'),
    ).toBeNull();
  });

  it.each([
    '',
    '   ',
    '<br>',
    '<div><br></div>',
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
  ])('sem texto visível depois da limpeza (%j): nulo', (html) => {
    expect(limparTermosDeUso(html)).toBeNull();
  });

  it('nulo continua nulo', () => {
    expect(limparTermosDeUso(null)).toBeNull();
  });

  /**
   * Alertas do `sanitize-html` até a 2.17.x (a versão fixada é a 2.17.5,
   * porque as seguintes exigem Node 22.12): cada um depende de uma tag ou de
   * um atributo fora desta lista. Os payloads dos alertas não passam aqui.
   */
  describe('alertas do sanitize-html 2.17.x, que não se aplicam a esta lista', () => {
    it('GHSA-jxwj-j7wr-gfrw (</textarea/>, exige textarea permitido): nulo', () => {
      expect(
        limparTermosDeUso(
          '<textarea></textarea/><img src=x onerror="alert(document.domain)">',
        ),
      ).toBeNull();
    });

    it('GHSA-x3q4-9hxx-gx8m (noscript fechado por implicação, exige img com src): sem imagem', () => {
      expect(
        limparTermosDeUso(
          '<div><noscript></div><img src="http://evil.test/t.gif"></noscript>',
        ),
      ).toBeNull();
    });

    it('GHSA-g8qq-57p8-ggw5 (SMIL do SVG, exige svg e animate com atributos): só o texto', () => {
      expect(
        limparTermosDeUso(
          '<svg><a><animate attributeName="href" ' +
            'values="#safe;javascript:alert(\'XSS\')" dur="0s" fill="freeze">' +
            '</animate><text x="10" y="20">Clique</text></a></svg>',
        ),
      ).toBe('Clique');
    });

    it('GHSA-cv27-6wvh-8x7j (meta refresh, exige meta com atributos): nulo', () => {
      expect(
        limparTermosDeUso(
          '<meta http-equiv="refresh" content="0;url=javascript:alert(1)">',
        ),
      ).toBeNull();
    });
  });
});
