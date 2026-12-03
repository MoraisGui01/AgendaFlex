import type { Linha } from '../banco/conexao.ts';
import type { EstadoWhatsapp } from '../dominio/Agendamento.ts';
import { Entidade } from '../dominio/Entidade.ts';
import { NaoEncontradoErro } from '../dominio/erros.ts';
import { type DadosPedidoEspera, PedidoEspera, type StatusEspera } from '../dominio/PedidoEspera.ts';
import { Repositorio } from './Repositorio.ts';

export class ListaEsperaRepositorio extends Repositorio {
  /** Pedidos com os nomes de cliente, profissional, procedimento e local. */
  listar(): Promise<Linha[]> {
    return this.banco.todos(
      `SELECT le.*,
              c.nome AS cliente_nome, c.whatsapp AS cliente_whatsapp,
              pr.nome AS profissional_nome, p.nome AS procedimento_nome, l.nome AS local_nome
       FROM lista_espera le
       JOIN clientes c ON c.id = le.cliente_id
       JOIN profissionais pr ON pr.id = le.profissional_id
       JOIN procedimentos p ON p.id = le.procedimento_id
       JOIN locais l ON l.id = le.local_id
       WHERE le.clinica_id = ?
       ORDER BY le.data_desejada, le.created_at`,
      [this.clinicaId],
    );
  }

  async buscar(id: string): Promise<PedidoEspera> {
    const l = await this.banco.um(`SELECT * FROM lista_espera WHERE id = ? AND clinica_id = ?`, [id, this.clinicaId]);
    if (!l) throw new NaoEncontradoErro('Pedido da lista de espera não encontrado.');
    return new PedidoEspera(l.id, l as DadosPedidoEspera, l.status as StatusEspera, l.created_at);
  }

  async inserir(p: PedidoEspera): Promise<void> {
    const d = p.dados;
    await this.banco.executar(
      `INSERT INTO lista_espera (id, clinica_id, cliente_id, profissional_id, procedimento_id, local_id, data_desejada, observacoes, status, created_at)
       VALUES (${this.marcadores(10)})`,
      [p.id, this.clinicaId, d.cliente_id, d.profissional_id, d.procedimento_id, d.local_id, d.data_desejada, d.observacoes, p.status, p.createdAt],
    );
  }

  async salvarStatus(p: PedidoEspera): Promise<void> {
    await this.banco.executar(`UPDATE lista_espera SET status = ? WHERE id = ? AND clinica_id = ?`, [p.status, p.id, this.clinicaId]);
  }
}

export type Entrega = 'simulada' | 'enviada' | 'entregue' | 'lida' | 'falhou';

export interface NovaMensagem {
  agendamento_id: string;
  telefone: string;
  estado: EstadoWhatsapp;
  conteudo: string;
  direcao: 'enviada' | 'recebida';
  wamid?: string | null;
  entrega?: Entrega | null;
  erro?: string | null;
}

/** Histórico das mensagens de WhatsApp (enviadas e recebidas). */
export class MensagemWhatsappRepositorio extends Repositorio {
  async registrar(m: NovaMensagem): Promise<void> {
    await this.banco.executar(
      `INSERT INTO whatsapp_mensagens (id, agendamento_id, telefone, estado, conteudo, direcao, wamid, entrega, erro, created_at)
       VALUES (${this.marcadores(10)})`,
      [
        Entidade.novoId(), m.agendamento_id, m.telefone, m.estado, m.conteudo, m.direcao,
        m.wamid ?? null, m.entrega ?? null, m.erro ?? null, Entidade.agora(),
      ],
    );
  }

  /** Últimas mensagens da clínica (a tabela não tem clínica: vem do agendamento). */
  recentes(limite = 30): Promise<Linha[]> {
    return this.banco.todos(
      `SELECT wm.*, c.nome AS cliente_nome
       FROM whatsapp_mensagens wm
       JOIN agendamentos a ON a.id = wm.agendamento_id
       JOIN clientes c ON c.id = a.cliente_id
       WHERE a.clinica_id = ?
       ORDER BY wm.created_at DESC
       LIMIT ?`,
      [this.clinicaId, limite],
    );
  }

  /** Busca global pelo id da Meta: usada só pelo webhook, que não tem organização. */
  porWamid(wamid: string): Promise<{ agendamento_id: string; entrega: Entrega | null } | undefined> {
    return this.banco.um(`SELECT agendamento_id, entrega FROM whatsapp_mensagens WHERE wamid = ?`, [wamid]);
  }

  async atualizarEntrega(wamid: string, entrega: Entrega, erro: string | null): Promise<void> {
    await this.banco.executar(`UPDATE whatsapp_mensagens SET entrega = ?, erro = ? WHERE wamid = ?`, [entrega, erro, wamid]);
  }
}

export interface RegistroAuditoria {
  usuario: string;
  acao: string;
  entidade: string;
  entidade_id: string;
  detalhes?: Record<string, unknown>;
}

/** Log de auditoria: quem fez o quê e quando (rastreabilidade exigida pela LGPD). */
export class AuditoriaRepositorio extends Repositorio {
  async registrar(r: RegistroAuditoria): Promise<void> {
    await this.banco.executar(
      `INSERT INTO logs_auditoria (id, clinica_id, usuario, acao, entidade, entidade_id, detalhes, created_at)
       VALUES (${this.marcadores(8)})`,
      [
        Entidade.novoId(), this.clinicaId, r.usuario || 'Sistema', r.acao, r.entidade, r.entidade_id,
        JSON.stringify(r.detalhes ?? {}), Entidade.agora(),
      ],
    );
  }

  recentes(limite: number): Promise<Linha[]> {
    return this.banco.todos(`SELECT * FROM logs_auditoria WHERE clinica_id = ? ORDER BY created_at DESC LIMIT ?`, [this.clinicaId, limite]);
  }
}
