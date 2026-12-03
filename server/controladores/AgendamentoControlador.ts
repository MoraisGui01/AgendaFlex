import type { Router } from 'express';
import { RequisicaoInvalidaErro } from '../dominio/erros.ts';
import { dataValida } from '../horarios.ts';
import type { AgendaServico } from '../servicos/AgendaServico.ts';
import type { AgendamentoServico } from '../servicos/AgendamentoServico.ts';
import { extraSchema, novoAgendamentoSchema, statusAgendamentoSchema } from '../validacao.ts';
import { Controlador } from './Controlador.ts';

export class AgendamentoControlador extends Controlador {
  constructor(
    private readonly agenda: AgendaServico,
    private readonly agendamentos: AgendamentoServico,
  ) {
    super();
  }

  protected registrar(router: Router): void {
    // Horários livres para um profissional + local + procedimento em uma data
    router.get(
      '/disponibilidade',
      this.acao(async (req, res) => {
        const { profissional_id, local_id, procedimento_id, data } = this.consulta(req);
        if (!profissional_id || !local_id || !procedimento_id || !dataValida(String(data ?? ''))) {
          throw new RequisicaoInvalidaErro('Informe profissional_id, local_id, procedimento_id e uma data válida (AAAA-MM-DD).');
        }
        res.json(await this.agenda.horariosLivres({ profissional_id, local_id, procedimento_id, data: data! }));
      }),
    );

    router.get(
      '/agendamentos',
      this.acao(async (req, res) => {
        const { data, cliente_id, profissional_id, local_id } = this.consulta(req);
        res.json(await this.agendamentos.listar({ data, cliente_id, profissional_id, local_id }));
      }),
    );

    router.post(
      '/agendamentos',
      this.acao(async (req, res) => {
        const dados = this.validar(novoAgendamentoSchema, req.body);
        res.status(201).json(await this.agendamentos.agendar(dados, this.usuario(req)));
      }),
    );

    router.patch(
      '/agendamentos/:id/status',
      this.acao(async (req, res) => {
        const { status } = this.validar(statusAgendamentoSchema, req.body);
        res.json(await this.agendamentos.alterarStatus(req.params.id, status, this.usuario(req)));
      }),
    );

    router.post(
      '/agendamentos/:id/extras',
      this.acao(async (req, res) => {
        const dados = this.validar(extraSchema, req.body);
        res.status(201).json(await this.agendamentos.adicionarExtra(req.params.id, dados, this.usuario(req)));
      }),
    );
  }
}
