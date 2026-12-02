import { Router } from 'express';
import { operador, organizacaoDe, profissionalDe } from '../auth.ts';
import { auditar } from '../auditoria.ts';
import type { Banco } from '../banco/conexao.ts';
import { proibido, rota, validar } from '../http.ts';
import { meuPerfilSchema } from '../validacao.ts';

const CAMPOS = 'id, nome, cpf, registro_conselho, especialidade, email, status';

/**
 * Cadastro do próprio profissional (ligado à conta pelo e-mail).
 * Usado pelo papel profissional; e-mail, status e procedimentos só o restante da equipe altera.
 */
export function rotasPerfil(banco: Banco): Router {
  const router = Router();

  const carregar = (clinicaId: string, id: string) =>
    banco.um(`SELECT ${CAMPOS} FROM profissionais WHERE id = ? AND clinica_id = ? AND deleted_at IS NULL`, [id, clinicaId]);

  router.get(
    '/meu-perfil',
    rota(async (req, res) => {
      res.json(await carregar(organizacaoDe(req).clinicaId, profissionalDe(req)));
    }),
  );

  router.put(
    '/meu-perfil',
    rota(async (req, res) => {
      // Campo fora da lista (e-mail, status, procedimentos...) é recusado, não ignorado em silêncio
      const proibidos = Object.keys(req.body ?? {}).filter((c) => !(c in meuPerfilSchema.shape));
      if (proibidos.length > 0) {
        throw proibido('Você só pode alterar nome, CPF, registro no conselho e especialidade.');
      }
      const dados = validar(meuPerfilSchema, req.body);
      const { clinicaId } = organizacaoDe(req);
      const id = profissionalDe(req);
      const campos = Object.keys(dados) as (keyof typeof dados)[];

      await banco.transacao(async (tx) => {
        if (campos.length > 0) {
          await tx.executar(
            `UPDATE profissionais SET ${campos.map((c) => `${c} = ?`).join(', ')} WHERE id = ? AND clinica_id = ?`,
            [...campos.map((c) => dados[c]), id, clinicaId],
          );
        }
        await auditar(tx, {
          clinica_id: clinicaId,
          usuario: operador(req),
          acao: 'ATUALIZACAO_PROPRIO_PROFISSIONAL',
          entidade: 'profissionais',
          entidade_id: id,
          detalhes: { campos },
        });
      });

      res.json(await carregar(clinicaId, id));
    }),
  );

  return router;
}
