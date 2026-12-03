import { separarDataHora } from '../horarios.ts';
import type { Cliente, Local, Procedimento, Profissional } from './cadastros.ts';
import { Entidade } from './Entidade.ts';
import { RequisicaoInvalidaErro } from './erros.ts';
import { FaixaHorario } from './Faixa.ts';

export type StatusAgendamento = 'agendado' | 'realizado' | 'falta' | 'cancelado';
export type EstadoWhatsapp = 'Aguardando Confirmação' | 'Confirmado' | 'Cancelado';
export type Origem = 'recepcao' | 'whatsapp' | 'portal' | 'lista_espera';

export interface DadosAgendamento {
  cliente_id: string;
  profissional_id: string;
  local_id: string;
  procedimento_id: string;
  data_hora_inicio: string;
  data_hora_fim: string;
  status: StatusAgendamento;
  whatsapp_status: EstadoWhatsapp;
  origem: Origem;
  valor_total: number;
  duracao_total_min: number;
  observacoes: string;
  created_at: string;
}

/** Procedimento adicional feito durante o atendimento. */
export class ExtraAtendimento extends Entidade {
  constructor(
    id: string,
    public readonly agendamentoId: string,
    public readonly procedimentoId: string | null,
    public readonly nomeProcedimento: string,
    public readonly duracaoMin: number,
    public readonly valor: number,
    public readonly adicionadoPor: string,
    public readonly createdAt: string,
  ) {
    super(id);
  }

  /** Formato devolvido pela API. */
  toJSON() {
    return {
      id: this.id,
      agendamento_id: this.agendamentoId,
      procedimento_id: this.procedimentoId,
      nome_procedimento: this.nomeProcedimento,
      duracao_min: this.duracaoMin,
      valor: this.valor,
      adicionado_por: this.adicionadoPor,
      created_at: this.createdAt,
    };
  }
}

/** Resultado de uma mudança de status: diz ao serviço se precisa conferir se o horário ainda está livre. */
export interface Transicao {
  anterior: StatusAgendamento;
  novo: StatusAgendamento;
  reativado: boolean;
}

/**
 * Agendamento: o centro do domínio.
 * O estado (status, situação no WhatsApp, valor, duração e fim) só muda pelos métodos da classe,
 * que aplicam as regras do ciclo de vida:
 *
 *   agendado ──► realizado | falta | cancelado
 *   cancelado ──► agendado (reativação, se o horário continuar livre)
 */
export class Agendamento extends Entidade {
  readonly clienteId: string;
  readonly profissionalId: string;
  readonly localId: string;
  readonly procedimentoId: string;
  readonly inicio: string;
  readonly origem: Origem;
  readonly observacoes: string;
  readonly createdAt: string;
  private _fim: string;
  private _status: StatusAgendamento;
  private _whatsappStatus: EstadoWhatsapp;
  private _valorTotal: number;
  private _duracaoTotalMin: number;

  constructor(id: string, dados: DadosAgendamento) {
    super(id);
    this.clienteId = dados.cliente_id;
    this.profissionalId = dados.profissional_id;
    this.localId = dados.local_id;
    this.procedimentoId = dados.procedimento_id;
    this.inicio = dados.data_hora_inicio;
    this._fim = dados.data_hora_fim;
    this._status = dados.status;
    this._whatsappStatus = dados.whatsapp_status;
    this.origem = dados.origem;
    this._valorTotal = Number(dados.valor_total);
    this._duracaoTotalMin = Number(dados.duracao_total_min);
    this.observacoes = dados.observacoes ?? '';
    this.createdAt = dados.created_at;
  }

  /**
   * Fábrica: cria um agendamento novo a partir dos cadastros já carregados.
   * Calcula o fim pela duração do procedimento e confere o expediente do local.
   */
  static agendar(p: {
    cliente: Cliente;
    profissional: Profissional;
    local: Local;
    procedimento: Procedimento;
    inicio: string;
    origem: Origem;
    observacoes: string;
  }): Agendamento {
    const inicioIso = p.inicio.length === 16 ? `${p.inicio}:00` : p.inicio;
    const { data, hora } = separarDataHora(inicioIso);
    const faixa = FaixaHorario.aPartirDe(hora, p.procedimento.duracaoMin);
    p.local.garantirExpediente(data, faixa);

    return new Agendamento(Entidade.novoId(), {
      cliente_id: p.cliente.id,
      profissional_id: p.profissional.id,
      local_id: p.local.id,
      procedimento_id: p.procedimento.id,
      data_hora_inicio: inicioIso,
      data_hora_fim: faixa.fimIso(data),
      status: 'agendado',
      whatsapp_status: 'Aguardando Confirmação',
      origem: p.origem,
      valor_total: p.procedimento.valor,
      duracao_total_min: p.procedimento.duracaoMin,
      observacoes: p.observacoes,
      created_at: Entidade.agora(),
    });
  }

  get fim(): string {
    return this._fim;
  }
  get status(): StatusAgendamento {
    return this._status;
  }
  get whatsappStatus(): EstadoWhatsapp {
    return this._whatsappStatus;
  }
  get valorTotal(): number {
    return this._valorTotal;
  }
  get duracaoTotalMin(): number {
    return this._duracaoTotalMin;
  }
  get data(): string {
    return this.inicio.slice(0, 10);
  }
  get faixa(): FaixaHorario {
    return FaixaHorario.aPartirDe(separarDataHora(this.inicio).hora, this._duracaoTotalMin);
  }
  get cancelado(): boolean {
    return this._status === 'cancelado';
  }
  get encerrado(): boolean {
    return this._status === 'realizado' || this._status === 'falta';
  }

  /** Muda o status. Reativar um cancelado exige que o serviço confira o horário (reativado = true). */
  alterarStatus(novo: StatusAgendamento): Transicao {
    const anterior = this._status;
    this._status = novo;
    return { anterior, novo, reativado: anterior === 'cancelado' && novo !== 'cancelado' };
  }

  /**
   * Resposta do cliente pelo WhatsApp: cancelar libera o horário;
   * responder de novo num cancelado tenta reativá-lo.
   */
  responderPeloWhatsapp(estado: EstadoWhatsapp): Transicao {
    if (this.encerrado) throw new RequisicaoInvalidaErro('Este atendimento já foi encerrado.');
    const anterior = this._status;
    if (estado === 'Cancelado') this._status = 'cancelado';
    else if (anterior === 'cancelado') this._status = 'agendado';
    this._whatsappStatus = estado;
    return { anterior, novo: this._status, reativado: anterior === 'cancelado' && this._status === 'agendado' };
  }

  /** Procedimento adicional: soma o valor e estende a duração (e o fim) do atendimento. */
  garantirAceitaExtras(): void {
    if (this.cancelado) throw new RequisicaoInvalidaErro('Não é possível adicionar extras a um agendamento cancelado.');
  }

  adicionarExtra(p: { procedimentoId: string | null; nome: string; duracaoMin: number; valor: number; adicionadoPor: string }): ExtraAtendimento {
    this.garantirAceitaExtras();

    const novaDuracao = this._duracaoTotalMin + p.duracaoMin;
    const faixa = FaixaHorario.aPartirDe(separarDataHora(this.inicio).hora, novaDuracao);
    if (faixa.ultrapassaODia) throw new RequisicaoInvalidaErro('A duração estendida ultrapassa o fim do dia.');

    this._duracaoTotalMin = novaDuracao;
    this._valorTotal += p.valor;
    this._fim = faixa.fimIso(this.data);

    return new ExtraAtendimento(
      Entidade.novoId(), this.id, p.procedimentoId, p.nome, p.duracaoMin, p.valor, p.adicionadoPor, Entidade.agora(),
    );
  }

  paraDados(): DadosAgendamento {
    return {
      cliente_id: this.clienteId,
      profissional_id: this.profissionalId,
      local_id: this.localId,
      procedimento_id: this.procedimentoId,
      data_hora_inicio: this.inicio,
      data_hora_fim: this._fim,
      status: this._status,
      whatsapp_status: this._whatsappStatus,
      origem: this.origem,
      valor_total: this._valorTotal,
      duracao_total_min: this._duracaoTotalMin,
      observacoes: this.observacoes,
      created_at: this.createdAt,
    };
  }
}
