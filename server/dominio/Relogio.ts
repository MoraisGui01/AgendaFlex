/** Relógio da clínica: data e hora atuais no fuso dela, no mesmo formato gravado nos agendamentos. */
export class RelogioDaClinica {
  static readonly FUSO = 'America/Sao_Paulo';

  static agora(): string {
    return new Intl.DateTimeFormat('sv-SE', {
      timeZone: RelogioDaClinica.FUSO,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).format(new Date()).replace(' ', 'T');
  }
}
