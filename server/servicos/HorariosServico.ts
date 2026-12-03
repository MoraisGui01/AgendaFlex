import type { Linha } from '../banco/conexao.ts';
import { Entidade } from '../dominio/Entidade.ts';
import { Bloqueio, type DadosBloqueio, type DadosDisponibilidade, Disponibilidade } from '../dominio/horarios.ts';
import { RelogioDaClinica } from '../dominio/Relogio.ts';
import type { Repositorios } from '../repositorios/Repositorios.ts';

/** RF04 — disponibilidade semanal de cada profissional por local. */
export class DisponibilidadeServico {
  constructor(private readonly repos: Repositorios) {}

  listar(profissionalId?: string): Promise<Linha[]> {
    return this.repos.disponibilidades.listar(profissionalId);
  }

  buscar(id: string): Promise<Disponibilidade> {
    return this.repos.disponibilidades.buscar(id);
  }

  private async conferirCadastros(d: Disponibilidade) {
    const profissional = await this.repos.profissionais.buscarAtivo(d.profissionalId);
    const local = await this.repos.locais.buscarAtivo(d.localId);
    return { profissional, local };
  }

  /** Grava a disponibilidade; devolve um aviso se ela sair do expediente do local. */
  async criar(dados: DadosDisponibilidade, usuario: string) {
    const nova = Disponibilidade.nova(dados);
    const { profissional, local } = await this.conferirCadastros(nova);

    await this.repos.transacao(async (r) => {
      if (nova.ativa) nova.garantirSemConflitoCom(await r.disponibilidades.ativasComLocal(nova.profissionalId));
      await r.disponibilidades.inserir(nova, Entidade.agora());
      await r.auditoria.registrar({
        usuario,
        acao: 'CRIACAO_DISPONIBILIDADE',
        entidade: 'disponibilidades',
        entidade_id: nova.id,
        detalhes: { profissional: profissional.nome, local: local.nome, dias: dados.dias, horario: nova.descricaoHorario },
      });
    });

    return { ...(await this.repos.disponibilidades.exibir(nova.id)), aviso: local.avisoParaDisponibilidade(nova.dias, nova.faixa) };
  }

  /** Edição completa ou só ativar/inativar (os dados já vêm mesclados com o registro atual). */
  async atualizar(atual: Disponibilidade, dados: DadosDisponibilidade, usuario: string) {
    const alterada = atual.alterar(dados);
    const { local } = await this.conferirCadastros(alterada);

    await this.repos.transacao(async (r) => {
      if (alterada.ativa) alterada.garantirSemConflitoCom(await r.disponibilidades.ativasComLocal(alterada.profissionalId));
      await r.disponibilidades.salvar(alterada);
      await r.auditoria.registrar({
        usuario,
        acao: alterada.status !== atual.status ? `STATUS_DISPONIBILIDADE_${alterada.status.toUpperCase()}` : 'ATUALIZACAO_DISPONIBILIDADE',
        entidade: 'disponibilidades',
        entidade_id: atual.id,
        detalhes: {
          antes: { dias: atual.dias, horario: atual.descricaoHorario },
          depois: { dias: alterada.dias, horario: alterada.descricaoHorario },
        },
      });
    });

    return { ...(await this.repos.disponibilidades.exibir(atual.id)), aviso: local.avisoParaDisponibilidade(alterada.dias, alterada.faixa) };
  }

  async arquivar(id: string, usuario: string) {
    const atual = await this.repos.disponibilidades.buscar(id);
    const agora = Entidade.agora();
    await this.repos.transacao(async (r) => {
      await r.disponibilidades.arquivar(atual.id, agora);
      await r.auditoria.registrar({ usuario, acao: 'SOFT_DELETE_DISPONIBILIDADE', entidade: 'disponibilidades', entidade_id: atual.id, detalhes: { deleted_at: agora } });
    });
    return { ok: true, deleted_at: agora };
  }
}

/** RF04 — bloqueios de período (férias, congressos, folgas). */
export class BloqueioServico {
  constructor(private readonly repos: Repositorios) {}

  /** Por padrão só os bloqueios que ainda não terminaram; periodo "todos" mostra também os passados. */
  listar(profissionalId: string | undefined, periodo: string | undefined): Promise<Linha[]> {
    return this.repos.bloqueios.listar(profissionalId, periodo === 'todos' ? null : RelogioDaClinica.agora());
  }

  private async conferirCadastros(b: Bloqueio) {
    const profissional = await this.repos.profissionais.buscarAtivo(b.profissionalId);
    if (b.localId) await this.repos.locais.buscarAtivo(b.localId);
    return profissional;
  }

  /** Resposta da API: o bloqueio gravado e quantos agendamentos ele atinge (a recepção precisa remarcá-los). */
  private async resposta(b: Bloqueio) {
    return {
      ...(await this.repos.bloqueios.exibir(b.id)),
      agendamentos_afetados: await this.repos.agendamentos.contarAgendadosNoPeriodo(b.paraDados()),
    };
  }

  async criar(dados: DadosBloqueio, usuario: string) {
    const bloqueio = Bloqueio.novo(dados);
    const profissional = await this.conferirCadastros(bloqueio);
    await this.repos.transacao(async (r) => {
      await r.bloqueios.inserir(bloqueio, Entidade.agora());
      await r.auditoria.registrar({
        usuario,
        acao: 'CRIACAO_BLOQUEIO',
        entidade: 'bloqueios',
        entidade_id: bloqueio.id,
        detalhes: { profissional: profissional.nome, inicio: bloqueio.inicio, fim: bloqueio.fim, motivo: bloqueio.motivo },
      });
    });
    return this.resposta(bloqueio);
  }

  buscar(id: string): Promise<Bloqueio> {
    return this.repos.bloqueios.buscar(id);
  }

  async atualizar(atual: Bloqueio, dados: DadosBloqueio, usuario: string) {
    const alterado = new Bloqueio(atual.id, dados);
    await this.conferirCadastros(alterado);
    await this.repos.transacao(async (r) => {
      await r.bloqueios.salvar(alterado);
      await r.auditoria.registrar({
        usuario,
        acao: 'ATUALIZACAO_BLOQUEIO',
        entidade: 'bloqueios',
        entidade_id: atual.id,
        detalhes: { antes: { inicio: atual.inicio, fim: atual.fim }, depois: { inicio: alterado.inicio, fim: alterado.fim }, motivo: alterado.motivo },
      });
    });
    return this.resposta(alterado);
  }

  async arquivar(id: string, usuario: string) {
    const atual = await this.repos.bloqueios.buscar(id);
    const agora = Entidade.agora();
    await this.repos.transacao(async (r) => {
      await r.bloqueios.arquivar(atual.id, agora);
      await r.auditoria.registrar({
        usuario,
        acao: 'SOFT_DELETE_BLOQUEIO',
        entidade: 'bloqueios',
        entidade_id: atual.id,
        detalhes: { inicio: atual.inicio, fim: atual.fim, deleted_at: agora },
      });
    });
    return { ok: true, deleted_at: agora };
  }
}
