import type { Linha } from '../banco/conexao.ts';
import type { Agendamento, EstadoWhatsapp } from '../dominio/Agendamento.ts';
import { ErroAplicacao, NaoEncontradoErro } from '../dominio/erros.ts';
import { MensagemConfirmacao } from '../dominio/MensagemConfirmacao.ts';
import { RelogioDaClinica } from '../dominio/Relogio.ts';
import type { AgendamentoResumido } from '../repositorios/AgendamentoRepositorio.ts';
import type { Entrega } from '../repositorios/outros.ts';
import type { Repositorios } from '../repositorios/Repositorios.ts';
import { chaveTelefone, type ClienteWhatsapp } from '../whatsapp/cliente.ts';
import type { AgendaServico } from './AgendaServico.ts';
import type { Contexto } from './Contexto.ts';

export interface ResultadoEnvio {
  entrega: Entrega;
  erro?: string;
}

const ORDEM_ENTREGA: Record<string, number> = { enviada: 1, entregue: 2, lida: 3 };
const STATUS_META: Record<string, Entrega> = { sent: 'enviada', delivered: 'entregue', read: 'lida', failed: 'falhou' };

/**
 * Confirmação de presença pelo WhatsApp: pedido ao agendar, lembretes, respostas do cliente
 * (pelo webhook real da Meta ou registradas no painel) e avisos de entrega.
 * Depende da interface ClienteWhatsapp: com a API configurada envia de verdade; sem ela, só registra (modo simulado).
 *
 * Multi-tenant: as rotas do painel trabalham na clínica da organização. O webhook da Meta não tem
 * organização: acha o agendamento pela mensagem citada ou pelo telefone (em todas as clínicas) e daí
 * em diante usa a clínica do próprio agendamento. O número de WhatsApp é um só para o sistema.
 */
export class WhatsappServico {
  constructor(
    private readonly repos: Repositorios,
    private readonly cliente: ClienteWhatsapp,
    private readonly agenda: AgendaServico,
  ) {}

  status() {
    const { config } = this.cliente;
    return {
      modo: this.cliente.ativo ? 'real' : 'simulado',
      template: config.template || null,
      webhook: Boolean(config.verifyToken && config.appSecret),
    };
  }

  mensagens(ctx: Contexto): Promise<Linha[]> {
    return this.repos.daClinica(ctx.clinicaId).mensagens.recentes(30);
  }

  private async resumido(r: Repositorios, id: string): Promise<AgendamentoResumido> {
    const resumo = await r.agendamentos.buscarResumido(id);
    if (!resumo) throw new NaoEncontradoErro('Agendamento não encontrado.');
    return resumo;
  }

  /**
   * Manda uma mensagem ao cliente e registra no histórico.
   * Fica fora de transação: a chamada à Meta não deve travar o banco.
   */
  private async enviarERegistrar(resumo: AgendamentoResumido, estado: EstadoWhatsapp, conteudo: string, usarTemplate: boolean): Promise<ResultadoEnvio> {
    let entrega: Entrega = 'simulada';
    let wamid: string | null = null;
    let erro: string | undefined;

    if (this.cliente.ativo) {
      try {
        const r = usarTemplate && this.cliente.config.template
          ? await this.cliente.enviarTemplate(resumo.cliente_whatsapp, new MensagemConfirmacao(resumo).parametrosDoTemplate())
          : await this.cliente.enviarTexto(resumo.cliente_whatsapp, conteudo);
        wamid = r.id;
        entrega = 'enviada';
      } catch (e: any) {
        entrega = 'falhou';
        erro = String(e?.message ?? e).slice(0, 500);
        console.warn(`[AgendaFlex] WhatsApp: ${erro}`);
      }
    }

    await this.repos.transacao((r) =>
      r.mensagens.registrar({
        agendamento_id: resumo.agendamento.id, telefone: resumo.cliente_whatsapp, estado, conteudo, direcao: 'enviada', wamid, entrega, erro,
      }),
    );
    return erro ? { entrega, erro } : { entrega };
  }

  /** Pedido de confirmação (ao agendar) ou lembrete (botão do painel). Usa o template aprovado. */
  async enviarPedidoConfirmacao(clinicaId: string, agendamentoId: string, lembrete = false): Promise<ResultadoEnvio> {
    const resumo = await this.resumido(this.repos.daClinica(clinicaId), agendamentoId);
    return this.enviarERegistrar(resumo, 'Aguardando Confirmação', new MensagemConfirmacao(resumo).pedido(lembrete), true);
  }

  /** Reenvia o pedido de confirmação e registra quem pediu. */
  async lembrete(ctx: Contexto, agendamentoId: string) {
    const repos = this.repos.daClinica(ctx.clinicaId);
    const resumo = await this.resumido(repos, agendamentoId);
    const resultado = await this.enviarPedidoConfirmacao(ctx.clinicaId, resumo.agendamento.id, true);
    await repos.transacao((r) =>
      r.auditoria.registrar({
        usuario: ctx.usuario,
        acao: 'WHATSAPP_LEMBRETE',
        entidade: 'agendamentos',
        entidade_id: resumo.agendamento.id,
        detalhes: { cliente: resumo.cliente_nome, entrega: resultado.entrega, erro: resultado.erro },
      }),
    );
    return { ok: resultado.entrega !== 'falhou', ...resultado };
  }

  /** Aplica a resposta do cliente ao agendamento (dentro de uma transação). Devolve o novo status. */
  private async aplicarResposta(r: Repositorios, ag: Agendamento, estado: EstadoWhatsapp): Promise<string> {
    const transicao = ag.responderPeloWhatsapp(estado);
    if (transicao.reativado) {
      await this.agenda.garantirSemChoque(
        r,
        { profissional_id: ag.profissionalId, local_id: ag.localId, inicio: ag.inicio, fim: ag.fim, ignorarId: ag.id },
        'O horário já foi ocupado por outro cliente.',
      );
    }
    await r.agendamentos.salvar(ag);
    return ag.status;
  }

  /**
   * Registra manualmente a resposta do cliente (ex.: ele confirmou por telefone)
   * ou, no modo simulado, faz o papel do cliente.
   */
  async simular(ctx: Contexto, agendamentoId: string, novoEstado: EstadoWhatsapp) {
    const repos = this.repos.daClinica(ctx.clinicaId);
    if (novoEstado === 'Aguardando Confirmação') {
      const resultado = await this.enviarPedidoConfirmacao(ctx.clinicaId, agendamentoId, true);
      const ag = await repos.agendamentos.buscar(agendamentoId);
      return { ok: true, agendamento_id: agendamentoId, whatsapp_status: ag?.whatsappStatus, status: ag?.status, ...resultado };
    }

    return repos.transacao(async (r) => {
      const resumo = await this.resumido(r, agendamentoId);
      const ag = resumo.agendamento;
      const novoStatus = await this.aplicarResposta(r, ag, novoEstado);
      await r.mensagens.registrar({
        agendamento_id: ag.id,
        telefone: resumo.cliente_whatsapp,
        estado: novoEstado,
        conteudo: this.cliente.ativo ? `Registrado pela recepção: ${novoEstado.toLowerCase()}.` : new MensagemConfirmacao(resumo).retorno(novoEstado),
        direcao: 'recebida',
        entrega: this.cliente.ativo ? null : 'simulada',
      });
      await r.auditoria.registrar({
        usuario: `WhatsApp (${ctx.usuario})`,
        acao: `WHATSAPP_${novoEstado.toUpperCase()}`,
        entidade: 'agendamentos',
        entidade_id: ag.id,
        detalhes: { cliente: resumo.cliente_nome, novo_estado: novoEstado },
      });
      return { ok: true, agendamento_id: ag.id, whatsapp_status: novoEstado, status: novoStatus };
    });
  }

  // ------------------------------------------------------------------------------- Webhook da Meta

  /** Trata um POST do webhook: respostas dos clientes e avisos de entrega/leitura. */
  async processarWebhook(corpo: any): Promise<void> {
    if (corpo?.object !== 'whatsapp_business_account') return;
    for (const entrada of corpo.entry ?? []) {
      for (const mudanca of entrada.changes ?? []) {
        if (mudanca.field !== 'messages') continue;
        const valor = mudanca.value ?? {};
        for (const st of valor.statuses ?? []) {
          await this.processarStatus(st).catch((e) => console.error('[AgendaFlex] WhatsApp status:', e));
        }
        for (const msg of valor.messages ?? []) {
          await this.processarMensagem(msg).catch((e) => console.error('[AgendaFlex] WhatsApp mensagem:', e));
        }
      }
    }
  }

  /** Agendamento a que a mensagem se refere: pela mensagem citada ou pelo próximo pendente do telefone. */
  private async localizarAgendamento(telefone: string, citadaId?: string): Promise<AgendamentoResumido | undefined> {
    if (citadaId) {
      const citada = await this.repos.mensagens.porWamid(citadaId);
      if (citada) return this.repos.agendamentos.buscarResumido(citada.agendamento_id);
    }
    const chave = chaveTelefone(telefone);
    const ids = (await this.repos.clientes.todosDoSistema()).filter((c) => chaveTelefone(c.whatsapp) === chave).map((c) => c.id);
    const proximo = await this.repos.agendamentos.proximoPendente(ids, RelogioDaClinica.agora());
    return proximo ? this.repos.agendamentos.buscarResumido(proximo) : undefined;
  }

  private static textoDaMensagem(msg: any): string {
    return String(
      msg?.text?.body ??
        msg?.button?.text ??
        msg?.button?.payload ??
        msg?.interactive?.button_reply?.title ??
        msg?.interactive?.button_reply?.id ??
        '',
    );
  }

  private async processarMensagem(msg: any): Promise<void> {
    const telefone = String(msg?.from ?? '');
    const wamid = String(msg?.id ?? '');
    if (!telefone || !wamid) return;

    // A Meta reenvia o mesmo evento se não receber 200 a tempo: ignora repetidos
    if (await this.repos.mensagens.porWamid(wamid)) return;

    const resumo = await this.localizarAgendamento(telefone, msg?.context?.id);
    if (!resumo) {
      console.info(`[AgendaFlex] WhatsApp: mensagem de ${telefone} sem agendamento pendente; ignorada.`);
      return;
    }
    const ag = resumo.agendamento;
    const texto = WhatsappServico.textoDaMensagem(msg) || `[${msg?.type ?? 'mensagem'}]`;
    const estado = MensagemConfirmacao.interpretarResposta(texto);
    const mensagem = new MensagemConfirmacao(resumo);

    await this.repos.transacao((r) =>
      r.mensagens.registrar({
        agendamento_id: ag.id, telefone: resumo.cliente_whatsapp, estado: estado ?? ag.whatsappStatus,
        conteudo: texto.slice(0, 1000), direcao: 'recebida', wamid,
      }),
    );

    let retorno: { estado: EstadoWhatsapp; texto: string };
    if (!estado) {
      retorno = { estado: ag.whatsappStatus, texto: mensagem.naoEntendi() };
    } else {
      try {
        // Daqui em diante, a clínica do próprio agendamento
        await this.repos.daClinica(resumo.clinica_id).transacao(async (r) => {
          const atual = await r.agendamentos.buscar(ag.id);
          if (!atual) throw new NaoEncontradoErro('Agendamento não encontrado.');
          const novoStatus = await this.aplicarResposta(r, atual, estado);
          await r.auditoria.registrar({
            usuario: 'WhatsApp (cliente)',
            acao: `WHATSAPP_${estado.toUpperCase()}`,
            entidade: 'agendamentos',
            entidade_id: ag.id,
            detalhes: { cliente: resumo.cliente_nome, novo_estado: estado, status: novoStatus },
          });
        });
        retorno = { estado, texto: mensagem.retorno(estado) };
      } catch (e) {
        if (!(e instanceof ErroAplicacao)) throw e;
        retorno = { estado: ag.whatsappStatus, texto: `Não foi possível atualizar seu agendamento: ${e.message} Entre em contato com a clínica.` };
      }
    }

    // Resposta automática: o cliente acabou de escrever, então a janela de 24 h permite texto livre
    await this.enviarERegistrar(resumo, retorno.estado, retorno.texto, false);
  }

  private async processarStatus(st: any): Promise<void> {
    const entrega = STATUS_META[st?.status];
    if (!entrega || !st?.id) return;
    await this.repos.transacao(async (r) => {
      const atual = await r.mensagens.porWamid(st.id);
      if (!atual) return;
      // Os avisos podem chegar fora de ordem: "entregue" depois de "lida" não volta o status
      if (entrega !== 'falhou' && (ORDEM_ENTREGA[atual.entrega ?? ''] ?? 0) >= ORDEM_ENTREGA[entrega]) return;
      const erro = entrega === 'falhou'
        ? String(st?.errors?.[0]?.error_data?.details || st?.errors?.[0]?.message || st?.errors?.[0]?.title || 'Falha na entrega.').slice(0, 500)
        : null;
      await r.mensagens.atualizarEntrega(st.id, entrega, erro);
    });
  }
}
