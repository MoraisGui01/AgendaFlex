import type { Banco } from '../banco/conexao.ts';
import { CLINICA_ID } from '../config.ts';

/**
 * Base dos repositórios (padrão Repository / Data Mapper).
 * Um repositório é o único lugar que conhece o SQL de uma tabela: converte linhas do banco
 * em objetos do domínio e vice-versa. Funciona igual no SQLite e no PostgreSQL,
 * porque fala só com a interface Banco.
 */
export abstract class Repositorio {
  protected readonly clinicaId = CLINICA_ID;

  constructor(protected readonly banco: Banco) {}

  /** Marca "?, ?, ?" para uma lista de valores. */
  protected marcadores(quantidade: number): string {
    return Array.from({ length: quantidade }, () => '?').join(', ');
  }

  protected json<T>(valor: unknown, padrao: T): T {
    if (valor === null || valor === undefined || valor === '') return padrao;
    return typeof valor === 'string' ? (JSON.parse(valor) as T) : (valor as T);
  }
}
