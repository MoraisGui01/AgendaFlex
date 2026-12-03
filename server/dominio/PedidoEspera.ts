import { Entidade } from './Entidade.ts';

export type StatusEspera = 'aguardando' | 'atendido' | 'cancelado';

export interface DadosPedidoEspera {
  cliente_id: string;
  profissional_id: string;
  procedimento_id: string;
  local_id: string;
  data_desejada: string;
  observacoes: string;
}

/** Pedido de encaixe na lista de espera: fica "aguardando" até ser atendido ou cancelado. */
export class PedidoEspera extends Entidade {
  private _status: StatusEspera;

  constructor(
    id: string,
    public readonly dados: DadosPedidoEspera,
    status: StatusEspera,
    public readonly createdAt: string,
  ) {
    super(id);
    this._status = status;
  }

  static inscrever(dados: DadosPedidoEspera): PedidoEspera {
    return new PedidoEspera(Entidade.novoId(), dados, 'aguardando', Entidade.agora());
  }

  get status(): StatusEspera {
    return this._status;
  }

  alterarStatus(novo: StatusEspera): { anterior: StatusEspera; novo: StatusEspera } {
    const anterior = this._status;
    this._status = novo;
    return { anterior, novo };
  }

  /** Formato devolvido pela API ao inscrever. */
  toJSON() {
    return { id: this.id, ...this.dados, status: this._status, created_at: this.createdAt };
  }
}
