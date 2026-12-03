import express, { type RequestHandler } from 'express';
import { exigirLogin } from './auth.ts';
import type { Banco } from './banco/conexao.ts';
import { AgendamentoControlador } from './controladores/AgendamentoControlador.ts';
import { CadastroControlador } from './controladores/CadastroControlador.ts';
import type { Controlador } from './controladores/Controlador.ts';
import { HorariosControlador } from './controladores/HorariosControlador.ts';
import {
  ListaEsperaControlador,
  RelatorioControlador,
  SessaoControlador,
  WebhookWhatsappControlador,
  WhatsappControlador,
} from './controladores/outros.ts';
import { tratadorDeErros } from './http.ts';
import { Repositorios } from './repositorios/Repositorios.ts';
import { AgendamentoServico } from './servicos/AgendamentoServico.ts';
import { AgendaServico } from './servicos/AgendaServico.ts';
import { CadastroServico } from './servicos/CadastroServico.ts';
import { ClienteServico } from './servicos/ClienteServico.ts';
import { BloqueioServico, DisponibilidadeServico } from './servicos/HorariosServico.ts';
import { ListaEsperaServico, RelatorioServico, SessaoServico } from './servicos/outros.ts';
import { WhatsappServico } from './servicos/WhatsappServico.ts';
import { clienteSchema, localSchema, procedimentoSchema, profissionalSchema } from './validacao.ts';
import { type ClienteWhatsapp, criarClienteWhatsapp } from './whatsapp/cliente.ts';

/**
 * Raiz de composição: cria os repositórios, os serviços e os controladores
 * e liga uns aos outros por injeção de dependência (cada classe recebe no construtor o que usa).
 * A autenticação e o cliente do WhatsApp podem ser trocados nos testes.
 */
export function criarApi(
  banco: Banco,
  autenticacao: RequestHandler = exigirLogin,
  whatsapp: ClienteWhatsapp = criarClienteWhatsapp(),
) {
  // Camada de dados
  const repos = new Repositorios(banco);

  // Camada de serviços (casos de uso)
  const agenda = new AgendaServico(repos);
  const whatsappServico = new WhatsappServico(repos, whatsapp, agenda);

  // Camada HTTP
  const controladores: Controlador[] = [
    new SessaoControlador(new SessaoServico(repos)),
    new CadastroControlador('/locais', new CadastroServico(repos, (r) => r.locais, 'LOCAL'), localSchema as any),
    new CadastroControlador('/profissionais', new CadastroServico(repos, (r) => r.profissionais, 'PROFISSIONAL'), profissionalSchema as any),
    new CadastroControlador('/clientes', new ClienteServico(repos), clienteSchema as any),
    new CadastroControlador('/procedimentos', new CadastroServico(repos, (r) => r.procedimentos, 'PROCEDIMENTO'), procedimentoSchema as any),
    new AgendamentoControlador(agenda, new AgendamentoServico(repos, agenda, whatsappServico)),
    new HorariosControlador(new DisponibilidadeServico(repos), new BloqueioServico(repos)),
    new ListaEsperaControlador(new ListaEsperaServico(repos)),
    new WhatsappControlador(whatsappServico),
    new RelatorioControlador(new RelatorioServico(repos)),
  ];

  const app = express();

  // Webhook da Meta: público e antes do express.json, pois precisa do corpo bruto para validar a assinatura
  app.use('/api/whatsapp/webhook', new WebhookWhatsappControlador(whatsappServico, whatsapp).criarRouter());

  app.use(express.json({ limit: '100kb' }));

  // Rota pública usada para saber se o servidor está no ar
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, servico: 'AgendaFlex API', banco: banco.tipo });
  });

  // Daqui para baixo, só com login Google
  const api = express.Router();
  api.use(autenticacao);
  for (const controlador of controladores) api.use(controlador.criarRouter());
  api.use((_req, res) => {
    res.status(404).json({ error: 'Rota não encontrada.' });
  });

  app.use('/api', api);
  app.use(tratadorDeErros);
  return app;
}
