import { type Request, type Response, Router } from 'express';
import type { ZodType } from 'zod';
import { operador, organizacaoDe } from '../auth.ts';
import { rota, validar } from '../http.ts';
import type { Contexto } from '../servicos/Contexto.ts';

/**
 * Base dos controladores HTTP. Um controlador só traduz HTTP <-> casos de uso:
 * lê e valida a requisição, chama o serviço e devolve a resposta. Regra de negócio fica no domínio
 * e nos serviços; SQL fica nos repositórios.
 */
export abstract class Controlador {
  /** Cada controlador declara suas rotas aqui. */
  protected abstract registrar(router: Router): void;

  /** Monta o Router do Express com as rotas do controlador. */
  criarRouter(): Router {
    const router = Router();
    this.registrar(router);
    return router;
  }

  /** Envolve um método async: erros vão para o tratador central. */
  protected acao(fn: (req: Request, res: Response) => Promise<unknown>) {
    return rota(fn.bind(this));
  }

  protected validar<T>(esquema: ZodType<T>, dados: unknown): T {
    return validar(esquema, dados);
  }

  /** Quem está fazendo a operação, para o log de auditoria. */
  protected usuario(req: Request): string {
    return operador(req);
  }

  /** Organização da requisição (conferida por exigirOrganizacao) e quem pede: vai para todo caso de uso. */
  protected contexto(req: Request): Contexto {
    const org = organizacaoDe(req);
    return {
      organizacaoId: org.id,
      clinicaId: org.clinicaId,
      papel: org.papel,
      profissionalId: org.profissionalId,
      usuario: operador(req),
    };
  }

  protected consulta(req: Request): Record<string, string | undefined> {
    return req.query as Record<string, string | undefined>;
  }
}
