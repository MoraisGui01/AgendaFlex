import type { Banco } from '../banco/conexao.ts';

/**
 * Base dos repositórios (padrão Repository / Data Mapper).
 * Um repositório é o único lugar que conhece o SQL de uma tabela: converte linhas do banco
 * em objetos do domínio e vice-versa. Funciona igual no SQLite e no PostgreSQL,
 * porque fala só com a interface Banco.
 *
 * Multi-tenant: o repositório é criado para a clínica da organização da requisição
 * (Repositorios.daClinica) e todas as consultas filtram por ela, então um id de outra
 * organização simplesmente não é encontrado.
 */
export abstract class Repositorio {
  constructor(
    protected readonly banco: Banco,
    private readonly clinica: string | null,
  ) {}

  /** Clínica dos dados. Sem clínica (webhook da Meta) só as consultas globais podem ser usadas. */
  protected get clinicaId(): string {
    if (!this.clinica) throw new Error('Repositório sem clínica: use Repositorios.daClinica(id).');
    return this.clinica;
  }

  /** Clínica, se houver (consultas que também servem ao webhook, que procura em todas). */
  protected get clinicaOpcional(): string | null {
    return this.clinica;
  }

  /** Marca "?, ?, ?" para uma lista de valores. */
  protected marcadores(quantidade: number): string {
    return Array.from({ length: quantidade }, () => '?').join(', ');
  }

  protected json<T>(valor: unknown, padrao: T): T {
    if (valor === null || valor === undefined || valor === '') return padrao;
    return typeof valor === 'string' ? (JSON.parse(valor) as T) : (valor as T);
  }
}
