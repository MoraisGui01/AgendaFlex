import type { Faixa } from '../horarios.ts';
import type { StatusCadastro } from './cadastros.ts';
import { Entidade } from './Entidade.ts';
import { ConflitoErro, HorarioIndisponivelErro, RequisicaoInvalidaErro } from './erros.ts';
import { FaixaHorario } from './Faixa.ts';

/**
 * RF04 — Gerenciar horários: datas do mês em que cada profissional atende em cada local
 * e bloqueios de período (férias, congressos, folgas).
 */

export interface DadosDisponibilidade {
  profissional_id: string;
  local_id: string;
  /** Datas do calendário (AAAA-MM-DD) em que o profissional atende. */
  datas: string[];
  hora_inicio: string;
  hora_fim: string;
  status: StatusCadastro;
}

/** Datas do calendário e faixa de horário em que um profissional atende num local. */
export class Disponibilidade extends Entidade {
  readonly profissionalId: string;
  readonly localId: string;
  readonly datas: string[];
  readonly horaInicio: string;
  readonly horaFim: string;
  readonly status: StatusCadastro;

  constructor(id: string, dados: DadosDisponibilidade) {
    super(id);
    this.profissionalId = dados.profissional_id;
    this.localId = dados.local_id;
    this.datas = [...new Set(dados.datas)].sort();
    this.horaInicio = dados.hora_inicio;
    this.horaFim = dados.hora_fim;
    this.status = dados.status;
  }

  static nova(dados: DadosDisponibilidade): Disponibilidade {
    return new Disponibilidade(Entidade.novoId(), dados);
  }

  get ativa(): boolean {
    return this.status === 'ativo';
  }

  get faixa(): FaixaHorario {
    return FaixaHorario.deHoras(this.horaInicio, this.horaFim);
  }

  get descricaoHorario(): string {
    return `${this.horaInicio}-${this.horaFim}`;
  }

  atendeEm(localId: string, data: string): boolean {
    return this.localId === localId && this.datas.includes(data);
  }

  datasEmComum(outra: Disponibilidade): string[] {
    return outra.datas.filter((data) => this.datas.includes(data));
  }

  /** Um profissional não pode estar disponível em dois lugares ao mesmo tempo. */
  garantirSemConflitoCom(outras: Array<{ disponibilidade: Disponibilidade; localNome: string }>): void {
    for (const { disponibilidade: outra, localNome } of outras) {
      if (outra.igual(this) || !outra.ativa) continue;
      const comuns = this.datasEmComum(outra);
      if (comuns.length && this.faixa.sobrepoe(outra.faixa)) {
        throw new ConflitoErro(
          `Conflita com outra disponibilidade do profissional: ${localNome}, ${resumirDatas(comuns)}, ` +
            `${outra.horaInicio}–${outra.horaFim}.`,
        );
      }
    }
  }

  /** Nova versão com os dados alterados (a entidade é imutável; o id se mantém). */
  alterar(dados: Partial<DadosDisponibilidade>): Disponibilidade {
    return new Disponibilidade(this.id, { ...this.paraDados(), ...dados });
  }

  paraDados(): DadosDisponibilidade {
    return {
      profissional_id: this.profissionalId,
      local_id: this.localId,
      datas: this.datas,
      hora_inicio: this.horaInicio,
      hora_fim: this.horaFim,
      status: this.status,
    };
  }
}

/** "03/12, 08/12 e 15/12" — até 6 datas; acima disso, "03/12, 08/12, … (+5)". */
export function resumirDatas(datas: string[], limite = 6): string {
  const curtas = datas.map((d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`);
  if (curtas.length > limite) return `${curtas.slice(0, limite).join(', ')}, … (+${curtas.length - limite})`;
  return curtas.length > 1 ? `${curtas.slice(0, -1).join(', ')} e ${curtas.at(-1)}` : curtas.join('');
}

export interface DadosBloqueio {
  profissional_id: string;
  local_id: string | null;
  inicio: string;
  fim: string;
  motivo: string;
}

/** Período em que o profissional não atende. Local nulo = bloqueado em todos os locais. */
export class Bloqueio extends Entidade {
  readonly profissionalId: string;
  readonly localId: string | null;
  readonly inicio: string;
  readonly fim: string;
  readonly motivo: string;

  constructor(id: string, dados: DadosBloqueio) {
    super(id);
    if (dados.fim <= dados.inicio) throw new RequisicaoInvalidaErro('O fim do bloqueio deve ser depois do início.');
    this.profissionalId = dados.profissional_id;
    this.localId = dados.local_id;
    this.inicio = dados.inicio;
    this.fim = dados.fim;
    this.motivo = dados.motivo;
  }

  static novo(dados: DadosBloqueio): Bloqueio {
    return new Bloqueio(Entidade.novoId(), dados);
  }

  get todosOsLocais(): boolean {
    return this.localId === null;
  }

  /** Parte do bloqueio que cai em um dia (cortada à meia-noite). */
  recorteNoDia(data: string): BloqueioNoDia {
    const faixa = FaixaHorario.recorteDoDia(data, this.inicio, this.fim);
    return { inicio: faixa.inicio, fim: faixa.fim, motivo: this.motivo };
  }

  paraDados(): DadosBloqueio {
    return { profissional_id: this.profissionalId, local_id: this.localId, inicio: this.inicio, fim: this.fim, motivo: this.motivo };
  }
}

export type BloqueioNoDia = Faixa & { motivo: string };

/**
 * A agenda de um profissional em um local e em uma data: janelas em que atende e bloqueios do dia.
 * Um profissional sem nenhuma disponibilidade cadastrada segue só o expediente do local
 * (janelas = null), assim os cadastros antigos continuam funcionando.
 */
export class AgendaDoProfissional {
  readonly janelas: FaixaHorario[] | null;
  readonly bloqueios: BloqueioNoDia[];

  constructor(
    public readonly data: string,
    localId: string,
    disponibilidades: Disponibilidade[],
    bloqueios: Bloqueio[],
  ) {
    const ativas = disponibilidades.filter((d) => d.ativa);
    this.janelas = ativas.length === 0 ? null : ativas.filter((d) => d.atendeEm(localId, data)).map((d) => d.faixa);
    this.bloqueios = bloqueios.map((b) => b.recorteNoDia(data));
  }

  /** Lança 409 se o profissional não atende naquele horário ou está bloqueado. */
  garantirAtende(faixa: FaixaHorario): void {
    if (this.janelas && !this.janelas.some((j) => faixa.contidaEm(j))) {
      throw new HorarioIndisponivelErro(
        this.janelas.length === 0
          ? 'O profissional não atende neste local nesta data.'
          : 'Fora da disponibilidade do profissional neste local.',
      );
    }
    const bloqueio = this.bloqueios.find((b) => faixa.sobrepoe(b));
    if (bloqueio) {
      throw new HorarioIndisponivelErro(`O profissional está bloqueado neste período${bloqueio.motivo ? ` (${bloqueio.motivo})` : ''}.`);
    }
  }

  /** Explica à recepção por que o dia ficou sem horários livres. */
  motivoSemHorarios(): string {
    if (this.janelas && this.janelas.length === 0) return 'O profissional não atende neste local nesta data.';
    if (this.bloqueios.length > 0) {
      const motivo = this.bloqueios[0].motivo;
      return `Sem horários: o profissional tem bloqueio nesta data${motivo ? ` (${motivo})` : ''}.`;
    }
    return 'Nenhum horário livre nesta data.';
  }
}
