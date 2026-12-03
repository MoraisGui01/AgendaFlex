/** Agendamento resumido, como chega do banco para o relatório. */
export interface LinhaRelatorio {
  status: string;
  data_hora_inicio: string;
  duracao_total_min: number | string;
  valor_total: number | string;
  procedimento_nome: string;
}

/**
 * Indicadores de um período: totais por status, ocupação diária, procedimentos mais feitos
 * e receita realizada. Só faz contas (não acessa o banco), por isso é fácil de testar.
 */
export class RelatorioDeOcupacao {
  /** Capacidade considerada por local ativo em um dia: 8 horas de atendimento. */
  static readonly MINUTOS_UTEIS_POR_LOCAL = 8 * 60;

  static readonly CORES_STATUS: Record<string, { nome: string; cor: string }> = {
    realizado: { nome: 'Realizados', cor: '#16A34A' },
    falta: { nome: 'Faltas', cor: '#DC2626' },
    cancelado: { nome: 'Cancelados', cor: '#94A3B8' },
    agendado: { nome: 'Agendados', cor: '#2563EB' },
  };

  private readonly validos: LinhaRelatorio[];
  private readonly capacidadeDia: number;

  constructor(
    private readonly agendamentos: LinhaRelatorio[],
    locaisAtivos: number,
  ) {
    this.validos = agendamentos.filter((a) => a.status !== 'cancelado');
    this.capacidadeDia = Math.max(1, locaisAtivos) * RelatorioDeOcupacao.MINUTOS_UTEIS_POR_LOCAL;
  }

  private contar(status: string): number {
    return this.agendamentos.filter((a) => a.status === status).length;
  }

  /** Ocupação por dia: minutos agendados / capacidade. */
  ocupacaoDiaria() {
    const porDia = new Map<string, { atendimentos: number; minutos: number }>();
    for (const a of this.validos) {
      const dia = String(a.data_hora_inicio).slice(0, 10);
      const atual = porDia.get(dia) ?? { atendimentos: 0, minutos: 0 };
      atual.atendimentos += 1;
      atual.minutos += Number(a.duracao_total_min || 0);
      porDia.set(dia, atual);
    }
    return [...porDia.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([data, info]) => ({
        data,
        label: `${data.slice(8, 10)}/${data.slice(5, 7)}`,
        ocupacao_pct: Math.min(100, Math.round((info.minutos / this.capacidadeDia) * 100)),
        atendimentos: info.atendimentos,
      }));
  }

  /** Procedimentos mais procurados (exceto cancelados). */
  procedimentosMaisRealizados() {
    const porProcedimento = new Map<string, { quantidade: number; receita: number }>();
    for (const a of this.validos) {
      const atual = porProcedimento.get(a.procedimento_nome) ?? { quantidade: 0, receita: 0 };
      atual.quantidade += 1;
      atual.receita += Number(a.valor_total || 0);
      porProcedimento.set(a.procedimento_nome, atual);
    }
    return [...porProcedimento.entries()]
      .map(([nome, info]) => ({ nome, ...info }))
      .sort((a, b) => b.quantidade - a.quantidade)
      .slice(0, 6);
  }

  toJSON() {
    const ocupacao = this.ocupacaoDiaria();
    return {
      resumo: {
        total_agendamentos: this.agendamentos.length,
        realizados: this.contar('realizado'),
        faltas: this.contar('falta'),
        cancelados: this.contar('cancelado'),
        agendados: this.contar('agendado'),
        taxa_ocupacao_pct: ocupacao.length ? Math.round(ocupacao.reduce((soma, d) => soma + d.ocupacao_pct, 0) / ocupacao.length) : 0,
        receita_realizada: this.agendamentos
          .filter((a) => a.status === 'realizado')
          .reduce((soma, a) => soma + Number(a.valor_total || 0), 0),
      },
      ocupacao_diaria: ocupacao,
      procedimentos_mais_realizados: this.procedimentosMaisRealizados(),
      faltas_vs_realizados: Object.entries(RelatorioDeOcupacao.CORES_STATUS)
        .map(([status, { nome, cor }]) => ({ name: nome, value: this.contar(status), color: cor }))
        .filter((fatia) => fatia.value > 0),
    };
  }
}
