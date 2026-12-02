import { Router } from 'express';
import { operador, organizacaoDe } from '../auth.ts';
import { auditar } from '../auditoria.ts';
import type { Banco } from '../banco/conexao.ts';
import { rota, validar } from '../http.ts';
import { eventoSessaoSchema } from '../validacao.ts';

/**
 * Registra entrada e saída no log de auditoria da organização escolhida.
 * (GET /auth/me fica em rotas/organizacoes.ts, pois roda antes de haver organização.)
 */
export function rotasSessao(banco: Banco): Router {
  const router = Router();

  router.post(
    '/auth/audit',
    rota(async (req, res) => {
      const { evento } = validar(eventoSessaoSchema, req.body);
      await auditar(banco, {
        clinica_id: organizacaoDe(req).clinicaId,
        usuario: operador(req),
        acao: evento,
        entidade: 'autenticacao',
        entidade_id: req.usuario?.uid ?? 'desconhecido',
        detalhes: { email: req.usuario?.email ?? '', provedor: 'google.com' },
      });
      res.status(201).json({ ok: true });
    }),
  );

  return router;
}
