import type { Router } from 'express';
import { ProibidoErro } from '../dominio/erros.ts';
import type { ContaServico, EquipeServico, OrganizacaoServico, PerfilServico } from '../servicos/OrganizacaoServico.ts';
import { atualizarOrganizacaoSchema, conviteSchema, meuPerfilSchema, novaOrganizacaoSchema, papelSchema } from '../validacao.ts';
import { Controlador } from './Controlador.ts';

/**
 * Rotas que só exigem login (ainda sem organização escolhida):
 * quem sou eu, a que organizações pertenço e criar uma organização nova.
 */
export class ContaControlador extends Controlador {
  constructor(private readonly servico: ContaServico) {
    super();
  }

  protected registrar(router: Router): void {
    router.get(
      '/auth/me',
      this.acao(async (req, res) => {
        const usuario = req.usuario!;
        const organizacoes = usuario.emailVerificado ? await this.servico.organizacoes(usuario.email) : [];
        res.json({ ok: true, ...usuario, organizacoes });
      }),
    );

    router.post(
      '/organizacoes',
      this.acao(async (req, res) => {
        const usuario = req.usuario!;
        if (!usuario.email || !usuario.emailVerificado) throw new ProibidoErro('Sua conta Google não tem e-mail verificado.');
        const dados = this.validar(novaOrganizacaoSchema, req.body);
        res.status(201).json(await this.servico.criarOrganizacao(dados, usuario.email, this.usuario(req)));
      }),
    );
  }
}

/** Dados da organização atual e da sua clínica. */
export class OrganizacaoControlador extends Controlador {
  constructor(private readonly servico: OrganizacaoServico) {
    super();
  }

  protected registrar(router: Router): void {
    router.get(
      '/organizacao',
      this.acao(async (req, res) => {
        res.json(await this.servico.dados(this.contexto(req)));
      }),
    );

    router.put(
      '/organizacao',
      this.acao(async (req, res) => {
        const ctx = this.contexto(req);
        // Papel antes da validação: membro recebe 403 mesmo com dados inválidos
        if (ctx.papel !== 'dono') throw new ProibidoErro('Só o dono da organização pode fazer isso.');
        res.json(await this.servico.atualizar(ctx, this.validar(atualizarOrganizacaoSchema, req.body)));
      }),
    );
  }
}

/** Equipe: dono convida, troca o papel e remove; todos veem a lista. */
export class EquipeControlador extends Controlador {
  constructor(private readonly servico: EquipeServico) {
    super();
  }

  protected registrar(router: Router): void {
    router.get(
      '/equipe',
      this.acao(async (req, res) => {
        res.json(await this.servico.listar(this.contexto(req)));
      }),
    );

    router.post(
      '/equipe',
      this.acao(async (req, res) => {
        const ctx = this.contexto(req);
        if (ctx.papel !== 'dono') throw new ProibidoErro('Só o dono da organização pode fazer isso.');
        const { email, papel } = this.validar(conviteSchema, req.body);
        res.status(201).json(await this.servico.convidar(ctx, email, papel));
      }),
    );

    router.patch(
      '/equipe/:id/papel',
      this.acao(async (req, res) => {
        const ctx = this.contexto(req);
        if (ctx.papel !== 'dono') throw new ProibidoErro('Só o dono da organização pode fazer isso.');
        const { papel } = this.validar(papelSchema, req.body);
        res.json(await this.servico.alterarPapel(ctx, req.params.id, papel));
      }),
    );

    router.delete(
      '/equipe/:id',
      this.acao(async (req, res) => {
        res.json(await this.servico.remover(this.contexto(req), req.params.id));
      }),
    );
  }
}

/** Cadastro do próprio profissional: nome, CPF, registro no conselho e especialidade. */
export class PerfilControlador extends Controlador {
  constructor(private readonly servico: PerfilServico) {
    super();
  }

  protected registrar(router: Router): void {
    router.get(
      '/meu-perfil',
      this.acao(async (req, res) => {
        res.json(await this.servico.exibir(this.contexto(req)));
      }),
    );

    router.put(
      '/meu-perfil',
      this.acao(async (req, res) => {
        // Campo fora da lista (e-mail, status, procedimentos...) é recusado, não ignorado em silêncio
        const proibidos = Object.keys(req.body ?? {}).filter((c) => !(c in meuPerfilSchema.shape));
        if (proibidos.length > 0) {
          throw new ProibidoErro('Você só pode alterar nome, CPF, registro no conselho e especialidade.');
        }
        res.json(await this.servico.atualizar(this.contexto(req), this.validar(meuPerfilSchema, req.body)));
      }),
    );
  }
}
