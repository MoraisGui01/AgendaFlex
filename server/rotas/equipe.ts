import { Router } from 'express';
import { exigirDono, operador, organizacaoDe } from '../auth.ts';
import { auditar } from '../auditoria.ts';
import type { Banco } from '../banco/conexao.ts';
import { naoEncontrado, requisicaoInvalida, rota, validar } from '../http.ts';
import { garantirProfissionalCadastrado, vincular } from '../organizacoes.ts';
import { conviteSchema, papelSchema } from '../validacao.ts';

/**
 * Equipe da organização: quem pode entrar nela.
 * Dono e membros veem a lista; só o dono convida, troca o papel e remove.
 * Papéis: dono e membro usam o sistema todo; profissional só a própria agenda e o próprio cadastro.
 * O convite é o próprio vínculo: quando a pessoa entrar com esse e-mail no Google, já cai na organização.
 */
export function rotasEquipe(banco: Banco): Router {
  const router = Router();

  router.get(
    '/equipe',
    rota(async (req, res) => {
      const org = organizacaoDe(req);
      // Membro e profissional são a mesma pessoa quando o e-mail coincide
      const membros = await banco.todos(
        `SELECT ou.id, ou.email, ou.papel, ou.convidado_por, ou.created_at,
                (SELECT p.id FROM profissionais p
                 WHERE p.clinica_id = ? AND p.email = ou.email AND p.deleted_at IS NULL LIMIT 1) AS profissional_id,
                (SELECT p.nome FROM profissionais p
                 WHERE p.clinica_id = ? AND p.email = ou.email AND p.deleted_at IS NULL LIMIT 1) AS profissional_nome
         FROM organizacao_usuarios ou
         WHERE ou.organizacao_id = ? AND ou.removido_em IS NULL
         ORDER BY CASE ou.papel WHEN 'dono' THEN 0 ELSE 1 END, ou.email`,
        [org.clinicaId, org.clinicaId, org.id],
      );
      res.json(membros);
    }),
  );

  router.post(
    '/equipe',
    rota(async (req, res) => {
      exigirDono(req);
      const org = organizacaoDe(req);
      const { email, papel } = validar(conviteSchema, req.body);

      const id = await banco.transacao(async (tx) => {
        if (papel === 'profissional') await garantirProfissionalCadastrado(tx, org.clinicaId, email);
        const vinculoId = await vincular(tx, org.id, email, papel, operador(req));
        await auditar(tx, {
          clinica_id: org.clinicaId,
          usuario: operador(req),
          acao: 'CONVITE_EQUIPE',
          entidade: 'organizacao_usuarios',
          entidade_id: vinculoId,
          detalhes: { email, papel },
        });
        return vinculoId;
      });

      res.status(201).json({ id, email, papel });
    }),
  );

  router.patch(
    '/equipe/:id/papel',
    rota(async (req, res) => {
      exigirDono(req);
      const org = organizacaoDe(req);
      const { papel } = validar(papelSchema, req.body);

      await banco.transacao(async (tx) => {
        const membro = await tx.um(
          `SELECT id, email, papel FROM organizacao_usuarios WHERE id = ? AND organizacao_id = ? AND removido_em IS NULL`,
          [req.params.id, org.id],
        );
        if (!membro) throw naoEncontrado('Pessoa não encontrada na equipe.');
        if (membro.papel === papel) return;
        if (membro.papel === 'dono') await garantirOutroDono(tx, org.id);
        if (papel === 'profissional') await garantirProfissionalCadastrado(tx, org.clinicaId, membro.email);

        await tx.executar(`UPDATE organizacao_usuarios SET papel = ? WHERE id = ?`, [papel, membro.id]);
        await auditar(tx, {
          clinica_id: org.clinicaId,
          usuario: operador(req),
          acao: 'PAPEL_EQUIPE',
          entidade: 'organizacao_usuarios',
          entidade_id: membro.id,
          detalhes: { email: membro.email, anterior: membro.papel, novo: papel },
        });
      });

      res.json({ ok: true, papel });
    }),
  );

  router.delete(
    '/equipe/:id',
    rota(async (req, res) => {
      exigirDono(req);
      const org = organizacaoDe(req);

      await banco.transacao(async (tx) => {
        const membro = await tx.um(
          `SELECT id, email, papel FROM organizacao_usuarios WHERE id = ? AND organizacao_id = ? AND removido_em IS NULL`,
          [req.params.id, org.id],
        );
        if (!membro) throw naoEncontrado('Pessoa não encontrada na equipe.');
        if (membro.papel === 'dono') await garantirOutroDono(tx, org.id);

        await tx.executar(`UPDATE organizacao_usuarios SET removido_em = ? WHERE id = ?`, [new Date().toISOString(), membro.id]);
        await auditar(tx, {
          clinica_id: org.clinicaId,
          usuario: operador(req),
          acao: 'REMOCAO_EQUIPE',
          entidade: 'organizacao_usuarios',
          entidade_id: membro.id,
          detalhes: { email: membro.email, papel: membro.papel },
        });
      });

      res.json({ ok: true });
    }),
  );

  return router;
}

/** Antes de tirar um dono (remoção ou troca de papel): precisa sobrar pelo menos outro. */
async function garantirOutroDono(tx: Banco, organizacaoId: string): Promise<void> {
  const donos = await tx.um<{ total: number }>(
    `SELECT CAST(COUNT(*) AS INTEGER) AS total FROM organizacao_usuarios
     WHERE organizacao_id = ? AND papel = 'dono' AND removido_em IS NULL`,
    [organizacaoId],
  );
  if (Number(donos?.total ?? 0) <= 1) throw requisicaoInvalida('A organização precisa de pelo menos um dono.');
}
