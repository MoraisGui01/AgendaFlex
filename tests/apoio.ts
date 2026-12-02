import type { RequestHandler } from 'express';
import request from 'supertest';
import { criarApi } from '../server/app.ts';
import { abrirBanco, abrirBancoMemoria, type Banco } from '../server/banco/conexao.ts';
import { criarEsquema, TABELAS } from '../server/banco/esquema.ts';
import { type IdsDemonstracao, popularDemonstracao } from '../server/banco/semente.ts';
import { criarOrganizacao } from '../server/organizacoes.ts';
import type { ClienteWhatsapp } from '../server/whatsapp/cliente.ts';

/**
 * Apoio comum aos testes da API.
 * - Banco: SQLite em memória; com TEST_SUPABASE_DB_URL, um PostgreSQL/Supabase.
 *   ATENÇÃO: nesse banco as tabelas do AgendaFlex são APAGADAS. Use um banco descartável.
 * - Login: no lugar do Google, o e-mail vem do cabeçalho X-Teste-Email.
 */

export const URL_TESTE = process.env.TEST_SUPABASE_DB_URL?.trim();
export const EMAIL_DONO = 'dona@exemplo.com';

export async function abrirBancoDeTeste(): Promise<Banco> {
  const banco = URL_TESTE ? await abrirBanco(URL_TESTE) : await abrirBancoMemoria();
  if (URL_TESTE) await banco.script(`DROP TABLE IF EXISTS ${TABELAS.join(', ')} CASCADE`);
  return banco;
}

/** Usuário fixo no lugar do login Google: e-mail no cabeçalho X-Teste-Email (padrão: dona). */
export const autenticacaoDeTeste: RequestHandler = (req, _res, next) => {
  const email = (req.header('x-teste-email') ?? EMAIL_DONO).toLowerCase();
  req.usuario = {
    uid: `uid-${email}`,
    email,
    nome: 'Usuário de Teste',
    emailVerificado: req.header('x-teste-nao-verificado') === undefined,
  };
  next();
};

type App = ReturnType<typeof criarApi>;
type Chamada = ReturnType<ReturnType<typeof request>['get']>;

/** Cliente HTTP de uma conta, já dentro de uma organização (ou sem nenhuma). */
export function clienteHttp(app: App, email: string, organizacaoId?: string) {
  const preparar = (chamada: Chamada) => {
    chamada.set('X-Teste-Email', email);
    return organizacaoId ? chamada.set('X-Organizacao-Id', organizacaoId) : chamada;
  };
  const agente = request(app);
  return {
    get: (url: string) => preparar(agente.get(url)),
    post: (url: string) => preparar(agente.post(url)),
    put: (url: string) => preparar(agente.put(url)),
    patch: (url: string) => preparar(agente.patch(url)),
    delete: (url: string) => preparar(agente.delete(url)),
  };
}

export interface Ambiente {
  banco: Banco;
  app: App;
  organizacaoId: string;
  clinicaId: string;
  /** "prof-diego", "cli-01", "loc-centro-02"... → id gravado */
  ids: IdsDemonstracao;
  /** Cliente HTTP da dona, dentro da organização de teste */
  api: ReturnType<typeof clienteHttp>;
}

/** Esquema + uma organização "Clínica de Teste" com os dados de demonstração. */
export async function prepararAmbiente(banco: Banco, whatsapp: ClienteWhatsapp): Promise<Ambiente> {
  await criarEsquema(banco);
  const { organizacaoId, clinicaId, ids } = await banco.transacao(async (tx) => {
    const r = await criarOrganizacao(tx, { nome: 'Clínica de Teste', donoEmail: EMAIL_DONO });
    return { ...r, ids: await popularDemonstracao(tx, r.clinicaId) };
  });
  const app = criarApi(banco, autenticacaoDeTeste, whatsapp);
  return { banco, app, organizacaoId, clinicaId, ids, api: clienteHttp(app, EMAIL_DONO, organizacaoId) };
}

// Próxima quinta-feira (dia útil em que todos os locais de demonstração abrem)
export function proximaQuinta(): string {
  const d = new Date();
  d.setDate(d.getDate() + ((4 - d.getDay() + 7) % 7 || 7));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
