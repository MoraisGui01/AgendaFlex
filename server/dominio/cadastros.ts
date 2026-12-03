import {
  calcularHorariosLivres,
  diaDaSemana,
  type Faixa,
  type HorarioFuncionamento as DadosHorario,
  paraMinutos,
  validarExpediente,
} from '../horarios.ts';
import { Entidade } from './Entidade.ts';
import { HorarioIndisponivelErro } from './erros.ts';
import { FaixaHorario } from './Faixa.ts';

export type StatusCadastro = 'ativo' | 'inativo';

export const NOMES_DOS_DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

/**
 * Base dos quatro cadastros (Local, Profissional, Cliente, Procedimento):
 * todos têm nome, status ativo/inativo e podem ser arquivados.
 */
export abstract class Cadastro extends Entidade {
  protected constructor(
    id: string,
    public readonly nome: string,
    public readonly status: StatusCadastro,
  ) {
    super(id);
  }

  get ativo(): boolean {
    return this.status === 'ativo';
  }
}

/** Objeto de valor: expediente de um local (dias da semana, abertura, fechamento e intervalo). */
export class HorarioFuncionamento implements DadosHorario {
  readonly abertura: string;
  readonly fechamento: string;
  readonly intervalo_inicio?: string;
  readonly intervalo_fim?: string;
  readonly dias: number[];

  constructor(dados: DadosHorario) {
    this.abertura = dados.abertura;
    this.fechamento = dados.fechamento;
    this.intervalo_inicio = dados.intervalo_inicio;
    this.intervalo_fim = dados.intervalo_fim;
    this.dias = [...dados.dias];
  }

  abreNo(diaSemana: number): boolean {
    return this.dias.includes(diaSemana);
  }

  abreEm(data: string): boolean {
    return this.abreNo(diaDaSemana(data));
  }

  /** Motivo pelo qual a faixa não cabe no expediente, ou null. */
  problemaCom(data: string, faixa: Faixa): string | null {
    return validarExpediente(this, data, faixa);
  }

  /** Grade de horários livres do dia, respeitando o expediente, as faixas ocupadas e as janelas (RF04). */
  horariosLivres(data: string, duracaoMin: number, ocupadas: Faixa[], janelas: Faixa[] | null): FaixaHorario[] {
    return calcularHorariosLivres(this, data, duracaoMin, ocupadas, janelas).map((f) => new FaixaHorario(f.inicio, f.fim));
  }
}

export class Local extends Cadastro {
  constructor(
    id: string,
    nome: string,
    status: StatusCadastro,
    public readonly horario: HorarioFuncionamento,
  ) {
    super(id, nome, status);
  }

  /** Lança 409 se o atendimento não couber no expediente do local. */
  garantirExpediente(data: string, faixa: Faixa): void {
    const problema = this.horario.problemaCom(data, faixa);
    if (problema) throw new HorarioIndisponivelErro(problema);
  }

  /**
   * Aviso (sem impedir) quando uma disponibilidade sai do expediente do local:
   * esses horários nunca ficarão livres.
   */
  avisoParaDisponibilidade(datas: string[], faixa: Faixa): string | undefined {
    const fechadas = datas.filter((data) => !this.horario.abreEm(data));
    const avisos: string[] = [];
    if (fechadas.length) {
      const nomes = fechadas.map((data) => `${data.slice(8, 10)}/${data.slice(5, 7)} (${NOMES_DOS_DIAS[diaDaSemana(data)]})`);
      avisos.push(`o local não abre em ${nomes.join(', ')}`);
    }
    if (faixa.inicio < paraMinutos(this.horario.abertura) || faixa.fim > paraMinutos(this.horario.fechamento)) {
      avisos.push(`o local funciona das ${this.horario.abertura} às ${this.horario.fechamento}`);
    }
    return avisos.length ? `Atenção: ${avisos.join(' e ')}. Fora disso não haverá horários livres.` : undefined;
  }
}

export class Profissional extends Cadastro {
  constructor(
    id: string,
    nome: string,
    status: StatusCadastro,
    public readonly especialidade: string,
    public readonly procedimentosVinculados: string[],
  ) {
    super(id, nome, status);
  }

  /** Profissional sem vínculos cadastrados atende qualquer procedimento. */
  atende(procedimento: Procedimento | string): boolean {
    const id = typeof procedimento === 'string' ? procedimento : procedimento.id;
    return this.procedimentosVinculados.length === 0 || this.procedimentosVinculados.includes(id);
  }
}

export class Cliente extends Cadastro {
  constructor(
    id: string,
    nome: string,
    status: StatusCadastro,
    public readonly whatsapp: string,
  ) {
    super(id, nome, status);
  }

  get primeiroNome(): string {
    return this.nome.split(' ')[0];
  }
}

export class Procedimento extends Cadastro {
  constructor(
    id: string,
    nome: string,
    status: StatusCadastro,
    public readonly duracaoMin: number,
    public readonly valor: number,
  ) {
    super(id, nome, status);
  }
}
