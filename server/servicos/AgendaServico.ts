import type { Cliente, Local, Procedimento, Profissional } from '../dominio/cadastros.ts';
import { ErroAplicacao, HorarioIndisponivelErro, RequisicaoInvalidaErro } from '../dominio/erros.ts';
import { AgendaDoProfissional } from '../dominio/horarios.ts';
import type { PeriodoNaAgenda } from '../repositorios/AgendamentoRepositorio.ts';
import type { Repositorios } from '../repositorios/Repositorios.ts';

export interface IdsRecursos {
  cliente_id?: string;
  profissional_id: string;
  local_id: string;
  procedimento_id: string;
}

export interface Recursos {
  cliente?: Cliente;
  profissional: Profissional;
  local: Local;
  procedimento: Procedimento;
}

/**
 * Serviço de domínio da agenda: regras que dependem de vários cadastros e do banco ao mesmo tempo
 * (cadastros ativos, disponibilidade, bloqueios e choque de horários).
 * Os métodos recebem os repositórios (já presos à clínica) para funcionar dentro ou fora de uma transação.
 */
export class AgendaServico {
  constructor(private readonly repos: Repositorios) {}

  /** Carrega os cadastros ativos de um atendimento e confere se o profissional faz o procedimento. */
  async carregarRecursos(r: Repositorios, ids: IdsRecursos): Promise<Recursos> {
    const cliente = ids.cliente_id ? await r.clientes.buscarAtivo(ids.cliente_id) : undefined;
    const profissional = await r.profissionais.buscarAtivo(ids.profissional_id);
    const procedimento = await r.procedimentos.buscarAtivo(ids.procedimento_id);
    const local = await r.locais.buscarAtivo(ids.local_id);

    if (!profissional.atende(procedimento)) {
      throw new RequisicaoInvalidaErro('Este procedimento não está vinculado ao profissional selecionado.');
    }
    return { cliente, profissional, procedimento, local };
  }

  /** Disponibilidade e bloqueios do profissional naquele local e data (RF04). */
  async agendaDoProfissional(r: Repositorios, profissionalId: string, localId: string, data: string): Promise<AgendaDoProfissional> {
    const disponibilidades = await r.disponibilidades.ativasDoProfissional(profissionalId);
    const bloqueios = await r.bloqueios.doDia(profissionalId, localId, data);
    return new AgendaDoProfissional(data, localId, disponibilidades, bloqueios);
  }

  /** Lança 409 se o período chocar com outro atendimento do profissional ou do local. */
  async garantirSemChoque(r: Repositorios, periodo: PeriodoNaAgenda, mensagem = ''): Promise<void> {
    const choque = await r.agendamentos.primeiroChoque(periodo);
    if (!choque) return;
    throw new HorarioIndisponivelErro(
      mensagem ||
        (choque.profissional_id === periodo.profissional_id
          ? 'O profissional já tem atendimento neste horário.'
          : 'O local já está reservado neste horário.'),
    );
  }

  /** Horários livres de um profissional + local + procedimento numa data. */
  async horariosLivres(clinicaId: string, consulta: Required<Omit<IdsRecursos, 'cliente_id'>> & { data: string }) {
    const repos = this.repos.daClinica(clinicaId);
    let recursos: Recursos;
    try {
      recursos = await this.carregarRecursos(repos, consulta);
    } catch (erro) {
      // Cadastro inativo ou sem vínculo: a tela mostra o motivo em vez de um erro
      if (erro instanceof ErroAplicacao) return { slots: [], motivo: erro.message };
      throw erro;
    }

    const { data, profissional_id, local_id } = consulta;
    const duracao = recursos.procedimento.duracaoMin;
    const ocupadas = await repos.agendamentos.faixasOcupadas(data, profissional_id, local_id);
    const agenda = await this.agendaDoProfissional(repos, profissional_id, local_id, data);
    const livres = recursos.local.horario.horariosLivres(data, duracao, [...ocupadas, ...agenda.bloqueios], agenda.janelas);

    return {
      duracao_min: duracao,
      motivo: livres.length === 0 ? agenda.motivoSemHorarios() : undefined,
      slots: livres.map((f) => ({
        hora_inicio: f.horaInicio(),
        hora_fim: f.horaFim(),
        data_hora_inicio: f.inicioIso(data),
        data_hora_fim: f.fimIso(data),
      })),
    };
  }
}
