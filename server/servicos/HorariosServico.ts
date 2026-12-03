import type { Linha } from '../banco/conexao.ts';
import { Entidade } from '../dominio/Entidade.ts';
import { Bloqueio, type DadosBloqueio, type DadosDisponibilidade, Disponibilidade } from '../dominio/horarios.ts';
import { RelogioDaClinica } from '../dominio/Relogio.ts';
import type { Repositorios } from '../repositorios/Repositorios.ts';
import type { Contexto } from './Contexto.ts';

/** RF04 — datas do mês em que cada profissional atende em cada local. */
export class DisponibilidadeServico {
  constructor(private readonly repos: Repositorios) {}

  listar(ctx: Contexto, profissionalId?: string): Promise<Linha[]> {
    return this.repos.daClinica(ctx.clinicaId).disponibilidades.listar(profissionalId);
  }

  buscar(ctx: Contexto, id: string): Promise<Disponibilidade> {
    return this.repos.daClinica(ctx.clinicaId).disponibilidades.buscar(id);
  }

  /** Profissional e local precisam ser da organização (id de outra dá 404) e estar ativos. */
  private async conferirCadastros(repos: Repositorios, d: Disponibilidade) {
    const profissional = await repos.profissionais.buscarAtivo(d.profissionalId);
    const local = await repos.locais.buscarAtivo(d.localId);
    return { profissional, local };
  }

  /** Grava a disponibilidade; devolve um aviso se ela sair do expediente do local. */
  async criar(ctx: Contexto, dados: DadosDisponibilidade) {
    const { usuario } = ctx;
    const repos = this.repos.daClinica(ctx.clinicaId);
    const nova = Disponibilidade.nova(dados);
    const { profissional, local } = await this.conferirCadastros(repos, nova);

    await repos.transacao(async (r) => {
      if (nova.ativa) nova.garantirSemConflitoCom(await r.disponibilidades.ativasComLocal(nova.profissionalId));
      await r.disponibilidades.inserir(nova, Entidade.agora());
      await r.auditoria.registrar({
        usuario,
        acao: 'CRIACAO_DISPONIBILIDADE',
        entidade: 'disponibilidades',
        entidade_id: nova.id,
        detalhes: { profissional: profissional.nome, local: local.nome, datas: nova.datas, horario: nova.descricaoHorario },
      });
    });

    return { ...(await repos.disponibilidades.exibir(nova.id)), aviso: local.avisoParaDisponibilidade(nova.datas, nova.faixa) };
  }

  /** Edição completa ou só ativar/inativar (os dados já vêm mesclados com o registro atual). */
  async atualizar(ctx: Contexto, atual: Disponibilidade, dados: DadosDisponibilidade) {
    const { usuario } = ctx;
    const repos = this.repos.daClinica(ctx.clinicaId);
    const alterada = atual.alterar(dados);
    const { local } = await this.conferirCadastros(repos, alterada);

    await repos.transacao(async (r) => {
      if (alterada.ativa) alterada.garantirSemConflitoCom(await r.disponibilidades.ativasComLocal(alterada.profissionalId));
      await r.disponibilidades.salvar(alterada);
      await r.auditoria.registrar({
        usuario,
        acao: alterada.status !== atual.status ? `STATUS_DISPONIBILIDADE_${alterada.status.toUpperCase()}` : 'ATUALIZACAO_DISPONIBILIDADE',
        entidade: 'disponibilidades',
        entidade_id: atual.id,
        detalhes: {
          antes: { datas: atual.datas, horario: atual.descricaoHorario },
          depois: { datas: alterada.datas, horario: alterada.descricaoHorario },
        },
      });
    });

    return { ...(await repos.disponibilidades.exibir(atual.id)), aviso: local.avisoParaDisponibilidade(alterada.datas, alterada.faixa) };
  }

  async arquivar(ctx: Contexto, id: string) {
    const { usuario } = ctx;
    const repos = this.repos.daClinica(ctx.clinicaId);
    const atual = await repos.disponibilidades.buscar(id);
    const agora = Entidade.agora();
    await repos.transacao(async (r) => {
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
  listar(ctx: Contexto, profissionalId: string | undefined, periodo: string | undefined): Promise<Linha[]> {
    return this.repos.daClinica(ctx.clinicaId).bloqueios.listar(profissionalId, periodo === 'todos' ? null : RelogioDaClinica.agora());
  }

  /** Profissional (e local, se houver) da organização e ativos. */
  private async conferirCadastros(repos: Repositorios, b: Bloqueio) {
    const profissional = await repos.profissionais.buscarAtivo(b.profissionalId);
    if (b.localId) await repos.locais.buscarAtivo(b.localId);
    return profissional;
  }

  /** Resposta da API: o bloqueio gravado e quantos agendamentos ele atinge (a recepção precisa remarcá-los). */
  private async resposta(repos: Repositorios, b: Bloqueio) {
    return {
      ...(await repos.bloqueios.exibir(b.id)),
      agendamentos_afetados: await repos.agendamentos.contarAgendadosNoPeriodo(b.paraDados()),
    };
  }

  async criar(ctx: Contexto, dados: DadosBloqueio) {
    const { usuario } = ctx;
    const repos = this.repos.daClinica(ctx.clinicaId);
    const bloqueio = Bloqueio.novo(dados);
    const profissional = await this.conferirCadastros(repos, bloqueio);
    await repos.transacao(async (r) => {
      await r.bloqueios.inserir(bloqueio, Entidade.agora());
      await r.auditoria.registrar({
        usuario,
        acao: 'CRIACAO_BLOQUEIO',
        entidade: 'bloqueios',
        entidade_id: bloqueio.id,
        detalhes: { profissional: profissional.nome, inicio: bloqueio.inicio, fim: bloqueio.fim, motivo: bloqueio.motivo },
      });
    });
    return this.resposta(repos, bloqueio);
  }

  buscar(ctx: Contexto, id: string): Promise<Bloqueio> {
    return this.repos.daClinica(ctx.clinicaId).bloqueios.buscar(id);
  }

  async atualizar(ctx: Contexto, atual: Bloqueio, dados: DadosBloqueio) {
    const { usuario } = ctx;
    const repos = this.repos.daClinica(ctx.clinicaId);
    const alterado = new Bloqueio(atual.id, dados);
    await this.conferirCadastros(repos, alterado);
    await repos.transacao(async (r) => {
      await r.bloqueios.salvar(alterado);
      await r.auditoria.registrar({
        usuario,
        acao: 'ATUALIZACAO_BLOQUEIO',
        entidade: 'bloqueios',
        entidade_id: atual.id,
        detalhes: { antes: { inicio: atual.inicio, fim: atual.fim }, depois: { inicio: alterado.inicio, fim: alterado.fim }, motivo: alterado.motivo },
      });
    });
    return this.resposta(repos, alterado);
  }

  async arquivar(ctx: Contexto, id: string) {
    const { usuario } = ctx;
    const repos = this.repos.daClinica(ctx.clinicaId);
    const atual = await repos.bloqueios.buscar(id);
    const agora = Entidade.agora();
    await repos.transacao(async (r) => {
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
