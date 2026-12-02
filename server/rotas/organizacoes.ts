import { Router } from 'express';
import { exigirDono, operador, organizacaoDe } from '../auth.ts';
import { auditar } from '../auditoria.ts';
import type { Banco } from '../banco/conexao.ts';
import { proibido, rota, validar } from '../http.ts';
import {
  chaveDoNome,
  criarOrganizacao,
  garantirCnpjLivre,
  garantirNomeLivre,
  organizacoesDoEmail,
} from '../organizacoes.ts';
import { atualizarOrganizacaoSchema, novaOrganizacaoSchema } from '../validacao.ts';

/**
 * Rotas que só exigem login (ainda sem organização escolhida):
 * quem sou eu, a que organizações pertenço e criar uma organização nova.
 */
export function rotasConta(banco: Banco): Router {
  const router = Router();

  router.get(
    '/auth/me',
    rota(async (req, res) => {
      const usuario = req.usuario!;
      const organizacoes = usuario.emailVerificado ? await organizacoesDoEmail(banco, usuario.email) : [];
      res.json({ ok: true, ...usuario, organizacoes });
    }),
  );

  // Primeiro acesso (ou nova organização): cria organização, clínica e o vínculo de dono
  router.post(
    '/organizacoes',
    rota(async (req, res) => {
      const usuario = req.usuario!;
      if (!usuario.email || !usuario.emailVerificado) {
        throw proibido('Sua conta Google não tem e-mail verificado.');
      }
      const dados = validar(novaOrganizacaoSchema, req.body);

      const criada = await banco.transacao(async (tx) => {
        const r = await criarOrganizacao(tx, {
          nome: dados.nome, clinicaNome: dados.clinica_nome, cnpj: dados.cnpj, donoEmail: usuario.email,
        });
        await auditar(tx, {
          clinica_id: r.clinicaId,
          usuario: operador(req),
          acao: 'CRIACAO_ORGANIZACAO',
          entidade: 'organizacoes',
          entidade_id: r.organizacaoId,
          detalhes: { nome: dados.nome },
        });
        return r;
      });

      res.status(201).json({ id: criada.organizacaoId, nome: dados.nome.replace(/\s+/g, ' '), papel: 'dono' });
    }),
  );

  return router;
}

/** Dados da organização atual e da sua clínica. Só o dono altera. */
export function rotasOrganizacao(banco: Banco): Router {
  const router = Router();

  const carregar = (organizacaoId: string) =>
    banco.um(
      `SELECT o.id, o.nome, o.created_at, c.id AS clinica_id, c.nome AS clinica_nome, c.cnpj
       FROM organizacoes o JOIN clinicas c ON c.organizacao_id = o.id
       WHERE o.id = ?`,
      [organizacaoId],
    );

  router.get(
    '/organizacao',
    rota(async (req, res) => {
      const org = organizacaoDe(req);
      res.json({ ...(await carregar(org.id)), papel: org.papel });
    }),
  );

  router.put(
    '/organizacao',
    rota(async (req, res) => {
      exigirDono(req);
      const org = organizacaoDe(req);
      const dados = validar(atualizarOrganizacaoSchema, req.body);

      await banco.transacao(async (tx) => {
        if (dados.nome !== undefined) {
          const nome = dados.nome.replace(/\s+/g, ' ');
          await garantirNomeLivre(tx, nome, org.id);
          await tx.executar(`UPDATE organizacoes SET nome = ?, nome_chave = ? WHERE id = ?`, [nome, chaveDoNome(nome), org.id]);
        }
        if (dados.cnpj !== undefined) {
          await garantirCnpjLivre(tx, dados.cnpj, org.clinicaId);
          await tx.executar(`UPDATE clinicas SET cnpj = ? WHERE id = ?`, [dados.cnpj, org.clinicaId]);
        }
        if (dados.clinica_nome !== undefined) {
          await tx.executar(`UPDATE clinicas SET nome = ? WHERE id = ?`, [dados.clinica_nome, org.clinicaId]);
        }
        await auditar(tx, {
          clinica_id: org.clinicaId,
          usuario: operador(req),
          acao: 'ATUALIZACAO_ORGANIZACAO',
          entidade: 'organizacoes',
          entidade_id: org.id,
          detalhes: { campos: Object.keys(dados) },
        });
      });

      res.json({ ...(await carregar(org.id)), papel: org.papel });
    }),
  );

  return router;
}
