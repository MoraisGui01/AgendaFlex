/**
 * Hierarquia de erros da aplicação.
 * Cada subclasse carrega o status HTTP correspondente; o tratador central (http.ts)
 * transforma qualquer ErroAplicacao em resposta JSON, sem precisar conhecer a regra que falhou.
 */
export class ErroAplicacao extends Error {
  constructor(
    public readonly status: number,
    mensagem: string,
    /** Código estável para o front reagir sem depender do texto (ex.: SEM_ACESSO_ORGANIZACAO). */
    public readonly codigo?: string,
  ) {
    super(mensagem);
    this.name = new.target.name;
  }
}

/** 404: o registro pedido não existe (ou foi arquivado). */
export class NaoEncontradoErro extends ErroAplicacao {
  constructor(mensagem: string) {
    super(404, mensagem);
  }
}

/** 400: os dados enviados violam uma regra de negócio ou de formato. */
export class RequisicaoInvalidaErro extends ErroAplicacao {
  constructor(mensagem: string) {
    super(400, mensagem);
  }
}

/** 403: a conta não tem permissão (papel ou organização). */
export class ProibidoErro extends ErroAplicacao {
  constructor(mensagem: string, codigo?: string) {
    super(403, mensagem, codigo);
  }
}

/** 409: a operação conflita com o estado atual da agenda. */
export class ConflitoErro extends ErroAplicacao {
  constructor(mensagem: string) {
    super(409, mensagem);
  }
}

/** Conflito de horário: todas as mensagens começam com "Horário indisponível." */
export class HorarioIndisponivelErro extends ConflitoErro {
  constructor(motivo: string) {
    super(`Horário indisponível. ${motivo}`);
  }
}
