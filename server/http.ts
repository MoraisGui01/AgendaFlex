import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ZodType } from 'zod';

/** Erro com status HTTP: lançado nas rotas e transformado em resposta JSON pelo tratador central. */
export class ErroHttp extends Error {
  constructor(
    public readonly status: number,
    mensagem: string,
    /** Código estável para o front reagir sem depender do texto (ex.: SEM_ACESSO_ORGANIZACAO). */
    public readonly codigo?: string,
  ) {
    super(mensagem);
  }
}

export const naoEncontrado = (mensagem: string) => new ErroHttp(404, mensagem);
export const requisicaoInvalida = (mensagem: string) => new ErroHttp(400, mensagem);
export const conflito = (mensagem: string) => new ErroHttp(409, mensagem);
export const proibido = (mensagem: string, codigo?: string) => new ErroHttp(403, mensagem, codigo);

/** O Express 4 não captura erros de funções async; este invólucro encaminha para o tratador. */
export function rota(fn: (req: Request, res: Response) => Promise<unknown>, middleware = false): RequestHandler {
  return (req, res, next) => {
    // Como middleware, segue para a próxima rota quando termina sem erro
    fn(req, res).then(() => (middleware ? next() : undefined), next);
  };
}

/** Valida o corpo/consulta com Zod e devolve os dados já convertidos. */
export function validar<T>(esquema: ZodType<T>, dados: unknown): T {
  const resultado = esquema.safeParse(dados);
  if (!resultado.success) {
    throw requisicaoInvalida(resultado.error.issues[0]?.message ?? 'Dados inválidos.');
  }
  return resultado.data;
}

export function tratadorDeErros(erro: any, _req: Request, res: Response, _next: NextFunction) {
  if (erro instanceof ErroHttp) {
    return res.status(erro.status).json(erro.codigo ? { error: erro.message, codigo: erro.codigo } : { error: erro.message });
  }
  // Supabase: a restrição EXCLUDE recusou um agendamento sobreposto (gravado ao mesmo tempo por outro caminho)
  if (erro?.code === '23P01') {
    return res.status(409).json({ error: 'Horário indisponível. Ele acabou de ser ocupado por outro agendamento.' });
  }
  if (erro?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'JSON inválido no corpo da requisição.' });
  }
  console.error('[AgendaFlex] Erro inesperado:', erro);
  return res.status(500).json({ error: 'Erro interno no servidor.' });
}
