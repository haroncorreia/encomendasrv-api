export interface PushPayload {
  title: string;
  body: string;
  data?: Record<string, string>;
}

/** Opções do envio (change `reservas-de-espacos`, design D6). */
export interface OpcoesEnvioPush {
  /**
   * `data` de cada aparelho, a partir do `app_version` dele (nulo quando o
   * aparelho não informou). Substitui o `payload.data`: serve para mandar um
   * `deep_link` só aos apps que conhecem a tela. Sem a opção, todos recebem o
   * `payload.data`, como antes.
   */
  dataPorVersao?: (appVersion: string | null) => Record<string, string>;
}
