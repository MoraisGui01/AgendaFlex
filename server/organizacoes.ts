import crypto from 'node:crypto';
import type { Banco } from './banco/conexao.ts';
import { conflito, requisicaoInvalida } from './http.ts';

/**
 * Organização = tenant. Cada organização tem exatamente uma clínica (a chave dos dados: locais,
 * profissionais, clientes, agenda...) e uma equipe de e-mails com papel de dono, membro ou profissional.
 * O profissional só vê a própria agenda e o próprio cadastro (ligado pelo e-mail a profissionais).
 */

export type Papel = 'dono' | 'membro' | 'profissional';

export interface Vinculo {
  id: string;
  nome: string;
  papel: Papel;
}

export interface OrganizacaoCriada {
  organizacaoId: string;
  clinicaId: string;
}

/** Chave do nome único: "Clínica  Sol" e "clinica sol" viram "clinica sol". */
export function chaveDoNome(nome: string): string {
  return nome
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export const normalizarEmail = (email: string) => email.trim().toLowerCase();

/** Lança 409 se outra organização já usa esse nome. */
/** Para dar o papel de profissional, o e-mail precisa estar num profissional da clínica. */
export async function garantirProfissionalCadastrado(banco: Banco, clinicaId: string, email: string): Promise<void> {
  const profissional = await banco.um(`SELECT id FROM profissionais WHERE clinica_id = ? AND email = ? AND deleted_at IS NULL`, [
    clinicaId,
    normalizarEmail(email),
  ]);
  if (!profissional) {
    throw requisicaoInvalida('Para o papel de profissional, cadastre antes um profissional com esse e-mail.');
  }
}

export async function garantirNomeLivre(banco: Banco, nome: string, ignorarId?: string): Promise<void> {
  const existente = await banco.um(`SELECT id FROM organizacoes WHERE nome_chave = ? AND id != ?`, [
    chaveDoNome(nome),
    ignorarId ?? '',
  ]);
  if (existente) throw conflito('Já existe uma organização com esse nome. Escolha outro.');
}

/** Cria organização, clínica e o dono. Use dentro de uma transação. */
export async function criarOrganizacao(
  tx: Banco,
  dados: { nome: string; clinicaNome?: string; cnpj?: string | null; donoEmail: string },
): Promise<OrganizacaoCriada> {
  const nome = dados.nome.replace(/\s+/g, ' ').trim();
  await garantirNomeLivre(tx, nome);
  await garantirCnpjLivre(tx, dados.cnpj ?? null);

  const organizacaoId = crypto.randomUUID();
  const clinicaId = crypto.randomUUID();
  const agora = new Date().toISOString();

  await tx.executar(`INSERT INTO organizacoes (id, nome, nome_chave, created_at) VALUES (?, ?, ?, ?)`, [
    organizacaoId, nome, chaveDoNome(nome), agora,
  ]);
  await tx.executar(`INSERT INTO clinicas (id, organizacao_id, nome, cnpj, created_at) VALUES (?, ?, ?, ?, ?)`, [
    clinicaId, organizacaoId, dados.clinicaNome?.trim() || nome, dados.cnpj || null, agora,
  ]);
  await vincular(tx, organizacaoId, dados.donoEmail, 'dono', 'Sistema');
  return { organizacaoId, clinicaId };
}

/** CNPJ é opcional, mas não pode se repetir entre clínicas. */
export async function garantirCnpjLivre(banco: Banco, cnpj: string | null, ignorarClinicaId?: string): Promise<void> {
  if (!cnpj) return;
  const existente = await banco.um(`SELECT id FROM clinicas WHERE cnpj = ? AND id != ?`, [cnpj, ignorarClinicaId ?? '']);
  if (existente) throw conflito('Este CNPJ já está cadastrado em outra organização.');
}

/**
 * Liga um e-mail à organização. Se o vínculo existia e foi removido, ele é reativado com o novo papel.
 * Devolve o id do vínculo.
 */
export async function vincular(tx: Banco, organizacaoId: string, email: string, papel: Papel, convidadoPor: string): Promise<string> {
  const emailNormalizado = normalizarEmail(email);
  const existente = await tx.um(`SELECT id, removido_em FROM organizacao_usuarios WHERE organizacao_id = ? AND email = ?`, [
    organizacaoId, emailNormalizado,
  ]);
  if (existente) {
    if (!existente.removido_em) throw conflito('Esta pessoa já faz parte da equipe.');
    await tx.executar(`UPDATE organizacao_usuarios SET removido_em = NULL, papel = ?, convidado_por = ? WHERE id = ?`, [
      papel, convidadoPor, existente.id,
    ]);
    return existente.id;
  }
  const id = crypto.randomUUID();
  await tx.executar(
    `INSERT INTO organizacao_usuarios (id, organizacao_id, email, papel, convidado_por, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    [id, organizacaoId, emailNormalizado, papel, convidadoPor, new Date().toISOString()],
  );
  return id;
}

/** Organizações em que o e-mail tem vínculo ativo, em ordem alfabética. */
export function organizacoesDoEmail(banco: Banco, email: string): Promise<Vinculo[]> {
  return banco.todos<Vinculo>(
    `SELECT o.id, o.nome, ou.papel
     FROM organizacao_usuarios ou
     JOIN organizacoes o ON o.id = ou.organizacao_id
     WHERE ou.email = ? AND ou.removido_em IS NULL
     ORDER BY o.nome`,
    [normalizarEmail(email)],
  );
}

/**
 * Vínculo ativo do e-mail com a organização, com a clínica dela e o cadastro de profissional com o
 * mesmo e-mail (não arquivado); undefined se não houver vínculo.
 */
export function acessoDoEmail(banco: Banco, organizacaoId: string, email: string) {
  return banco.um<{ id: string; nome: string; papel: Papel; clinica_id: string; profissional_id: string | null }>(
    `SELECT o.id, o.nome, ou.papel, c.id AS clinica_id,
            (SELECT p.id FROM profissionais p
             WHERE p.clinica_id = c.id AND p.email = ou.email AND p.deleted_at IS NULL LIMIT 1) AS profissional_id
     FROM organizacao_usuarios ou
     JOIN organizacoes o ON o.id = ou.organizacao_id
     JOIN clinicas c ON c.organizacao_id = o.id
     WHERE ou.organizacao_id = ? AND ou.email = ? AND ou.removido_em IS NULL`,
    [organizacaoId, normalizarEmail(email)],
  );
}

/**
 * Organização de demonstração criada pela primeira versão do sistema (clínica fixa "clinica-paulista-01").
 * Se ela existir e ainda não tiver dono, liga o e-mail informado como dono.
 */
export const CLINICA_DEMONSTRACAO = 'clinica-paulista-01';

export async function garantirDonoDemonstracao(banco: Banco, email: string | null): Promise<boolean> {
  if (!email) return false;
  return banco.transacao(async (tx) => {
    const clinica = await tx.um(`SELECT organizacao_id FROM clinicas WHERE id = ?`, [CLINICA_DEMONSTRACAO]);
    if (!clinica) return false;
    const dono = await tx.um(
      `SELECT id FROM organizacao_usuarios WHERE organizacao_id = ? AND papel = 'dono' AND removido_em IS NULL`,
      [clinica.organizacao_id],
    );
    if (dono) return false;
    const existente = await tx.um(`SELECT id FROM organizacao_usuarios WHERE organizacao_id = ? AND email = ?`, [
      clinica.organizacao_id, normalizarEmail(email),
    ]);
    if (existente) {
      await tx.executar(`UPDATE organizacao_usuarios SET papel = 'dono', removido_em = NULL WHERE id = ?`, [existente.id]);
    } else {
      await vincular(tx, clinica.organizacao_id, email, 'dono', 'Sistema');
    }
    return true;
  });
}
