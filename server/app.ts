import express, { type RequestHandler } from 'express';
import { exigirLogin, exigirOrganizacao, limitarProfissional } from './auth.ts';
import type { Banco } from './banco/conexao.ts';
import { tratadorDeErros } from './http.ts';
import { rotasAgendamentos } from './rotas/agendamentos.ts';
import { rotasCadastros } from './rotas/cadastros.ts';
import { rotasEquipe } from './rotas/equipe.ts';
import { rotasDisponibilidade } from './rotas/disponibilidade.ts';
import { rotasListaEspera } from './rotas/listaEspera.ts';
import { rotasConta, rotasOrganizacao } from './rotas/organizacoes.ts';
import { rotasPerfil } from './rotas/perfil.ts';
import { rotasRelatorios } from './rotas/relatorios.ts';
import { rotasSessao } from './rotas/sessao.ts';
import { rotasWhatsapp } from './rotas/whatsapp.ts';
import { rotasWebhookWhatsapp } from './rotas/whatsappWebhook.ts';
import { type ClienteWhatsapp, criarClienteWhatsapp } from './whatsapp/cliente.ts';

/**
 * Monta a API. A autenticação e o cliente do WhatsApp podem ser trocados nos testes.
 */
export function criarApi(
  banco: Banco,
  autenticacao: RequestHandler = exigirLogin,
  whatsapp: ClienteWhatsapp = criarClienteWhatsapp(),
) {
  const app = express();

  // Webhook da Meta: público e antes do express.json, pois precisa do corpo bruto para validar a assinatura
  app.use('/api/whatsapp/webhook', rotasWebhookWhatsapp(banco, whatsapp));

  app.use(express.json({ limit: '100kb' }));

  // Rota pública usada para saber se o servidor está no ar
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, servico: 'AgendaFlex API', banco: banco.tipo });
  });

  // Daqui para baixo, só com login Google
  const api = express.Router();
  api.use(autenticacao);
  // Antes de escolher a organização: quem sou eu, minhas organizações, criar organização
  api.use(rotasConta(banco));

  // Daqui para baixo, só dentro de uma organização (cabeçalho X-Organizacao-Id) de que a conta faz parte
  api.use(exigirOrganizacao(banco));
  // Papel profissional: só a própria agenda e o próprio cadastro
  api.use(limitarProfissional);
  api.use(rotasSessao(banco));
  api.use(rotasPerfil(banco));
  api.use(rotasOrganizacao(banco));
  api.use(rotasEquipe(banco));
  api.use(rotasCadastros(banco));
  api.use(rotasAgendamentos(banco, whatsapp));
  api.use(rotasDisponibilidade(banco));
  api.use(rotasListaEspera(banco));
  api.use(rotasWhatsapp(banco, whatsapp));
  api.use(rotasRelatorios(banco));
  api.use((_req, res) => {
    res.status(404).json({ error: 'Rota não encontrada.' });
  });

  app.use('/api', api);
  app.use(tratadorDeErros);
  return app;
}
