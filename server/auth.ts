import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { Banco } from './banco/conexao.ts';
import { FIREBASE_PROJECT_ID } from './config.ts';
import { naoEncontrado, proibido, requisicaoInvalida, rota } from './http.ts';
import { acessoDoEmail, type Papel } from './organizacoes.ts';

export interface Usuario {
  uid: string;
  email: string;
  nome: string;
  /** O Google confirmou o e-mail: exigido para usar convites por e-mail */
  emailVerificado: boolean;
}

/** Organização (tenant) da requisição, já conferida contra a equipe. */
export interface OrganizacaoAtual {
  id: string;
  nome: string;
  papel: Papel;
  /** Clínica da organização: a chave de todos os dados (locais, agenda, clientes...) */
  clinicaId: string;
  /** Cadastro de profissional com o mesmo e-mail da conta (null se não houver) */
  profissionalId: string | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      usuario?: Usuario;
      organizacao?: OrganizacaoAtual;
    }
  }
}

// Chaves públicas do Google usadas para assinar os ID Tokens do Firebase
const CHAVES_GOOGLE = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'),
);

/** Exige um ID Token válido do Firebase em "Authorization: Bearer ..." */
export async function exigirLogin(req: Request, res: Response, next: NextFunction) {
  const cabecalho = req.header('authorization') ?? '';
  const token = cabecalho.startsWith('Bearer ') ? cabecalho.slice(7).trim() : '';
  if (!token) {
    return res.status(401).json({ error: 'Não autorizado. Faça login com sua conta Google.' });
  }

  let payload;
  try {
    ({ payload } = await jwtVerify(token, CHAVES_GOOGLE, {
      issuer: `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`,
      audience: FIREBASE_PROJECT_ID,
    }));
  } catch {
    return res.status(401).json({ error: 'Sessão expirada ou inválida. Entre novamente com o Google.' });
  }

  const email = typeof payload.email === 'string' ? payload.email.toLowerCase() : '';
  req.usuario = {
    uid: String(payload.sub ?? ''),
    email,
    nome: typeof payload.name === 'string' ? payload.name : '',
    emailVerificado: payload.email_verified === true,
  };
  return next();
}

/**
 * Exige o cabeçalho X-Organizacao-Id de uma organização em que a conta tem vínculo ativo.
 * Preenche req.organizacao; todas as rotas de dados usam req.organizacao.clinicaId.
 */
export function exigirOrganizacao(banco: Banco): RequestHandler {
  return rota(async (req, _res) => {
    const organizacaoId = req.header('x-organizacao-id')?.trim();
    if (!organizacaoId) throw requisicaoInvalida('Escolha uma organização antes de continuar.');

    const usuario = req.usuario;
    if (!usuario?.email || !usuario.emailVerificado) {
      throw proibido('Sua conta Google não tem e-mail verificado.', 'SEM_ACESSO_ORGANIZACAO');
    }
    const acesso = await acessoDoEmail(banco, organizacaoId, usuario.email);
    if (!acesso) throw proibido('Você não faz parte desta organização.', 'SEM_ACESSO_ORGANIZACAO');

    req.organizacao = {
      id: acesso.id,
      nome: acesso.nome,
      papel: acesso.papel,
      clinicaId: acesso.clinica_id,
      profissionalId: acesso.profissional_id,
    };
  }, true);
}

/**
 * O papel profissional só chega a estas rotas; qualquer outra responde 403 (lista fechada: rota nova
 * fica bloqueada até ser liberada aqui). As próprias rotas restringem os dados ao profissional.
 */
const ROTAS_DO_PROFISSIONAL: [string, RegExp][] = [
  ['POST', /^\/auth\/audit$/],
  ['GET', /^\/organizacao$/],
  ['GET', /^\/meu-perfil$/],
  ['PUT', /^\/meu-perfil$/],
  ['GET', /^\/agendamentos$/],
  ['PATCH', /^\/agendamentos\/[^/]+\/status$/],
];

export const limitarProfissional: RequestHandler = (req, _res, next) => {
  if (req.organizacao?.papel !== 'profissional') return next();
  const liberada = ROTAS_DO_PROFISSIONAL.some(([metodo, caminho]) => req.method === metodo && caminho.test(req.path));
  if (!liberada) return next(proibido('Seu acesso é de profissional: só a sua agenda e o seu cadastro.'));
  return next();
};

/** Id do cadastro do profissional logado; 404 se o e-mail não estiver em nenhum profissional. */
export function profissionalDe(req: Request): string {
  const { profissionalId } = organizacaoDe(req);
  if (!profissionalId) {
    throw naoEncontrado('Seu cadastro de profissional não foi encontrado. Fale com o dono da organização.');
  }
  return profissionalId;
}

/** A organização da requisição (só existe depois de exigirOrganizacao). */
export function organizacaoDe(req: Request): OrganizacaoAtual {
  if (!req.organizacao) throw new Error('Rota sem exigirOrganizacao.');
  return req.organizacao;
}

/** Só o dono da organização pode seguir. */
export function exigirDono(req: Request): void {
  if (organizacaoDe(req).papel !== 'dono') throw proibido('Só o dono da organização pode fazer isso.');
}

/** Nome exibido nos logs de auditoria: "Nome (email)" */
export function operador(req: Request): string {
  const u = req.usuario;
  if (!u) return 'Sistema';
  const texto = u.nome && u.email ? `${u.nome} (${u.email})` : u.nome || u.email || u.uid;
  return texto.slice(0, 120);
}
