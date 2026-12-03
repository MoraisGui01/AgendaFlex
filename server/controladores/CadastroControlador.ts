import type { Router } from 'express';
import type { ZodObject, ZodRawShape } from 'zod';
import type { Linha } from '../banco/conexao.ts';
import type { Cadastro } from '../dominio/cadastros.ts';
import type { CadastroServico } from '../servicos/CadastroServico.ts';
import { Controlador } from './Controlador.ts';

/** Rotas REST de um cadastro: GET (busca e filtro), POST, PUT parcial e DELETE (arquivamento). */
export class CadastroControlador<T extends Cadastro> extends Controlador {
  constructor(
    private readonly caminho: string,
    private readonly servico: CadastroServico<T>,
    private readonly esquema: ZodObject<ZodRawShape>,
  ) {
    super();
  }

  protected registrar(router: Router): void {
    router.get(
      this.caminho,
      this.acao(async (req, res) => {
        res.json(await this.servico.listar(this.contexto(req), { busca: String(req.query.search ?? ''), status: String(req.query.status ?? 'todos') }));
      }),
    );

    router.post(
      this.caminho,
      this.acao(async (req, res) => {
        const dados = this.validar(this.esquema, req.body) as Linha;
        res.status(201).json(await this.servico.criar(this.contexto(req), dados));
      }),
    );

    router.put(
      `${this.caminho}/:id`,
      this.acao(async (req, res) => {
        const dados = this.validar(this.esquema.partial(), req.body) as Linha;
        const enviados = new Set(Object.keys(req.body ?? {}));
        res.json(await this.servico.atualizar(this.contexto(req), req.params.id, dados, enviados));
      }),
    );

    router.delete(
      `${this.caminho}/:id`,
      this.acao(async (req, res) => {
        res.json(await this.servico.arquivar(this.contexto(req), req.params.id));
      }),
    );
  }
}
