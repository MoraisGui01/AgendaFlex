import type { Router } from 'express';
import type { BloqueioServico, DisponibilidadeServico } from '../servicos/HorariosServico.ts';
import { bloqueioSchema, disponibilidadeSchema } from '../validacao.ts';
import { Controlador } from './Controlador.ts';

/** RF04 — rotas de disponibilidade e bloqueios dos profissionais. */
export class HorariosControlador extends Controlador {
  constructor(
    private readonly disponibilidades: DisponibilidadeServico,
    private readonly bloqueios: BloqueioServico,
  ) {
    super();
  }

  protected registrar(router: Router): void {
    router.get(
      '/disponibilidades',
      this.acao(async (req, res) => {
        res.json(await this.disponibilidades.listar(this.consulta(req).profissional_id));
      }),
    );

    router.post(
      '/disponibilidades',
      this.acao(async (req, res) => {
        const dados = this.validar(disponibilidadeSchema, req.body);
        res.status(201).json(await this.disponibilidades.criar(dados, this.usuario(req)));
      }),
    );

    router.put(
      '/disponibilidades/:id',
      this.acao(async (req, res) => {
        const atual = await this.disponibilidades.buscar(req.params.id);
        // Aceita edição completa (modal) ou só { status } (ativar/inativar)
        const dados = this.validar(disponibilidadeSchema, { ...atual.paraDados(), ...req.body });
        res.json(await this.disponibilidades.atualizar(atual, dados, this.usuario(req)));
      }),
    );

    router.delete(
      '/disponibilidades/:id',
      this.acao(async (req, res) => {
        res.json(await this.disponibilidades.arquivar(req.params.id, this.usuario(req)));
      }),
    );

    router.get(
      '/bloqueios',
      this.acao(async (req, res) => {
        const { profissional_id, periodo } = this.consulta(req);
        res.json(await this.bloqueios.listar(profissional_id, periodo));
      }),
    );

    router.post(
      '/bloqueios',
      this.acao(async (req, res) => {
        const dados = this.validar(bloqueioSchema, req.body);
        res.status(201).json(await this.bloqueios.criar(dados, this.usuario(req)));
      }),
    );

    router.put(
      '/bloqueios/:id',
      this.acao(async (req, res) => {
        // Primeiro confere se o bloqueio existe (404), depois os dados enviados (400)
        const atual = await this.bloqueios.buscar(req.params.id);
        const dados = this.validar(bloqueioSchema, req.body);
        res.json(await this.bloqueios.atualizar(atual, dados, this.usuario(req)));
      }),
    );

    router.delete(
      '/bloqueios/:id',
      this.acao(async (req, res) => {
        res.json(await this.bloqueios.arquivar(req.params.id, this.usuario(req)));
      }),
    );
  }
}
