import type { Linha } from '../banco/conexao.ts';
import type { Cliente } from '../dominio/cadastros.ts';
import { Entidade } from '../dominio/Entidade.ts';
import type { Repositorios } from '../repositorios/Repositorios.ts';
import { CadastroServico } from './CadastroServico.ts';

/**
 * Cadastro de clientes: herda o CRUD e acrescenta as regras da LGPD
 * (data do consentimento e auditoria específica do arquivamento).
 */
export class ClienteServico extends CadastroServico<Cliente> {
  constructor(repos: Repositorios) {
    super(repos, (r) => r.clientes, 'CLIENTE');
  }

  protected override get acaoArquivar(): string {
    return 'SOFT_DELETE_CLIENTE_LGPD';
  }

  /** Guarda quando o cliente deu o consentimento. */
  protected override adicionaisAoCriar(agora: string): Linha {
    return { lgpd_consentimento_em: agora };
  }

  /** Guarda a data em que o consentimento foi dado novamente. */
  protected override adicionaisAoEditar(atual: Linha, dados: Linha, alteradas: string[]): Linha {
    const consentiuDeNovo = alteradas.includes('lgpd_consentimento') && dados.lgpd_consentimento === true && !Number(atual.lgpd_consentimento);
    return consentiuDeNovo ? { lgpd_consentimento_em: Entidade.agora() } : {};
  }
}
