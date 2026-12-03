import type { Linha } from '../banco/conexao.ts';
import { Agendamento, type Origem, type StatusAgendamento } from '../dominio/Agendamento.ts';
import { NaoEncontradoErro, ProibidoErro, RequisicaoInvalidaErro } from '../dominio/erros.ts';
import type { FiltroAgendamentos } from '../repositorios/AgendamentoRepositorio.ts';
import type { Repositorios } from '../repositorios/Repositorios.ts';
import type { AgendaServico } from './AgendaServico.ts';
import { type Contexto, profissionalDe } from './Contexto.ts';
import type { WhatsappServico } from './WhatsappServico.ts';

export interface NovoAgendamento {
  cliente_id: string;
  profissional_id: string;
  local_id: string;
  procedimento_id: string;
  data_hora_inicio: string;
  origem: Origem;
  observacoes: string;
}

export interface NovoExtra {
  procedimento_id?: string | null;
  nome_procedimento: string;
  duracao_min: number;
  valor: number;
}

/** Casos de uso dos agendamentos: marcar, mudar status e acrescentar procedimentos extras. */
export class AgendamentoServico {
  constructor(
    private readonly repos: Repositorios,
    private readonly agenda: AgendaServico,
    private readonly whatsapp: WhatsappServico,
  ) {}

  /** O papel profissional só enxerga a própria agenda, qualquer que seja o filtro pedido. */
  listar(ctx: Contexto, filtro: FiltroAgendamentos): Promise<Linha[]> {
    const profissional_id = ctx.papel === 'profissional' ? profissionalDe(ctx) : filtro.profissional_id;
    return this.repos.daClinica(ctx.clinicaId).agendamentos.listarDetalhados({ ...filtro, profissional_id });
  }

  private async buscar(r: Repositorios, id: string): Promise<Agendamento> {
    const ag = await r.agendamentos.buscar(id);
    if (!ag) throw new NaoEncontradoErro('Agendamento não encontrado.');
    return ag;
  }

  /**
   * Marca um atendimento. Tudo é conferido dentro da transação (cadastros ativos, expediente,
   * disponibilidade, bloqueios e choque), para dois pedidos simultâneos não ocuparem o mesmo horário.
   * Depois de gravar, pede a confirmação pelo WhatsApp: uma falha no envio não desfaz o agendamento.
   */
  async agendar(ctx: Contexto, dados: NovoAgendamento) {
    const { usuario } = ctx;
    const criado = await this.repos.daClinica(ctx.clinicaId).transacao(async (r) => {
      const recursos = await this.agenda.carregarRecursos(r, dados);
      const ag = Agendamento.agendar({
        cliente: recursos.cliente!,
        profissional: recursos.profissional,
        local: recursos.local,
        procedimento: recursos.procedimento,
        inicio: dados.data_hora_inicio,
        origem: dados.origem,
        observacoes: dados.observacoes,
      });

      const agendaDoDia = await this.agenda.agendaDoProfissional(r, ag.profissionalId, ag.localId, ag.data);
      agendaDoDia.garantirAtende(ag.faixa);
      await this.agenda.garantirSemChoque(r, { profissional_id: ag.profissionalId, local_id: ag.localId, inicio: ag.inicio, fim: ag.fim });

      await r.agendamentos.inserir(ag);
      await r.auditoria.registrar({
        usuario,
        acao: 'CRIACAO_AGENDAMENTO',
        entidade: 'agendamentos',
        entidade_id: ag.id,
        detalhes: { cliente: recursos.cliente!.nome, procedimento: recursos.procedimento.nome, inicio: ag.inicio, fim: ag.fim },
      });
      return { ok: true, id: ag.id, data_hora_inicio: ag.inicio, data_hora_fim: ag.fim };
    });

    const envio = await this.whatsapp.enviarPedidoConfirmacao(ctx.clinicaId, criado.id).catch((erro: any) => ({
      entrega: 'falhou' as const,
      erro: String(erro?.message ?? erro),
    }));
    return { ...criado, whatsapp: envio };
  }

  /**
   * Realizado, falta, cancelado ou de volta a agendado (reativar só se o horário continuar livre).
   * O papel profissional só registra presença (realizado) ou falta, e só nos próprios atendimentos.
   */
  async alterarStatus(ctx: Contexto, id: string, status: StatusAgendamento) {
    const { usuario } = ctx;
    const doProfissional = ctx.papel === 'profissional' ? profissionalDe(ctx) : null;
    if (doProfissional && status !== 'realizado' && status !== 'falta') {
      throw new ProibidoErro('Você só pode registrar presença ou falta.');
    }

    await this.repos.daClinica(ctx.clinicaId).transacao(async (r) => {
      const ag = await this.buscar(r, id);
      if (doProfissional && ag.profissionalId !== doProfissional) throw new NaoEncontradoErro('Agendamento não encontrado.');
      if (doProfissional && ag.status === 'cancelado') {
        throw new RequisicaoInvalidaErro('Agendamento cancelado não recebe presença nem falta.');
      }
      const transicao = ag.alterarStatus(status);
      if (transicao.reativado) {
        await this.agenda.garantirSemChoque(
          r,
          { profissional_id: ag.profissionalId, local_id: ag.localId, inicio: ag.inicio, fim: ag.fim, ignorarId: ag.id },
          'O horário foi ocupado depois do cancelamento.',
        );
      }
      await r.agendamentos.salvar(ag);
      await r.auditoria.registrar({
        usuario,
        acao: `STATUS_AGENDAMENTO_${status.toUpperCase()}`,
        entidade: 'agendamentos',
        entidade_id: ag.id,
        detalhes: { anterior: transicao.anterior, novo: status },
      });
    });
    return { ok: true, status };
  }

  /** Procedimento adicional durante o atendimento: soma valor e estende a duração. */
  async adicionarExtra(ctx: Contexto, id: string, dados: NovoExtra) {
    const { usuario } = ctx;
    return this.repos.daClinica(ctx.clinicaId).transacao(async (r) => {
      const ag = await this.buscar(r, id);
      ag.garantirAceitaExtras();

      if (dados.procedimento_id && !(await r.procedimentos.existe(dados.procedimento_id))) {
        throw new NaoEncontradoErro('Procedimento extra não existe no catálogo.');
      }

      const extra = ag.adicionarExtra({
        procedimentoId: dados.procedimento_id ?? null,
        nome: dados.nome_procedimento,
        duracaoMin: dados.duracao_min,
        valor: dados.valor,
        adicionadoPor: usuario,
      });
      await this.agenda.garantirSemChoque(
        r,
        { profissional_id: ag.profissionalId, local_id: ag.localId, inicio: ag.inicio, fim: ag.fim, ignorarId: ag.id },
        'O tempo extra invade o próximo horário reservado.',
      );

      await r.agendamentos.inserirExtra(extra);
      await r.agendamentos.salvar(ag);
      await r.auditoria.registrar({
        usuario,
        acao: 'PROCEDIMENTO_EXTRA_ADICIONADO',
        entidade: 'agendamentos',
        entidade_id: ag.id,
        detalhes: { procedimento: dados.nome_procedimento, valor: dados.valor, novo_valor_total: ag.valorTotal },
      });

      return { ok: true, extra: extra.toJSON(), valor_total: ag.valorTotal, duracao_total_min: ag.duracaoTotalMin, data_hora_fim: ag.fim };
    });
  }
}
