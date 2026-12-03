import { type Faixa, MINUTOS_NO_DIA, montarDataHora, paraHora, paraMinutos, separarDataHora, seSobrepoem } from '../horarios.ts';

/**
 * Objeto de valor: um intervalo [inicio, fim) de um dia, em minutos desde a meia-noite.
 * Imutável; duas faixas com os mesmos minutos são iguais.
 */
export class FaixaHorario implements Faixa {
  constructor(
    public readonly inicio: number,
    public readonly fim: number,
  ) {}

  static deHoras(inicio: string, fim: string): FaixaHorario {
    return new FaixaHorario(paraMinutos(inicio), paraMinutos(fim));
  }

  /** Faixa a partir de "HH:MM" e uma duração em minutos. */
  static aPartirDe(hora: string, duracaoMin: number): FaixaHorario {
    const inicio = paraMinutos(hora);
    return new FaixaHorario(inicio, inicio + duracaoMin);
  }

  /** Faixa ocupada por um período ISO dentro de um dia (cortada nas bordas do dia). */
  static recorteDoDia(data: string, inicioIso: string, fimIso: string): FaixaHorario {
    const inicio = inicioIso.slice(0, 10) < data ? 0 : paraMinutos(separarDataHora(inicioIso).hora);
    const fim = fimIso.slice(0, 10) > data ? MINUTOS_NO_DIA : paraMinutos(separarDataHora(fimIso).hora);
    return new FaixaHorario(inicio, fim);
  }

  get duracao(): number {
    return this.fim - this.inicio;
  }

  get ultrapassaODia(): boolean {
    return this.fim > MINUTOS_NO_DIA;
  }

  sobrepoe(outra: Faixa): boolean {
    return seSobrepoem(this, outra);
  }

  contidaEm(outra: Faixa): boolean {
    return this.inicio >= outra.inicio && this.fim <= outra.fim;
  }

  horaInicio(): string {
    return paraHora(this.inicio);
  }

  horaFim(): string {
    return paraHora(this.fim);
  }

  inicioIso(data: string): string {
    return montarDataHora(data, this.inicio);
  }

  fimIso(data: string): string {
    return montarDataHora(data, this.fim);
  }
}
