import { separarDataHora } from '../horarios.ts';
import type { EstadoWhatsapp } from './Agendamento.ts';

/** Dados de um agendamento necessários para escrever as mensagens ao cliente. */
export interface ResumoAgendamento {
  cliente_nome: string;
  procedimento_nome: string;
  data_hora_inicio: string;
}

/** "2026-11-26" -> "26/11/2026" */
export function dataBr(data: string): string {
  return data.split('-').reverse().join('/');
}

/**
 * Textos da confirmação pelo WhatsApp de um agendamento.
 * Usado pelo envio real (Cloud API), pela simulação do painel e pelas respostas automáticas do webhook.
 */
export class MensagemConfirmacao {
  readonly nome: string;
  readonly procedimento: string;
  readonly data: string;
  readonly hora: string;

  constructor(ag: ResumoAgendamento) {
    const { data, hora } = separarDataHora(ag.data_hora_inicio);
    this.nome = String(ag.cliente_nome).split(' ')[0];
    this.procedimento = String(ag.procedimento_nome);
    this.data = dataBr(data);
    this.hora = hora;
  }

  /** Parâmetros do template, na ordem {{1}} nome, {{2}} procedimento, {{3}} data, {{4}} hora. */
  parametrosDoTemplate(): string[] {
    return [this.nome, this.procedimento, this.data, this.hora];
  }

  pedido(lembrete = false): string {
    if (lembrete) {
      return `🔔 Lembrete: ${this.nome}, confirme seu horário de ${this.procedimento} em ${this.data} às ${this.hora}. Responda 1 para confirmar ou 2 para cancelar.`;
    }
    return `Olá, ${this.nome}! Seu horário de ${this.procedimento} ficou para ${this.data} às ${this.hora}. Responda 1 para confirmar ou 2 para cancelar.`;
  }

  retorno(estado: EstadoWhatsapp): string {
    if (estado === 'Confirmado') return `✅ Presença confirmada para ${this.procedimento} em ${this.data} às ${this.hora}.`;
    if (estado === 'Cancelado') return '❌ Agendamento cancelado. O horário foi liberado na agenda.';
    return this.pedido(true);
  }

  naoEntendi(): string {
    return `Não entendi sua resposta. ${this.pedido().replace(/^Olá, [^!]+! /, '')}`;
  }

  /** Entende a resposta do cliente: "1", "sim", "confirmar"... ou "2", "não", "cancelar"... */
  static interpretarResposta(texto: string): 'Confirmado' | 'Cancelado' | null {
    const t = texto
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9 ]/g, '')
      .trim();
    if (['1', 'sim', 's', 'confirmar', 'confirmo', 'confirmado', 'confirma', 'ok'].includes(t)) return 'Confirmado';
    if (['2', 'nao', 'n', 'cancelar', 'cancelo', 'cancela', 'cancelado', 'desmarcar'].includes(t)) return 'Cancelado';
    return null;
  }
}
