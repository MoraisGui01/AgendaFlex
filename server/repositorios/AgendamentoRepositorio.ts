import type { Linha } from '../banco/conexao.ts';
import { Agendamento, type DadosAgendamento, type ExtraAtendimento } from '../dominio/Agendamento.ts';
import { FaixaHorario } from '../dominio/Faixa.ts';
import type { LinhaRelatorio } from '../dominio/Relatorio.ts';
import { Repositorio } from './Repositorio.ts';

export interface FiltroAgendamentos {
  data?: string;
  cliente_id?: string;
  profissional_id?: string;
  local_id?: string;
}

/** Período a conferir na agenda de um profissional e/ou local. */
export interface PeriodoNaAgenda {
  profissional_id: string;
  local_id: string;
  inicio: string;
  fim: string;
  ignorarId?: string;
}

const CONSULTA_DETALHADA = `
  SELECT a.*,
         c.nome AS cliente_nome, c.whatsapp AS cliente_whatsapp,
         pr.nome AS profissional_nome, pr.especialidade AS profissional_especialidade,
         l.nome AS local_nome,
         p.nome AS procedimento_nome, p.duracao_min AS procedimento_duracao_min,
         p.valor AS procedimento_valor, p.orientacoes AS procedimento_orientacoes
  FROM agendamentos a
  JOIN clientes c ON c.id = a.cliente_id
  JOIN profissionais pr ON pr.id = a.profissional_id
  JOIN locais l ON l.id = a.local_id
  JOIN procedimentos p ON p.id = a.procedimento_id
  WHERE a.deleted_at IS NULL AND a.clinica_id = ?`;

/** Agendamento com os dados do cliente e do procedimento, para as mensagens do WhatsApp. */
export interface AgendamentoResumido {
  agendamento: Agendamento;
  /** Clínica do agendamento: o webhook descobre a organização por ela */
  clinica_id: string;
  cliente_nome: string;
  cliente_whatsapp: string;
  procedimento_nome: string;
  data_hora_inicio: string;
}

export class AgendamentoRepositorio extends Repositorio {
  private paraEntidade(l: Linha): Agendamento {
    return new Agendamento(l.id, l as DadosAgendamento);
  }

  async buscar(id: string): Promise<Agendamento | undefined> {
    const linha = await this.banco.um(`SELECT * FROM agendamentos WHERE id = ? AND clinica_id = ? AND deleted_at IS NULL`, [
      id,
      this.clinicaId,
    ]);
    return linha ? this.paraEntidade(linha) : undefined;
  }

  /**
   * Agendamento com cliente e procedimento. Com clínica, id de outra organização não é encontrado;
   * sem clínica (webhook da Meta), procura em todas.
   */
  async buscarResumido(id: string): Promise<AgendamentoResumido | undefined> {
    const clinica = this.clinicaOpcional;
    const l = await this.banco.um(
      `SELECT a.*, c.nome AS cliente_nome, c.whatsapp AS cliente_whatsapp, p.nome AS procedimento_nome
       FROM agendamentos a
       JOIN clientes c ON c.id = a.cliente_id
       JOIN procedimentos p ON p.id = a.procedimento_id
       WHERE a.id = ? AND a.deleted_at IS NULL ${clinica ? 'AND a.clinica_id = ?' : ''}`,
      clinica ? [id, clinica] : [id],
    );
    if (!l) return undefined;
    return {
      agendamento: this.paraEntidade(l),
      clinica_id: l.clinica_id,
      cliente_nome: l.cliente_nome,
      cliente_whatsapp: l.cliente_whatsapp,
      procedimento_nome: l.procedimento_nome,
      data_hora_inicio: l.data_hora_inicio,
    };
  }

  /** Lista da agenda já com nomes e procedimentos extras (formato da API). */
  async listarDetalhados(filtro: FiltroAgendamentos): Promise<Linha[]> {
    let sql = CONSULTA_DETALHADA;
    const parametros: unknown[] = [this.clinicaId];
    if (filtro.data) {
      sql += ' AND substr(a.data_hora_inicio, 1, 10) = ?';
      parametros.push(filtro.data);
    }
    if (filtro.cliente_id) {
      sql += ' AND a.cliente_id = ?';
      parametros.push(filtro.cliente_id);
    }
    if (filtro.profissional_id && filtro.profissional_id !== 'todos') {
      sql += ' AND a.profissional_id = ?';
      parametros.push(filtro.profissional_id);
    }
    if (filtro.local_id && filtro.local_id !== 'todos') {
      sql += ' AND a.local_id = ?';
      parametros.push(filtro.local_id);
    }
    sql += ' ORDER BY a.data_hora_inicio';
    return this.comExtras(await this.banco.todos(sql, parametros));
  }

  /** Junta os procedimentos extras de cada agendamento (uma consulta só). */
  private async comExtras(agendamentos: Linha[]): Promise<Linha[]> {
    if (agendamentos.length === 0) return [];
    const ids = agendamentos.map((a) => a.id);
    const extras = await this.banco.todos(
      `SELECT * FROM atendimento_procedimentos_extras WHERE agendamento_id IN (${this.marcadores(ids.length)}) ORDER BY created_at`,
      ids,
    );
    return agendamentos.map((a) => ({
      ...a,
      valor_total: Number(a.valor_total),
      duracao_total_min: Number(a.duracao_total_min),
      procedimento_valor: Number(a.procedimento_valor),
      procedimento_duracao_min: Number(a.procedimento_duracao_min),
      extras: extras
        .filter((e) => e.agendamento_id === a.id)
        .map((e) => ({ ...e, valor: Number(e.valor), duracao_min: Number(e.duracao_min) })),
    }));
  }

  async inserir(ag: Agendamento): Promise<void> {
    const d = ag.paraDados();
    await this.banco.executar(
      `INSERT INTO agendamentos (id, clinica_id, cliente_id, profissional_id, local_id, procedimento_id,
         data_hora_inicio, data_hora_fim, status, whatsapp_status, origem, valor_total, duracao_total_min, observacoes, created_at)
       VALUES (${this.marcadores(15)})`,
      [
        ag.id, this.clinicaId, d.cliente_id, d.profissional_id, d.local_id, d.procedimento_id,
        d.data_hora_inicio, d.data_hora_fim, d.status, d.whatsapp_status, d.origem, d.valor_total, d.duracao_total_min, d.observacoes, d.created_at,
      ],
    );
  }

  /** Grava o estado mutável do agendamento (status, WhatsApp, valor, duração e fim). */
  async salvar(ag: Agendamento): Promise<void> {
    await this.banco.executar(
      `UPDATE agendamentos SET status = ?, whatsapp_status = ?, valor_total = ?, duracao_total_min = ?, data_hora_fim = ?
       WHERE id = ? AND clinica_id = ?`,
      [ag.status, ag.whatsappStatus, ag.valorTotal, ag.duracaoTotalMin, ag.fim, ag.id, this.clinicaId],
    );
  }

  async inserirExtra(extra: ExtraAtendimento): Promise<void> {
    const e = extra.toJSON();
    await this.banco.executar(
      `INSERT INTO atendimento_procedimentos_extras (id, agendamento_id, procedimento_id, nome_procedimento, duracao_min, valor, adicionado_por, created_at)
       VALUES (${this.marcadores(8)})`,
      [e.id, e.agendamento_id, e.procedimento_id, e.nome_procedimento, e.duracao_min, e.valor, e.adicionado_por, e.created_at],
    );
  }

  /** Faixas já ocupadas no dia pelo profissional ou pelo local (cancelados não contam). */
  async faixasOcupadas(data: string, profissionalId: string, localId: string, ignorarId?: string): Promise<FaixaHorario[]> {
    const linhas = await this.banco.todos<{ data_hora_inicio: string; data_hora_fim: string }>(
      `SELECT data_hora_inicio, data_hora_fim FROM agendamentos
       WHERE clinica_id = ? AND deleted_at IS NULL AND status != 'cancelado'
         AND substr(data_hora_inicio, 1, 10) = ?
         AND (profissional_id = ? OR local_id = ?)
         AND id != ?`,
      [this.clinicaId, data, profissionalId, localId, ignorarId ?? ''],
    );
    return linhas.map((l) => FaixaHorario.deHoras(l.data_hora_inicio.slice(11, 16), l.data_hora_fim.slice(11, 16)));
  }

  /** Primeiro atendimento que choca com o período (mesmo profissional ou mesmo local), se houver. */
  primeiroChoque(p: PeriodoNaAgenda): Promise<{ profissional_id: string } | undefined> {
    return this.banco.um<{ profissional_id: string }>(
      `SELECT profissional_id FROM agendamentos
       WHERE clinica_id = ? AND deleted_at IS NULL AND status != 'cancelado'
         AND (profissional_id = ? OR local_id = ?)
         AND data_hora_inicio < ? AND data_hora_fim > ?
         AND id != ?`,
      [this.clinicaId, p.profissional_id, p.local_id, p.fim, p.inicio, p.ignorarId ?? ''],
    );
  }

  /** Agendamentos ativos dentro de um período bloqueado (local nulo = todos os locais). */
  async contarAgendadosNoPeriodo(p: { profissional_id: string; local_id: string | null; inicio: string; fim: string }): Promise<number> {
    // O filtro de local só entra quando há local, para o PostgreSQL não reclamar do tipo do nulo
    const linha = await this.banco.um<{ total: number }>(
      `SELECT CAST(COUNT(*) AS INTEGER) AS total FROM agendamentos
       WHERE clinica_id = ? AND deleted_at IS NULL AND status = 'agendado' AND profissional_id = ?
         ${p.local_id ? 'AND local_id = ?' : ''}
         AND data_hora_inicio < ? AND data_hora_fim > ?`,
      [this.clinicaId, p.profissional_id, ...(p.local_id ? [p.local_id] : []), p.fim, p.inicio],
    );
    return Number(linha?.total ?? 0);
  }

  /** Próximo agendamento futuro, ainda sem confirmação, de algum dos clientes (de qualquer clínica: webhook). */
  async proximoPendente(clienteIds: string[], agora: string): Promise<string | undefined> {
    if (clienteIds.length === 0) return undefined;
    const linha = await this.banco.um<{ id: string }>(
      `SELECT id FROM agendamentos
       WHERE deleted_at IS NULL AND status = 'agendado' AND whatsapp_status = 'Aguardando Confirmação'
         AND data_hora_inicio >= ? AND cliente_id IN (${this.marcadores(clienteIds.length)})
       ORDER BY data_hora_inicio LIMIT 1`,
      [agora, ...clienteIds],
    );
    return linha?.id;
  }

  /** Agendamentos de um período, no formato usado pelo relatório. */
  doPeriodo(de: string, ate: string): Promise<LinhaRelatorio[]> {
    return this.banco.todos<LinhaRelatorio>(
      `SELECT a.status, a.data_hora_inicio, a.duracao_total_min, a.valor_total, p.nome AS procedimento_nome
       FROM agendamentos a
       JOIN procedimentos p ON p.id = a.procedimento_id
       WHERE a.deleted_at IS NULL AND a.clinica_id = ?
         AND substr(a.data_hora_inicio, 1, 10) BETWEEN ? AND ?`,
      [this.clinicaId, de, ate],
    );
  }
}
