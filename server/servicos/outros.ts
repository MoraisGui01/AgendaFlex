import type { Linha } from '../banco/conexao.ts';
import { NaoEncontradoErro } from '../dominio/erros.ts';
import { type DadosPedidoEspera, PedidoEspera, type StatusEspera } from '../dominio/PedidoEspera.ts';
import { RelatorioDeOcupacao } from '../dominio/Relatorio.ts';
import type { Repositorios } from '../repositorios/Repositorios.ts';

/** Lista de espera: pedidos de encaixe quando a agenda está cheia. */
export class ListaEsperaServico {
  constructor(private readonly repos: Repositorios) {}

  async listar(status: string): Promise<Linha[]> {
    const linhas = await this.repos.listaEspera.listar();
    return status === 'todos' ? linhas : linhas.filter((l) => l.status === status);
  }

  /** Verifica e grava na mesma transação: um cadastro arquivado no meio do caminho não entra na lista. */
  async inscrever(dados: DadosPedidoEspera, usuario: string) {
    const pedido = PedidoEspera.inscrever(dados);
    await this.repos.transacao(async (r) => {
      const verificacoes: Array<[{ existe(id: string): Promise<boolean> }, string, string]> = [
        [r.clientes, dados.cliente_id, 'Cliente'],
        [r.profissionais, dados.profissional_id, 'Profissional'],
        [r.procedimentos, dados.procedimento_id, 'Procedimento'],
        [r.locais, dados.local_id, 'Local'],
      ];
      for (const [repositorio, id, nome] of verificacoes) {
        if (!(await repositorio.existe(id))) throw new NaoEncontradoErro(`${nome} não encontrado.`);
      }
      await r.listaEspera.inserir(pedido);
      await r.auditoria.registrar({
        usuario,
        acao: 'INSCRICAO_LISTA_ESPERA',
        entidade: 'lista_espera',
        entidade_id: pedido.id,
        detalhes: { cliente_id: dados.cliente_id, data_desejada: dados.data_desejada },
      });
    });
    return pedido.toJSON();
  }

  /** Marca o pedido como atendido (encaixado na agenda) ou cancelado. */
  async alterarStatus(id: string, status: StatusEspera, usuario: string) {
    await this.repos.transacao(async (r) => {
      const pedido = await r.listaEspera.buscar(id);
      const { anterior } = pedido.alterarStatus(status);
      await r.listaEspera.salvarStatus(pedido);
      await r.auditoria.registrar({
        usuario,
        acao: `LISTA_ESPERA_${status.toUpperCase()}`,
        entidade: 'lista_espera',
        entidade_id: pedido.id,
        detalhes: { anterior, novo: status },
      });
    });
    return { ok: true, status };
  }
}

/** Relatórios gerenciais e consulta ao log de auditoria. */
export class RelatorioServico {
  constructor(private readonly repos: Repositorios) {}

  async gerar(de: string, ate: string): Promise<RelatorioDeOcupacao> {
    const agendamentos = await this.repos.agendamentos.doPeriodo(de, ate);
    return new RelatorioDeOcupacao(agendamentos, await this.repos.locais.contarAtivos());
  }

  logsDeAuditoria(limitePedido: unknown): Promise<Linha[]> {
    const pedido = Math.trunc(Number(limitePedido ?? 50));
    const limite = Number.isFinite(pedido) ? Math.min(200, Math.max(1, pedido)) : 50;
    return this.repos.auditoria.recentes(limite);
  }
}

/** Registro de entrada e saída dos usuários no log de auditoria. */
export class SessaoServico {
  constructor(private readonly repos: Repositorios) {}

  async registrarEvento(evento: string, usuario: string, uid: string | undefined, email: string | undefined): Promise<void> {
    await this.repos.auditoria.registrar({
      usuario,
      acao: evento,
      entidade: 'autenticacao',
      entidade_id: uid ?? 'desconhecido',
      detalhes: { email: email ?? '', provedor: 'google.com' },
    });
  }
}
