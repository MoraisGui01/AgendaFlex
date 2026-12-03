import type { Linha } from '../banco/conexao.ts';
import { RequisicaoInvalidaErro } from '../dominio/erros.ts';
import {
  chaveDoNome,
  criarOrganizacao,
  garantirCnpjLivre,
  garantirNomeLivre,
  normalizarEmail,
  type OrganizacaoCriada,
  organizacoesDoEmail,
  type Papel,
  vincular,
  type Vinculo,
} from '../organizacoes.ts';
import { Repositorio } from './Repositorio.ts';

/**
 * Organizações (tenants) e a clínica de cada uma.
 * As regras de nome único e CNPJ ficam em server/organizacoes.ts, usadas também pelos scripts.
 */
export class OrganizacaoRepositorio extends Repositorio {
  doEmail(email: string): Promise<Vinculo[]> {
    return organizacoesDoEmail(this.banco, email);
  }

  /** Cria organização, clínica e o vínculo de dono. Use dentro de uma transação. */
  criar(dados: { nome: string; clinicaNome?: string; cnpj?: string | null; donoEmail: string }): Promise<OrganizacaoCriada> {
    return criarOrganizacao(this.banco, dados);
  }

  dados(organizacaoId: string): Promise<Linha | undefined> {
    return this.banco.um(
      `SELECT o.id, o.nome, o.created_at, c.id AS clinica_id, c.nome AS clinica_nome, c.cnpj
       FROM organizacoes o JOIN clinicas c ON c.organizacao_id = o.id
       WHERE o.id = ?`,
      [organizacaoId],
    );
  }

  async renomear(organizacaoId: string, nome: string): Promise<void> {
    await garantirNomeLivre(this.banco, nome, organizacaoId);
    await this.banco.executar(`UPDATE organizacoes SET nome = ?, nome_chave = ? WHERE id = ?`, [nome, chaveDoNome(nome), organizacaoId]);
  }

  async alterarCnpj(cnpj: string | null): Promise<void> {
    await garantirCnpjLivre(this.banco, cnpj, this.clinicaId);
    await this.banco.executar(`UPDATE clinicas SET cnpj = ? WHERE id = ?`, [cnpj, this.clinicaId]);
  }

  async renomearClinica(nome: string): Promise<void> {
    await this.banco.executar(`UPDATE clinicas SET nome = ? WHERE id = ?`, [nome, this.clinicaId]);
  }
}

export interface Membro {
  id: string;
  email: string;
  papel: Papel;
}

/** Equipe da organização: e-mails com papel de dono, membro ou profissional. */
export class EquipeRepositorio extends Repositorio {
  /** Membros ativos; o profissional com o mesmo e-mail vem junto (são a mesma pessoa). */
  listar(organizacaoId: string): Promise<Linha[]> {
    return this.banco.todos(
      `SELECT ou.id, ou.email, ou.papel, ou.convidado_por, ou.created_at,
              (SELECT p.id FROM profissionais p
               WHERE p.clinica_id = ? AND p.email = ou.email AND p.deleted_at IS NULL LIMIT 1) AS profissional_id,
              (SELECT p.nome FROM profissionais p
               WHERE p.clinica_id = ? AND p.email = ou.email AND p.deleted_at IS NULL LIMIT 1) AS profissional_nome
       FROM organizacao_usuarios ou
       WHERE ou.organizacao_id = ? AND ou.removido_em IS NULL
       ORDER BY CASE ou.papel WHEN 'dono' THEN 0 ELSE 1 END, ou.email`,
      [this.clinicaId, this.clinicaId, organizacaoId],
    );
  }

  /** Liga o e-mail (ou reativa um vínculo removido); devolve o id do vínculo. */
  vincular(organizacaoId: string, email: string, papel: Papel, convidadoPor: string): Promise<string> {
    return vincular(this.banco, organizacaoId, email, papel, convidadoPor);
  }

  buscar(organizacaoId: string, id: string): Promise<Membro | undefined> {
    return this.banco.um<Membro>(
      `SELECT id, email, papel FROM organizacao_usuarios WHERE id = ? AND organizacao_id = ? AND removido_em IS NULL`,
      [id, organizacaoId],
    );
  }

  async alterarPapel(id: string, papel: Papel): Promise<void> {
    await this.banco.executar(`UPDATE organizacao_usuarios SET papel = ? WHERE id = ?`, [papel, id]);
  }

  async remover(id: string, agora: string): Promise<void> {
    await this.banco.executar(`UPDATE organizacao_usuarios SET removido_em = ? WHERE id = ?`, [agora, id]);
  }

  /** Antes de tirar um dono (remoção ou troca de papel): precisa sobrar pelo menos outro. */
  async garantirOutroDono(organizacaoId: string): Promise<void> {
    const donos = await this.banco.um<{ total: number }>(
      `SELECT CAST(COUNT(*) AS INTEGER) AS total FROM organizacao_usuarios
       WHERE organizacao_id = ? AND papel = 'dono' AND removido_em IS NULL`,
      [organizacaoId],
    );
    if (Number(donos?.total ?? 0) <= 1) throw new RequisicaoInvalidaErro('A organização precisa de pelo menos um dono.');
  }

  /** Para dar o papel de profissional, o e-mail precisa estar num profissional da clínica. */
  async garantirProfissionalCadastrado(email: string): Promise<void> {
    const profissional = await this.banco.um(`SELECT id FROM profissionais WHERE clinica_id = ? AND email = ? AND deleted_at IS NULL`, [
      this.clinicaId,
      normalizarEmail(email),
    ]);
    if (!profissional) {
      throw new RequisicaoInvalidaErro('Para o papel de profissional, cadastre antes um profissional com esse e-mail.');
    }
  }
}
