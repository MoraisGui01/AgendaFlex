import type { Linha } from '../banco/conexao.ts';
import {
  type Cadastro,
  Cliente,
  HorarioFuncionamento,
  Local,
  Procedimento,
  Profissional,
  type StatusCadastro,
} from '../dominio/cadastros.ts';
import { ConflitoErro, NaoEncontradoErro } from '../dominio/erros.ts';
import { Repositorio } from './Repositorio.ts';

export interface FiltroCadastro {
  status?: string;
  busca?: string;
}

/** Como um cadastro é guardado: tabela, colunas e tipos especiais. */
export interface DefinicaoCadastro {
  tabela: 'locais' | 'profissionais' | 'clientes' | 'procedimentos';
  /** Nome usado nas mensagens ("Local não encontrado."). */
  nome: string;
  /** Colunas gravadas a partir do corpo da requisição */
  colunas: string[];
  /** Colunas guardadas como texto JSON */
  colunasJson?: string[];
  /** Colunas guardadas como 0/1 */
  colunasBooleanas?: string[];
  /** Campos usados na busca por texto */
  camposBusca: string[];
  /** Colunas que não se repetem entre os registros não arquivados da clínica (quando preenchidas) */
  camposUnicos?: { coluna: string; mensagem: string }[];
}

/**
 * Repositório genérico dos quatro cadastros. As subclasses dizem só a definição da tabela
 * e como montar a entidade (método paraEntidade): o resto do CRUD é herdado.
 */
export abstract class CadastroRepositorio<T extends Cadastro> extends Repositorio {
  abstract readonly definicao: DefinicaoCadastro;

  /** Converte uma linha do banco na entidade do domínio. */
  protected abstract paraEntidade(linha: Linha): T;

  get tabela(): string {
    return this.definicao.tabela;
  }

  get mensagemNaoEncontrado(): string {
    return `${this.definicao.nome} não encontrado.`;
  }

  /** Converte a linha do banco para o formato da API (JSON e booleanos). */
  paraApi(linha: Linha): Linha {
    const saida: Linha = { ...linha };
    for (const coluna of this.definicao.colunasJson ?? []) saida[coluna] = this.json(linha[coluna], []);
    for (const coluna of this.definicao.colunasBooleanas ?? []) saida[coluna] = Boolean(Number(linha[coluna]));
    if ('valor' in saida) saida.valor = Number(saida.valor);
    if ('duracao_min' in saida) saida.duracao_min = Number(saida.duracao_min);
    return saida;
  }

  /** Converte um valor da API para o formato gravado no banco. */
  protected paraBanco(coluna: string, valor: unknown): unknown {
    if (this.definicao.colunasJson?.includes(coluna)) return JSON.stringify(valor);
    if (this.definicao.colunasBooleanas?.includes(coluna)) return valor ? 1 : 0;
    return valor;
  }

  /** Lista com filtro de status e busca por texto, feitos no banco. */
  async listar(filtro: FiltroCadastro): Promise<Linha[]> {
    let sql = `SELECT * FROM ${this.tabela} WHERE clinica_id = ? AND deleted_at IS NULL`;
    const parametros: unknown[] = [this.clinicaId];

    if (filtro.status && filtro.status !== 'todos') {
      sql += ' AND status = ?';
      parametros.push(filtro.status);
    }
    const busca = (filtro.busca ?? '').trim().toLowerCase();
    if (busca) {
      // % e _ digitados pelo usuário são procurados como texto, não como curinga
      const padrao = `%${busca.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const condicoes = this.definicao.camposBusca.map((campo) => `LOWER(COALESCE(${campo}, '')) LIKE ? ESCAPE '\\'`);
      sql += ` AND (${condicoes.join(' OR ')})`;
      parametros.push(...this.definicao.camposBusca.map(() => padrao));
    }
    sql += ' ORDER BY created_at DESC';

    return (await this.banco.todos(sql, parametros)).map((l) => this.paraApi(l));
  }

  /** Linha crua (não arquivada) ou undefined. */
  linha(id: string): Promise<Linha | undefined> {
    return this.banco.um(`SELECT * FROM ${this.tabela} WHERE id = ? AND clinica_id = ? AND deleted_at IS NULL`, [id, this.clinicaId]);
  }

  /** Linha no formato da API; 404 se não existir. */
  async exibir(id: string): Promise<Linha> {
    const linha = await this.linha(id);
    if (!linha) throw new NaoEncontradoErro(this.mensagemNaoEncontrado);
    return this.paraApi(linha);
  }

  async existe(id: string): Promise<boolean> {
    return Boolean(await this.linha(id));
  }

  /** Entidade não arquivada (ativa ou inativa); 404 se não existir. */
  async buscar(id: string): Promise<T> {
    const linha = await this.linha(id);
    if (!linha) throw new NaoEncontradoErro(this.mensagemNaoEncontrado);
    return this.paraEntidade(linha);
  }

  /** Entidade ativa; 404 com a mensagem informada se estiver inativa ou não existir. */
  async buscarAtivo(id: string, mensagem = `${this.definicao.nome} não encontrado ou inativo.`): Promise<T> {
    const linha = await this.banco.um(
      `SELECT * FROM ${this.tabela} WHERE id = ? AND clinica_id = ? AND deleted_at IS NULL AND status = 'ativo'`,
      [id, this.clinicaId],
    );
    if (!linha) throw new NaoEncontradoErro(mensagem);
    return this.paraEntidade(linha);
  }

  async inserir(id: string, dados: Linha, agora: string, adicionais: Linha = {}): Promise<void> {
    const colunas = ['id', 'clinica_id', ...this.definicao.colunas, 'created_at', ...Object.keys(adicionais)];
    const valores = [
      id,
      this.clinicaId,
      ...this.definicao.colunas.map((c) => this.paraBanco(c, dados[c])),
      agora,
      ...Object.values(adicionais),
    ];
    await this.banco.executar(`INSERT INTO ${this.tabela} (${colunas.join(', ')}) VALUES (${this.marcadores(colunas.length)})`, valores);
  }

  /** Lança 409 se um campo único já estiver em outro registro da clínica. Use dentro da transação. */
  async garantirUnicos(dados: Linha, ignorarId = ''): Promise<void> {
    for (const { coluna, mensagem } of this.definicao.camposUnicos ?? []) {
      if (dados[coluna] === undefined || dados[coluna] === null) continue;
      const repetido = await this.banco.um(
        `SELECT id FROM ${this.tabela} WHERE clinica_id = ? AND ${coluna} = ? AND id != ? AND deleted_at IS NULL`,
        [this.clinicaId, dados[coluna], ignorarId],
      );
      if (repetido) throw new ConflitoErro(mensagem);
    }
  }

  /** Atualiza só as colunas informadas (mais as adicionais, já no formato do banco). */
  async atualizar(id: string, dados: Linha, colunas: string[], adicionais: Linha = {}): Promise<void> {
    const sets = [...colunas.map((c) => `${c} = ?`), ...Object.keys(adicionais).map((c) => `${c} = ?`)];
    if (sets.length === 0) return;
    const valores = [...colunas.map((c) => this.paraBanco(c, dados[c])), ...Object.values(adicionais)];
    await this.banco.executar(`UPDATE ${this.tabela} SET ${sets.join(', ')} WHERE id = ? AND clinica_id = ?`, [
      ...valores,
      id,
      this.clinicaId,
    ]);
  }

  /** Exclusão lógica: some das listas, mas o histórico continua no banco. */
  async arquivar(id: string, agora: string): Promise<void> {
    await this.banco.executar(`UPDATE ${this.tabela} SET deleted_at = ?, status = 'inativo' WHERE id = ? AND clinica_id = ?`, [
      agora,
      id,
      this.clinicaId,
    ]);
  }
}

export class LocalRepositorio extends CadastroRepositorio<Local> {
  readonly definicao: DefinicaoCadastro = {
    tabela: 'locais',
    nome: 'Local',
    colunas: ['nome', 'endereco', 'horario_func', 'status'],
    colunasJson: ['horario_func'],
    camposBusca: ['nome', 'endereco'],
  };

  protected paraEntidade(l: Linha): Local {
    return new Local(l.id, l.nome, l.status as StatusCadastro, new HorarioFuncionamento(this.json(l.horario_func, { abertura: '00:00', fechamento: '00:00', dias: [] })));
  }

  async contarAtivos(): Promise<number> {
    const linha = await this.banco.um<{ total: number }>(
      `SELECT CAST(COUNT(*) AS INTEGER) AS total FROM locais WHERE clinica_id = ? AND deleted_at IS NULL AND status = 'ativo'`,
      [this.clinicaId],
    );
    return Number(linha?.total ?? 0);
  }
}

export class ProfissionalRepositorio extends CadastroRepositorio<Profissional> {
  readonly definicao: DefinicaoCadastro = {
    tabela: 'profissionais',
    nome: 'Profissional',
    colunas: ['nome', 'cpf', 'registro_conselho', 'especialidade', 'email', 'procedimentos_vinculados', 'status'],
    colunasJson: ['procedimentos_vinculados'],
    camposBusca: ['nome', 'especialidade', 'cpf', 'email'],
    // O e-mail liga o profissional à conta da equipe com o mesmo e-mail
    camposUnicos: [{ coluna: 'email', mensagem: 'Já existe um profissional com esse e-mail.' }],
  };

  protected paraEntidade(l: Linha): Profissional {
    return new Profissional(l.id, l.nome, l.status as StatusCadastro, String(l.especialidade ?? ''), this.json<string[]>(l.procedimentos_vinculados, []));
  }

  /** Cadastro visto pelo próprio profissional (sem procedimentos vinculados). */
  perfil(id: string): Promise<Linha | undefined> {
    return this.banco.um(
      `SELECT id, nome, cpf, registro_conselho, especialidade, email, status
       FROM profissionais WHERE id = ? AND clinica_id = ? AND deleted_at IS NULL`,
      [id, this.clinicaId],
    );
  }

  /** Profissional (não arquivado) com esse e-mail, se houver. */
  async idPorEmail(email: string): Promise<string | undefined> {
    const linha = await this.banco.um<{ id: string }>(
      `SELECT id FROM profissionais WHERE clinica_id = ? AND email = ? AND deleted_at IS NULL`,
      [this.clinicaId, email],
    );
    return linha?.id;
  }
}

export class ClienteRepositorio extends CadastroRepositorio<Cliente> {
  readonly definicao: DefinicaoCadastro = {
    tabela: 'clientes',
    nome: 'Cliente',
    colunas: ['nome', 'whatsapp', 'nascimento', 'lgpd_consentimento', 'status'],
    colunasBooleanas: ['lgpd_consentimento'],
    camposBusca: ['nome', 'whatsapp'],
  };

  protected paraEntidade(l: Linha): Cliente {
    return new Cliente(l.id, l.nome, l.status as StatusCadastro, String(l.whatsapp ?? ''));
  }

  /**
   * Clientes não arquivados de TODAS as clínicas: o webhook da Meta não sabe a organização e acha
   * o autor da mensagem pelo telefone (o número de WhatsApp é um só para o sistema).
   */
  async todosDoSistema(): Promise<Cliente[]> {
    return (await this.banco.todos(`SELECT * FROM clientes WHERE deleted_at IS NULL`)).map((l) => this.paraEntidade(l));
  }
}

export class ProcedimentoRepositorio extends CadastroRepositorio<Procedimento> {
  readonly definicao: DefinicaoCadastro = {
    tabela: 'procedimentos',
    nome: 'Procedimento',
    colunas: ['nome', 'duracao_min', 'valor', 'orientacoes', 'status'],
    camposBusca: ['nome', 'orientacoes'],
  };

  protected paraEntidade(l: Linha): Procedimento {
    return new Procedimento(l.id, l.nome, l.status as StatusCadastro, Number(l.duracao_min), Number(l.valor));
  }
}
