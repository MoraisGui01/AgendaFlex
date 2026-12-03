import { NaoEncontradoErro } from '../dominio/erros.ts';
import type { Papel } from '../organizacoes.ts';

/**
 * Quem pede e em qual organização: todo caso de uso recebe o contexto da requisição.
 * Os dados (locais, agenda, clientes...) são da clínica da organização; os serviços pegam os
 * repositórios presos a ela com `repos.daClinica(ctx.clinicaId)`.
 */
export interface Contexto {
  organizacaoId: string;
  /** Clínica da organização: a chave de todos os dados */
  clinicaId: string;
  papel: Papel;
  /** Cadastro de profissional com o mesmo e-mail da conta (null se não houver) */
  profissionalId: string | null;
  /** Quem está fazendo a operação, para o log de auditoria: "Nome (email)" */
  usuario: string;
}

/** Cadastro do profissional logado; 404 se o e-mail da conta não estiver em nenhum profissional. */
export function profissionalDe(ctx: Contexto): string {
  if (!ctx.profissionalId) {
    throw new NaoEncontradoErro('Seu cadastro de profissional não foi encontrado. Fale com o dono da organização.');
  }
  return ctx.profissionalId;
}
