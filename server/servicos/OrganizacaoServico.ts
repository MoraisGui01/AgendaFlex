import type { Linha } from '../banco/conexao.ts';
import { Entidade } from '../dominio/Entidade.ts';
import { NaoEncontradoErro, ProibidoErro } from '../dominio/erros.ts';
import type { Papel, Vinculo } from '../organizacoes.ts';
import type { Repositorios } from '../repositorios/Repositorios.ts';
import { type Contexto, profissionalDe } from './Contexto.ts';

/** Só o dono da organização pode seguir. */
function exigirDono(ctx: Contexto): void {
  if (ctx.papel !== 'dono') throw new ProibidoErro('Só o dono da organização pode fazer isso.');
}

/** Conta Google: suas organizações e a criação de uma nova (antes de escolher uma). */
export class ContaServico {
  constructor(private readonly repos: Repositorios) {}

  organizacoes(email: string): Promise<Vinculo[]> {
    return this.repos.organizacoes.doEmail(email);
  }

  /** Primeiro acesso (ou nova organização): cria organização, clínica e o vínculo de dono. */
  async criarOrganizacao(dados: { nome: string; clinica_nome?: string; cnpj?: string | null }, email: string, usuario: string) {
    const nome = dados.nome.replace(/\s+/g, ' ').trim();
    const criada = await this.repos.transacao(async (r) => {
      const c = await r.organizacoes.criar({ nome, clinicaNome: dados.clinica_nome, cnpj: dados.cnpj, donoEmail: email });
      await r.daClinica(c.clinicaId).auditoria.registrar({
        usuario,
        acao: 'CRIACAO_ORGANIZACAO',
        entidade: 'organizacoes',
        entidade_id: c.organizacaoId,
        detalhes: { nome },
      });
      return c;
    });
    return { id: criada.organizacaoId, nome, papel: 'dono' as Papel };
  }
}

/** Dados da organização atual e da sua clínica. Só o dono altera. */
export class OrganizacaoServico {
  constructor(private readonly repos: Repositorios) {}

  async dados(ctx: Contexto): Promise<Linha> {
    return { ...(await this.repos.organizacoes.dados(ctx.organizacaoId)), papel: ctx.papel };
  }

  async atualizar(ctx: Contexto, dados: { nome?: string; clinica_nome?: string; cnpj?: string | null }): Promise<Linha> {
    exigirDono(ctx);
    await this.repos.daClinica(ctx.clinicaId).transacao(async (r) => {
      if (dados.nome !== undefined) await r.organizacoes.renomear(ctx.organizacaoId, dados.nome.replace(/\s+/g, ' '));
      if (dados.cnpj !== undefined) await r.organizacoes.alterarCnpj(dados.cnpj);
      if (dados.clinica_nome !== undefined) await r.organizacoes.renomearClinica(dados.clinica_nome);
      await r.auditoria.registrar({
        usuario: ctx.usuario,
        acao: 'ATUALIZACAO_ORGANIZACAO',
        entidade: 'organizacoes',
        entidade_id: ctx.organizacaoId,
        detalhes: { campos: Object.keys(dados) },
      });
    });
    return this.dados(ctx);
  }
}

/**
 * Equipe da organização: quem pode entrar nela.
 * Dono e membros veem a lista; só o dono convida, troca o papel e remove.
 * Papéis: dono e membro usam o sistema todo; profissional só a própria agenda e o próprio cadastro.
 * O convite é o próprio vínculo: quando a pessoa entrar com esse e-mail no Google, já cai na organização.
 */
export class EquipeServico {
  constructor(private readonly repos: Repositorios) {}

  listar(ctx: Contexto): Promise<Linha[]> {
    return this.repos.daClinica(ctx.clinicaId).equipe.listar(ctx.organizacaoId);
  }

  async convidar(ctx: Contexto, email: string, papel: Papel) {
    exigirDono(ctx);
    const id = await this.repos.daClinica(ctx.clinicaId).transacao(async (r) => {
      if (papel === 'profissional') await r.equipe.garantirProfissionalCadastrado(email);
      const vinculoId = await r.equipe.vincular(ctx.organizacaoId, email, papel, ctx.usuario);
      await r.auditoria.registrar({
        usuario: ctx.usuario,
        acao: 'CONVITE_EQUIPE',
        entidade: 'organizacao_usuarios',
        entidade_id: vinculoId,
        detalhes: { email, papel },
      });
      return vinculoId;
    });
    return { id, email, papel };
  }

  async alterarPapel(ctx: Contexto, id: string, papel: Papel) {
    exigirDono(ctx);
    await this.repos.daClinica(ctx.clinicaId).transacao(async (r) => {
      const membro = await r.equipe.buscar(ctx.organizacaoId, id);
      if (!membro) throw new NaoEncontradoErro('Pessoa não encontrada na equipe.');
      if (membro.papel === papel) return;
      if (membro.papel === 'dono') await r.equipe.garantirOutroDono(ctx.organizacaoId);
      if (papel === 'profissional') await r.equipe.garantirProfissionalCadastrado(membro.email);

      await r.equipe.alterarPapel(membro.id, papel);
      await r.auditoria.registrar({
        usuario: ctx.usuario,
        acao: 'PAPEL_EQUIPE',
        entidade: 'organizacao_usuarios',
        entidade_id: membro.id,
        detalhes: { email: membro.email, anterior: membro.papel, novo: papel },
      });
    });
    return { ok: true, papel };
  }

  async remover(ctx: Contexto, id: string) {
    exigirDono(ctx);
    await this.repos.daClinica(ctx.clinicaId).transacao(async (r) => {
      const membro = await r.equipe.buscar(ctx.organizacaoId, id);
      if (!membro) throw new NaoEncontradoErro('Pessoa não encontrada na equipe.');
      if (membro.papel === 'dono') await r.equipe.garantirOutroDono(ctx.organizacaoId);

      await r.equipe.remover(membro.id, Entidade.agora());
      await r.auditoria.registrar({
        usuario: ctx.usuario,
        acao: 'REMOCAO_EQUIPE',
        entidade: 'organizacao_usuarios',
        entidade_id: membro.id,
        detalhes: { email: membro.email, papel: membro.papel },
      });
    });
    return { ok: true };
  }
}

/**
 * Cadastro do próprio profissional (ligado à conta pelo e-mail).
 * Usado pelo papel profissional; e-mail, status e procedimentos só o restante da equipe altera.
 */
export class PerfilServico {
  constructor(private readonly repos: Repositorios) {}

  async exibir(ctx: Contexto): Promise<Linha | undefined> {
    return this.repos.daClinica(ctx.clinicaId).profissionais.perfil(profissionalDe(ctx));
  }

  async atualizar(ctx: Contexto, dados: Linha): Promise<Linha | undefined> {
    const id = profissionalDe(ctx);
    const campos = Object.keys(dados);
    await this.repos.daClinica(ctx.clinicaId).transacao(async (r) => {
      if (campos.length > 0) await r.profissionais.atualizar(id, dados, campos);
      await r.auditoria.registrar({
        usuario: ctx.usuario,
        acao: 'ATUALIZACAO_PROPRIO_PROFISSIONAL',
        entidade: 'profissionais',
        entidade_id: id,
        detalhes: { campos },
      });
    });
    return this.exibir(ctx);
  }
}
