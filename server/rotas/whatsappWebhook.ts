import express, { Router } from 'express';
import type { Banco } from '../banco/conexao.ts';
import { rota } from '../http.ts';
import { assinaturaValida, type ClienteWhatsapp } from '../whatsapp/cliente.ts';
import { processarWebhook } from '../whatsapp/fluxo.ts';

/**
 * Webhook público chamado pela Meta (sem login Google).
 * GET: verificação feita uma vez ao cadastrar a URL no painel da Meta.
 * POST: respostas dos clientes e avisos de entrega, assinados com o App Secret.
 */
export function rotasWebhookWhatsapp(banco: Banco, whatsapp: ClienteWhatsapp): Router {
  const router = Router();

  router.get('/', (req, res) => {
    const { verifyToken } = whatsapp.config;
    if (req.query['hub.mode'] === 'subscribe' && verifyToken && req.query['hub.verify_token'] === verifyToken) {
      return res.status(200).type('text/plain').send(String(req.query['hub.challenge'] ?? ''));
    }
    return res.sendStatus(403);
  });

  // Corpo bruto: a assinatura é calculada sobre os bytes exatos enviados pela Meta
  router.post(
    '/',
    express.raw({ type: '*/*', limit: '1mb' }),
    rota(async (req, res) => {
      const corpo = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!assinaturaValida(corpo, req.header('x-hub-signature-256'), whatsapp.config.appSecret)) {
        return res.sendStatus(401);
      }

      let json: unknown;
      try {
        json = JSON.parse(corpo.toString('utf8'));
      } catch {
        return res.sendStatus(400);
      }

      await processarWebhook(banco, whatsapp, json);
      return res.sendStatus(200);
    }),
  );

  return router;
}
