import type { Banco } from '../banco/conexao.ts';
import { AgendamentoRepositorio } from './AgendamentoRepositorio.ts';
import { ClienteRepositorio, LocalRepositorio, ProcedimentoRepositorio, ProfissionalRepositorio } from './cadastros.ts';
import { BloqueioRepositorio, DisponibilidadeRepositorio } from './horarios.ts';
import { AuditoriaRepositorio, ListaEsperaRepositorio, MensagemWhatsappRepositorio } from './outros.ts';

/**
 * Unidade de trabalho (Unit of Work): reúne todos os repositórios ligados a uma mesma conexão.
 * Dentro de `transacao`, os serviços recebem uma nova instância ligada à transação,
 * então tudo o que fizerem ali é gravado junto ou desfeito junto.
 */
export class Repositorios {
  readonly locais: LocalRepositorio;
  readonly profissionais: ProfissionalRepositorio;
  readonly clientes: ClienteRepositorio;
  readonly procedimentos: ProcedimentoRepositorio;
  readonly agendamentos: AgendamentoRepositorio;
  readonly disponibilidades: DisponibilidadeRepositorio;
  readonly bloqueios: BloqueioRepositorio;
  readonly listaEspera: ListaEsperaRepositorio;
  readonly mensagens: MensagemWhatsappRepositorio;
  readonly auditoria: AuditoriaRepositorio;

  constructor(readonly banco: Banco) {
    this.locais = new LocalRepositorio(banco);
    this.profissionais = new ProfissionalRepositorio(banco);
    this.clientes = new ClienteRepositorio(banco);
    this.procedimentos = new ProcedimentoRepositorio(banco);
    this.agendamentos = new AgendamentoRepositorio(banco);
    this.disponibilidades = new DisponibilidadeRepositorio(banco);
    this.bloqueios = new BloqueioRepositorio(banco);
    this.listaEspera = new ListaEsperaRepositorio(banco);
    this.mensagens = new MensagemWhatsappRepositorio(banco);
    this.auditoria = new AuditoriaRepositorio(banco);
  }

  transacao<T>(fn: (r: Repositorios) => Promise<T>): Promise<T> {
    return this.banco.transacao((tx) => fn(new Repositorios(tx)));
  }
}
