import { tokenAtual } from './firebase';

export class ErroApi extends Error {
  constructor(
    mensagem: string,
    public readonly status: number,
    /** Código estável devolvido pelo servidor (ex.: SEM_ACESSO_ORGANIZACAO) */
    public readonly codigo?: string,
  ) {
    super(mensagem);
  }
}

// Organização escolhida: vai em toda chamada no cabeçalho X-Organizacao-Id
let organizacaoAtual: string | null = null;
let aoPerderAcesso: (() => void) | null = null;

export function definirOrganizacao(id: string | null) {
  organizacaoAtual = id;
}

/** Chamado quando o servidor diz que a conta não faz mais parte da organização escolhida. */
export function quandoPerderAcesso(fn: (() => void) | null) {
  aoPerderAcesso = fn;
}

async function requisitar(metodo: string, url: string, corpo?: unknown, renovarToken = false): Promise<Response> {
  const token = await tokenAtual(renovarToken);
  const cabecalhos: Record<string, string> = {};
  if (token) cabecalhos.Authorization = `Bearer ${token}`;
  if (organizacaoAtual) cabecalhos['X-Organizacao-Id'] = organizacaoAtual;
  if (corpo !== undefined) cabecalhos['Content-Type'] = 'application/json';

  return fetch(url, {
    method: metodo,
    headers: cabecalhos,
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
}

/** Chama a API com o token do Firebase. Se o token expirou (401), renova e tenta mais uma vez. */
async function chamar<T>(metodo: string, url: string, corpo?: unknown): Promise<T> {
  let resposta = await requisitar(metodo, url, corpo);
  if (resposta.status === 401) resposta = await requisitar(metodo, url, corpo, true);

  const dados = await resposta.json().catch(() => ({}));
  if (!resposta.ok) {
    if (dados.codigo === 'SEM_ACESSO_ORGANIZACAO') aoPerderAcesso?.();
    throw new ErroApi(dados.error ?? `Erro na requisição (${resposta.status}).`, resposta.status, dados.codigo);
  }
  return dados as T;
}

export const api = {
  get: <T>(url: string) => chamar<T>('GET', url),
  post: <T>(url: string, corpo?: unknown) => chamar<T>('POST', url, corpo ?? {}),
  put: <T>(url: string, corpo: unknown) => chamar<T>('PUT', url, corpo),
  patch: <T>(url: string, corpo: unknown) => chamar<T>('PATCH', url, corpo),
  delete: <T>(url: string) => chamar<T>('DELETE', url),
};

export function mensagemDeErro(erro: unknown): string {
  return erro instanceof Error ? erro.message : 'Algo deu errado. Tente novamente.';
}
