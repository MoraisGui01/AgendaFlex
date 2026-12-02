import { Router } from 'express';
import { operador, organizacaoDe } from '../auth.ts';
import { auditar } from '../auditoria.ts';
import type { Banco } from '../banco/conexao.ts';
import { naoEncontrado, rota, validar } from '../http.ts';
import { estadoWhatsappSchema } from '../validacao.ts';
import type { ClienteWhatsapp } from '../whatsapp/cliente.ts';
import {
  aplicarResposta,
  carregarAgendamento,
  enviarPedidoConfirmacao,
  registrarMensagem,
  textoRetorno,
} from '../whatsapp/fluxo.ts';

/**
 * Rotas do painel do WhatsApp (com login).
 * As respostas reais dos clientes chegam pelo webhook (rotas/whatsappWebhook.ts).
 */
export function rotasWhatsapp(banco: Banco, whatsapp: ClienteWhatsapp): Router {
  const router = Router();

  // Diz ao painel se a API real está configurada ou se o sistema está no modo simulado
  router.get(
    '/whatsapp/status',
    rota(async (_req, res) => {
      res.json({
        modo: whatsapp.ativo ? 'real' : 'simulado',
        template: whatsapp.config.template || null,
        webhook: Boolean(whatsapp.config.verifyToken && whatsapp.config.appSecret),
      });
    }),
  );

  router.get(
    '/whatsapp/mensagens',
    rota(async (req, res) => {
      const mensagens = await banco.todos(
        `SELECT wm.*, c.nome AS cliente_nome
         FROM whatsapp_mensagens wm
         JOIN agendamentos a ON a.id = wm.agendamento_id
         JOIN clientes c ON c.id = a.cliente_id
         WHERE a.clinica_id = ?
         ORDER BY wm.created_at DESC
         LIMIT 30`,
        [organizacaoDe(req).clinicaId],
      );
      res.json(mensagens);
    }),
  );

  // Reenvia o pedido de confirmação ao cliente (de verdade, se a API estiver configurada)
  router.post(
    '/whatsapp/lembrete/:id',
    rota(async (req, res) => {
      const { clinicaId } = organizacaoDe(req);
      const ag = await carregarAgendamento(banco, req.params.id, clinicaId);
      if (!ag) throw naoEncontrado('Agendamento não encontrado.');

      const resultado = await enviarPedidoConfirmacao(banco, whatsapp, ag.id, { clinicaId, lembrete: true });
      await banco.transacao((tx) =>
        auditar(tx, {
          clinica_id: clinicaId,
          usuario: operador(req),
          acao: 'WHATSAPP_LEMBRETE',
          entidade: 'agendamentos',
          entidade_id: ag.id,
          detalhes: { cliente: ag.cliente_nome, entrega: resultado.entrega, erro: resultado.erro },
        }),
      );
      res.json({ ok: resultado.entrega !== 'falhou', ...resultado });
    }),
  );

  /**
   * Registra manualmente a resposta do cliente (ex.: ele confirmou por telefone)
   * ou, no modo simulado, faz o papel do cliente.
   */
  router.post(
    '/whatsapp/simular',
    rota(async (req, res) => {
      const { agendamento_id, novo_estado } = validar(estadoWhatsappSchema, req.body);
      const { clinicaId } = organizacaoDe(req);

      if (novo_estado === 'Aguardando Confirmação') {
        const resultado = await enviarPedidoConfirmacao(banco, whatsapp, agendamento_id, { clinicaId, lembrete: true });
        const ag = await carregarAgendamento(banco, agendamento_id, clinicaId);
        return res.json({ ok: true, agendamento_id, whatsapp_status: ag?.whatsapp_status, status: ag?.status, ...resultado });
      }

      const resultado = await banco.transacao(async (tx) => {
        const ag = await carregarAgendamento(tx, agendamento_id, clinicaId);
        if (!ag) throw naoEncontrado('Agendamento não encontrado.');

        const novoStatus = await aplicarResposta(tx, ag, novo_estado);
        await registrarMensagem(tx, {
          agendamento_id: ag.id,
          telefone: ag.cliente_whatsapp,
          estado: novo_estado,
          conteudo: whatsapp.ativo ? `Registrado pela recepção: ${novo_estado.toLowerCase()}.` : textoRetorno(novo_estado, ag),
          direcao: 'recebida',
          entrega: whatsapp.ativo ? null : 'simulada',
        });
        await auditar(tx, {
          clinica_id: clinicaId,
          usuario: `WhatsApp (${operador(req)})`,
          acao: `WHATSAPP_${novo_estado.toUpperCase()}`,
          entidade: 'agendamentos',
          entidade_id: ag.id,
          detalhes: { cliente: ag.cliente_nome, novo_estado },
        });

        return { ok: true, agendamento_id: ag.id, whatsapp_status: novo_estado, status: novoStatus };
      });

      res.json(resultado);
    }),
  );

  return router;
}
