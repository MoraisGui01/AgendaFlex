import type { Banco } from '../banco/conexao.ts';
import { AgendamentoRepositorio } from './AgendamentoRepositorio.ts';
import { ClienteRepositorio, LocalRepositorio, ProcedimentoRepositorio, ProfissionalRepositorio } from './cadastros.ts';
import { BloqueioRepositorio, DisponibilidadeRepositorio } from './horarios.ts';
import { EquipeRepositorio, OrganizacaoRepositorio } from './organizacoes.ts';
import { AuditoriaRepositorio, ListaEsperaRepositorio, MensagemWhatsappRepositorio } from './outros.ts';

/**
 * Unidade de trabalho (Unit of Work): reúne todos os repositórios ligados a uma mesma conexão
 * e a uma mesma clínica (a da organização da requisição).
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
  readonly organizacoes: OrganizacaoRepositorio;
  readonly equipe: EquipeRepositorio;

  /**
   * Sem clínica, só servem as consultas globais (organizações, equipe e as buscas do webhook);
   * os dados da clínica pedem `daClinica`.
   */
  constructor(
    readonly banco: Banco,
    readonly clinicaId: string | null = null,
  ) {
    this.locais = new LocalRepositorio(banco, clinicaId);
    this.profissionais = new ProfissionalRepositorio(banco, clinicaId);
    this.clientes = new ClienteRepositorio(banco, clinicaId);
    this.procedimentos = new ProcedimentoRepositorio(banco, clinicaId);
    this.agendamentos = new AgendamentoRepositorio(banco, clinicaId);
    this.disponibilidades = new DisponibilidadeRepositorio(banco, clinicaId);
    this.bloqueios = new BloqueioRepositorio(banco, clinicaId);
    this.listaEspera = new ListaEsperaRepositorio(banco, clinicaId);
    this.mensagens = new MensagemWhatsappRepositorio(banco, clinicaId);
    this.auditoria = new AuditoriaRepositorio(banco, clinicaId);
    this.organizacoes = new OrganizacaoRepositorio(banco, clinicaId);
    this.equipe = new EquipeRepositorio(banco, clinicaId);
  }

  /** Os mesmos repositórios, presos à clínica informada. */
  daClinica(clinicaId: string): Repositorios {
    return new Repositorios(this.banco, clinicaId);
  }

  transacao<T>(fn: (r: Repositorios) => Promise<T>): Promise<T> {
    return this.banco.transacao((tx) => fn(new Repositorios(tx, this.clinicaId)));
  }
}
