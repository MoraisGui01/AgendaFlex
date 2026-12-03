import express, { type Router } from 'express';
import type { ListaEsperaServico, RelatorioServico, SessaoServico } from '../servicos/outros.ts';
import type { WhatsappServico } from '../servicos/WhatsappServico.ts';
import {
  estadoWhatsappSchema,
  eventoSessaoSchema,
  listaEsperaSchema,
  periodoSchema,
  statusListaEsperaSchema,
} from '../validacao.ts';
import { assinaturaValida, type ClienteWhatsapp } from '../whatsapp/cliente.ts';
import { Controlador } from './Controlador.ts';

export class ListaEsperaControlador extends Controlador {
  constructor(private readonly servico: ListaEsperaServico) {
    super();
  }

  protected registrar(router: Router): void {
    router.get(
      '/lista-espera',
      this.acao(async (req, res) => {
        res.json(await this.servico.listar(String(req.query.status ?? 'todos')));
      }),
    );

    router.post(
      '/lista-espera',
      this.acao(async (req, res) => {
        const dados = this.validar(listaEsperaSchema, req.body);
        res.status(201).json(await this.servico.inscrever(dados, this.usuario(req)));
      }),
    );

    router.patch(
      '/lista-espera/:id/status',
      this.acao(async (req, res) => {
        const { status } = this.validar(statusListaEsperaSchema, req.body);
        res.json(await this.servico.alterarStatus(req.params.id, status, this.usuario(req)));
      }),
    );
  }
}

export class RelatorioControlador extends Controlador {
  constructor(private readonly servico: RelatorioServico) {
    super();
  }

  protected registrar(router: Router): void {
    router.get(
      '/relatorios',
      this.acao(async (req, res) => {
        const { from, to } = this.validar(periodoSchema, req.query);
        res.json(await this.servico.gerar(from, to));
      }),
    );

    router.get(
      '/logs-auditoria',
      this.acao(async (req, res) => {
        res.json(await this.servico.logsDeAuditoria(req.query.limit));
      }),
    );
  }
}

export class SessaoControlador extends Controlador {
  constructor(private readonly servico: SessaoServico) {
    super();
  }

  protected registrar(router: Router): void {
    // Chamado logo após o login: se chegou aqui, a conta tem acesso
    router.get(
      '/auth/me',
      this.acao(async (req, res) => {
        res.json({ ok: true, ...req.usuario });
      }),
    );

    // Registra entrada e saída no log de auditoria
    router.post(
      '/auth/audit',
      this.acao(async (req, res) => {
        const { evento } = this.validar(eventoSessaoSchema, req.body);
        await this.servico.registrarEvento(evento, this.usuario(req), req.usuario?.uid, req.usuario?.email);
        res.status(201).json({ ok: true });
      }),
    );
  }
}

/**
 * Rotas do painel do WhatsApp (com login).
 * As respostas reais dos clientes chegam pelo webhook (WebhookWhatsappControlador).
 */
export class WhatsappControlador extends Controlador {
  constructor(private readonly servico: WhatsappServico) {
    super();
  }

  protected registrar(router: Router): void {
    // Diz ao painel se a API real está configurada ou se o sistema está no modo simulado
    router.get(
      '/whatsapp/status',
      this.acao(async (_req, res) => {
        res.json(this.servico.status());
      }),
    );

    router.get(
      '/whatsapp/mensagens',
      this.acao(async (_req, res) => {
        res.json(await this.servico.mensagens());
      }),
    );

    // Reenvia o pedido de confirmação ao cliente (de verdade, se a API estiver configurada)
    router.post(
      '/whatsapp/lembrete/:id',
      this.acao(async (req, res) => {
        res.json(await this.servico.lembrete(req.params.id, this.usuario(req)));
      }),
    );

    router.post(
      '/whatsapp/simular',
      this.acao(async (req, res) => {
        const { agendamento_id, novo_estado } = this.validar(estadoWhatsappSchema, req.body);
        res.json(await this.servico.simular(agendamento_id, novo_estado, this.usuario(req)));
      }),
    );
  }
}

/**
 * Webhook público chamado pela Meta (sem login Google).
 * GET: verificação feita uma vez ao cadastrar a URL no painel da Meta.
 * POST: respostas dos clientes e avisos de entrega, assinados com o App Secret.
 */
export class WebhookWhatsappControlador extends Controlador {
  constructor(
    private readonly servico: WhatsappServico,
    private readonly cliente: ClienteWhatsapp,
  ) {
    super();
  }

  protected registrar(router: Router): void {
    router.get('/', (req, res) => {
      const { verifyToken } = this.cliente.config;
      if (req.query['hub.mode'] === 'subscribe' && verifyToken && req.query['hub.verify_token'] === verifyToken) {
        return res.status(200).type('text/plain').send(String(req.query['hub.challenge'] ?? ''));
      }
      return res.sendStatus(403);
    });

    // Corpo bruto: a assinatura é calculada sobre os bytes exatos enviados pela Meta
    router.post(
      '/',
      express.raw({ type: '*/*', limit: '1mb' }),
      this.acao(async (req, res) => {
        const corpo = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (!assinaturaValida(corpo, req.header('x-hub-signature-256'), this.cliente.config.appSecret)) {
          return res.sendStatus(401);
        }
        let json: unknown;
        try {
          json = JSON.parse(corpo.toString('utf8'));
        } catch {
          return res.sendStatus(400);
        }
        await this.servico.processarWebhook(json);
        return res.sendStatus(200);
      }),
    );
  }
}
