import type { Linha } from '../banco/conexao.ts';
import type { Cadastro } from '../dominio/cadastros.ts';
import { Entidade } from '../dominio/Entidade.ts';
import { NaoEncontradoErro } from '../dominio/erros.ts';
import type { CadastroRepositorio, FiltroCadastro } from '../repositorios/cadastros.ts';
import type { Repositorios } from '../repositorios/Repositorios.ts';
import type { Contexto } from './Contexto.ts';

/**
 * Casos de uso de um cadastro: listar, criar, editar, ativar/inativar e arquivar, sempre com auditoria.
 * Genérico: o mesmo serviço atende locais, profissionais e procedimentos;
 * clientes usam a subclasse ClienteServico, que acrescenta as regras da LGPD.
 */
export class CadastroServico<T extends Cadastro> {
  constructor(
    protected readonly repos: Repositorios,
    /** Escolhe o repositório deste cadastro (dentro ou fora de uma transação). */
    protected readonly repositorio: (r: Repositorios) => CadastroRepositorio<T>,
    /** Sufixo das ações de auditoria: CRIACAO_LOCAL, ATUALIZACAO_LOCAL... */
    protected readonly sigla: string,
  ) {}

  protected get tabela(): string {
    return this.repositorio(this.repos).tabela;
  }

  /** Repositório do cadastro preso à clínica da organização. */
  protected daClinica(ctx: Contexto): CadastroRepositorio<T> {
    return this.repositorio(this.repos.daClinica(ctx.clinicaId));
  }

  /** Ação gravada na auditoria ao arquivar. */
  protected get acaoArquivar(): string {
    return `SOFT_DELETE_${this.sigla}`;
  }

  /** Gancho: colunas extras gravadas ao criar (já no formato do banco). */
  protected adicionaisAoCriar(_agora: string): Linha {
    return {};
  }

  /** Gancho: colunas extras gravadas ao editar (já no formato do banco). */
  protected adicionaisAoEditar(_atual: Linha, _dados: Linha, _alteradas: string[]): Linha {
    return {};
  }

  listar(ctx: Contexto, filtro: FiltroCadastro): Promise<Linha[]> {
    return this.daClinica(ctx).listar(filtro);
  }

  async criar(ctx: Contexto, dados: Linha): Promise<Linha> {
    const id = Entidade.novoId();
    const agora = Entidade.agora();
    const { usuario } = ctx;
    await this.repos.daClinica(ctx.clinicaId).transacao(async (r) => {
      const repo = this.repositorio(r);
      await repo.garantirUnicos(dados);
      await repo.inserir(id, dados, agora, this.adicionaisAoCriar(agora));
      await r.auditoria.registrar({ usuario, acao: `CRIACAO_${this.sigla}`, entidade: this.tabela, entidade_id: id, detalhes: { nome: dados.nome } });
    });
    return this.daClinica(ctx).exibir(id);
  }

  /**
   * Edita só os campos enviados: valores padrão do esquema não podem sobrescrever o cadastro.
   * `enviados` são as chaves que vieram no corpo da requisição.
   */
  async atualizar(ctx: Contexto, id: string, dados: Linha, enviados: Set<string>): Promise<Linha> {
    const repo = this.daClinica(ctx);
    const { usuario } = ctx;
    const atual = await repo.linha(id);
    if (!atual) throw new NaoEncontradoErro(repo.mensagemNaoEncontrado);

    const alteradas = repo.definicao.colunas.filter((c) => enviados.has(c) && dados[c] !== undefined);
    const mudouStatus = alteradas.includes('status') && dados.status !== atual.status;

    await this.repos.daClinica(ctx.clinicaId).transacao(async (r) => {
      await this.repositorio(r).garantirUnicos(Object.fromEntries(alteradas.map((c) => [c, dados[c]])), id);
      if (alteradas.length > 0) {
        await this.repositorio(r).atualizar(id, dados, alteradas, this.adicionaisAoEditar(atual, dados, alteradas));
      }
      await r.auditoria.registrar({
        usuario,
        acao: mudouStatus ? `STATUS_${this.sigla}_${String(dados.status).toUpperCase()}` : `ATUALIZACAO_${this.sigla}`,
        entidade: this.tabela,
        entidade_id: id,
        detalhes: { nome: dados.nome ?? atual.nome, campos: alteradas },
      });
    });
    return repo.exibir(id);
  }

  /** Exclusão lógica (o registro some das listas, mas o histórico fica). */
  async arquivar(ctx: Contexto, id: string): Promise<{ ok: true; deleted_at: string }> {
    const atual = await this.daClinica(ctx).buscar(id);
    const agora = Entidade.agora();
    const { usuario } = ctx;
    await this.repos.daClinica(ctx.clinicaId).transacao(async (r) => {
      await this.repositorio(r).arquivar(id, agora);
      await r.auditoria.registrar({ usuario, acao: this.acaoArquivar, entidade: this.tabela, entidade_id: id, detalhes: { nome: atual.nome, deleted_at: agora } });
    });
    return { ok: true, deleted_at: agora };
  }
}
