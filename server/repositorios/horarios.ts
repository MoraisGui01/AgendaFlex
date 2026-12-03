import type { Linha } from '../banco/conexao.ts';
import { NaoEncontradoErro } from '../dominio/erros.ts';
import { Bloqueio, type DadosDisponibilidade, Disponibilidade } from '../dominio/horarios.ts';
import { Repositorio } from './Repositorio.ts';

/** RF04: datas e horários em que os profissionais atendem. */
export class DisponibilidadeRepositorio extends Repositorio {
  private paraEntidade(l: Linha): Disponibilidade {
    return new Disponibilidade(l.id, { ...(l as DadosDisponibilidade), datas: this.json<string[]>(l.datas, []) });
  }

  private paraApi(l: Linha): Linha {
    const { dias: _antiga, ...resto } = l;
    return { ...resto, datas: this.json<string[]>(l.datas, []) };
  }

  private linha(id: string): Promise<Linha | undefined> {
    return this.banco.um(`SELECT * FROM disponibilidades WHERE id = ? AND clinica_id = ? AND deleted_at IS NULL`, [id, this.clinicaId]);
  }

  async buscar(id: string): Promise<Disponibilidade> {
    const linha = await this.linha(id);
    if (!linha) throw new NaoEncontradoErro('Disponibilidade não encontrada.');
    return this.paraEntidade(linha);
  }

  async exibir(id: string): Promise<Linha> {
    const linha = await this.linha(id);
    if (!linha) throw new NaoEncontradoErro('Disponibilidade não encontrada.');
    return this.paraApi(linha);
  }

  async listar(profissionalId?: string): Promise<Linha[]> {
    const filtro = Boolean(profissionalId && profissionalId !== 'todos');
    const linhas = await this.banco.todos(
      `SELECT d.*, p.nome AS profissional_nome, l.nome AS local_nome
       FROM disponibilidades d
       JOIN profissionais p ON p.id = d.profissional_id
       JOIN locais l ON l.id = d.local_id
       WHERE d.clinica_id = ? AND d.deleted_at IS NULL ${filtro ? 'AND d.profissional_id = ?' : ''}
       ORDER BY p.nome, d.hora_inicio`,
      filtro ? [this.clinicaId, profissionalId] : [this.clinicaId],
    );
    return linhas.map((l) => this.paraApi(l));
  }

  /** Disponibilidades ativas do profissional. */
  async ativasDoProfissional(profissionalId: string): Promise<Disponibilidade[]> {
    const linhas = await this.banco.todos(
      `SELECT * FROM disponibilidades WHERE profissional_id = ? AND clinica_id = ? AND deleted_at IS NULL AND status = 'ativo'`,
      [profissionalId, this.clinicaId],
    );
    return linhas.map((l) => this.paraEntidade(l));
  }

  /** Disponibilidades ativas do profissional com o nome do local (para a mensagem de conflito). */
  async ativasComLocal(profissionalId: string): Promise<Array<{ disponibilidade: Disponibilidade; localNome: string }>> {
    const linhas = await this.banco.todos(
      `SELECT d.*, l.nome AS local_nome FROM disponibilidades d JOIN locais l ON l.id = d.local_id
       WHERE d.profissional_id = ? AND d.clinica_id = ? AND d.deleted_at IS NULL AND d.status = 'ativo'`,
      [profissionalId, this.clinicaId],
    );
    return linhas.map((l) => ({ disponibilidade: this.paraEntidade(l), localNome: String(l.local_nome) }));
  }

  async inserir(d: Disponibilidade, agora: string): Promise<void> {
    await this.banco.executar(
      `INSERT INTO disponibilidades (id, clinica_id, profissional_id, local_id, datas, hora_inicio, hora_fim, status, created_at)
       VALUES (${this.marcadores(9)})`,
      [d.id, this.clinicaId, d.profissionalId, d.localId, JSON.stringify(d.datas), d.horaInicio, d.horaFim, d.status, agora],
    );
  }

  async salvar(d: Disponibilidade): Promise<void> {
    await this.banco.executar(
      `UPDATE disponibilidades SET profissional_id = ?, local_id = ?, datas = ?, hora_inicio = ?, hora_fim = ?, status = ?
       WHERE id = ? AND clinica_id = ?`,
      [d.profissionalId, d.localId, JSON.stringify(d.datas), d.horaInicio, d.horaFim, d.status, d.id, this.clinicaId],
    );
  }

  async arquivar(id: string, agora: string): Promise<void> {
    await this.banco.executar(`UPDATE disponibilidades SET deleted_at = ?, status = 'inativo' WHERE id = ? AND clinica_id = ?`, [
      agora,
      id,
      this.clinicaId,
    ]);
  }
}

/** RF04: bloqueios de período dos profissionais. */
export class BloqueioRepositorio extends Repositorio {
  private paraEntidade(l: Linha): Bloqueio {
    return new Bloqueio(l.id, {
      profissional_id: l.profissional_id,
      local_id: l.local_id ?? null,
      inicio: l.inicio,
      fim: l.fim,
      motivo: String(l.motivo ?? ''),
    });
  }

  private linha(id: string): Promise<Linha | undefined> {
    return this.banco.um(`SELECT * FROM bloqueios WHERE id = ? AND clinica_id = ? AND deleted_at IS NULL`, [id, this.clinicaId]);
  }

  async buscar(id: string): Promise<Bloqueio> {
    const linha = await this.linha(id);
    if (!linha) throw new NaoEncontradoErro('Bloqueio não encontrado.');
    return this.paraEntidade(linha);
  }

  async exibir(id: string): Promise<Linha> {
    const linha = await this.linha(id);
    if (!linha) throw new NaoEncontradoErro('Bloqueio não encontrado.');
    return linha;
  }

  /** Lista os bloqueios; com `terminadosAntesDe`, esconde os que já acabaram. */
  listar(profissionalId: string | undefined, terminadosAntesDe: string | null): Promise<Linha[]> {
    let sql = `SELECT b.*, p.nome AS profissional_nome, l.nome AS local_nome
               FROM bloqueios b
               JOIN profissionais p ON p.id = b.profissional_id
               LEFT JOIN locais l ON l.id = b.local_id
               WHERE b.clinica_id = ? AND b.deleted_at IS NULL`;
    const parametros: unknown[] = [this.clinicaId];
    if (profissionalId && profissionalId !== 'todos') {
      sql += ' AND b.profissional_id = ?';
      parametros.push(profissionalId);
    }
    if (terminadosAntesDe) {
      sql += ' AND b.fim > ?';
      parametros.push(terminadosAntesDe);
    }
    sql += ' ORDER BY b.inicio';
    return this.banco.todos(sql, parametros);
  }

  /** Bloqueios do profissional que tocam a data, no local informado ou em todos os locais. */
  async doDia(profissionalId: string, localId: string, data: string): Promise<Bloqueio[]> {
    const linhas = await this.banco.todos(
      `SELECT * FROM bloqueios
       WHERE profissional_id = ? AND clinica_id = ? AND deleted_at IS NULL
         AND (local_id IS NULL OR local_id = ?)
         AND inicio < ? AND fim > ?`,
      [profissionalId, this.clinicaId, localId, `${data}T24:00:00`, `${data}T00:00:00`],
    );
    return linhas.map((l) => this.paraEntidade(l));
  }

  async inserir(b: Bloqueio, agora: string): Promise<void> {
    await this.banco.executar(
      `INSERT INTO bloqueios (id, clinica_id, profissional_id, local_id, inicio, fim, motivo, created_at) VALUES (${this.marcadores(8)})`,
      [b.id, this.clinicaId, b.profissionalId, b.localId, b.inicio, b.fim, b.motivo, agora],
    );
  }

  async salvar(b: Bloqueio): Promise<void> {
    await this.banco.executar(
      `UPDATE bloqueios SET profissional_id = ?, local_id = ?, inicio = ?, fim = ?, motivo = ? WHERE id = ? AND clinica_id = ?`,
      [b.profissionalId, b.localId, b.inicio, b.fim, b.motivo, b.id, this.clinicaId],
    );
  }

  async arquivar(id: string, agora: string): Promise<void> {
    await this.banco.executar(`UPDATE bloqueios SET deleted_at = ? WHERE id = ? AND clinica_id = ?`, [agora, id, this.clinicaId]);
  }
}
