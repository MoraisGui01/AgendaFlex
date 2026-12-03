import type { Banco, Linha } from './banco/conexao.ts';
import { conflito, naoEncontrado, requisicaoInvalida } from './http.ts';
import {
  dentroDeAlgumaJanela,
  diaDaSemana,
  type Faixa,
  type HorarioFuncionamento,
  MINUTOS_NO_DIA,
  paraMinutos,
  separarDataHora,
  seSobrepoem,
  validarExpediente,
} from './horarios.ts';

/**
 * Regras de agenda que dependem do banco: busca de cadastros ativos e
 * detecção de choque entre atendimentos do mesmo profissional ou do mesmo local.
 */

export interface Recursos {
  cliente: Linha;
  profissional: Linha;
  local: Linha & { horario: HorarioFuncionamento };
  procedimento: Linha;
}

async function ativo(banco: Banco, clinicaId: string, tabela: string, id: string, mensagem: string): Promise<Linha> {
  const linha = await banco.um(
    `SELECT * FROM ${tabela} WHERE id = ? AND clinica_id = ? AND deleted_at IS NULL AND status = 'ativo'`,
    [id, clinicaId],
  );
  if (!linha) throw naoEncontrado(mensagem);
  return linha;
}

export function procedimentosDoProfissional(profissional: Linha): string[] {
  return JSON.parse(String(profissional.procedimentos_vinculados || '[]'));
}

/** Profissional sem vínculos cadastrados atende qualquer procedimento. */
export function profissionalAtende(profissional: Linha, procedimentoId: string): boolean {
  const vinculados = procedimentosDoProfissional(profissional);
  return vinculados.length === 0 || vinculados.includes(procedimentoId);
}

/** Carrega os cadastros ativos da clínica; um id de outra organização dá 404, como se não existisse. */
export async function carregarRecursos(
  banco: Banco,
  clinicaId: string,
  ids: { cliente_id?: string; profissional_id: string; local_id: string; procedimento_id: string },
): Promise<Recursos> {
  const cliente = ids.cliente_id ? await ativo(banco, clinicaId, 'clientes', ids.cliente_id, 'Cliente não encontrado ou inativo.') : {};
  const profissional = await ativo(banco, clinicaId, 'profissionais', ids.profissional_id, 'Profissional não encontrado ou inativo.');
  const procedimento = await ativo(banco, clinicaId, 'procedimentos', ids.procedimento_id, 'Procedimento não encontrado ou inativo.');
  const local = await ativo(banco, clinicaId, 'locais', ids.local_id, 'Local não encontrado ou inativo.');

  if (!profissionalAtende(profissional, ids.procedimento_id)) {
    throw requisicaoInvalida('Este procedimento não está vinculado ao profissional selecionado.');
  }

  return {
    cliente,
    profissional,
    procedimento: { ...procedimento, duracao_min: Number(procedimento.duracao_min), valor: Number(procedimento.valor) },
    local: { ...local, horario: JSON.parse(String(local.horario_func)) },
  };
}

/** Faixas já ocupadas no dia pelo profissional ou pelo local (cancelados não contam). */
export async function faixasOcupadas(
  banco: Banco,
  clinicaId: string,
  data: string,
  profissionalId: string,
  localId: string,
  ignorarId?: string,
): Promise<Faixa[]> {
  const linhas = await banco.todos<{ data_hora_inicio: string; data_hora_fim: string }>(
    `SELECT data_hora_inicio, data_hora_fim FROM agendamentos
     WHERE clinica_id = ? AND deleted_at IS NULL AND status != 'cancelado'
       AND substr(data_hora_inicio, 1, 10) = ?
       AND (profissional_id = ? OR local_id = ?)
       AND id != ?`,
    [clinicaId, data, profissionalId, localId, ignorarId ?? ''],
  );
  return linhas.map((l) => ({
    inicio: paraMinutos(separarDataHora(l.data_hora_inicio).hora),
    fim: paraMinutos(separarDataHora(l.data_hora_fim).hora),
  }));
}

/** Lança 409 se o intervalo [inicio, fim) chocar com outro atendimento do profissional ou do local. */
export async function garantirSemChoque(
  banco: Banco,
  dados: { clinica_id: string; profissional_id: string; local_id: string; inicio: string; fim: string; ignorarId?: string },
  mensagemExtra = '',
): Promise<void> {
  const choque = await banco.um<{ profissional_id: string }>(
    `SELECT profissional_id FROM agendamentos
     WHERE clinica_id = ? AND deleted_at IS NULL AND status != 'cancelado'
       AND (profissional_id = ? OR local_id = ?)
       AND data_hora_inicio < ? AND data_hora_fim > ?
       AND id != ?`,
    [dados.clinica_id, dados.profissional_id, dados.local_id, dados.fim, dados.inicio, dados.ignorarId ?? ''],
  );
  if (choque) {
    const motivo =
      mensagemExtra ||
      (choque.profissional_id === dados.profissional_id
        ? 'O profissional já tem atendimento neste horário.'
        : 'O local já está reservado neste horário.');
    throw conflito(`Horário indisponível. ${motivo}`);
  }
}

/** Valida o expediente do local e lança 409 com o motivo, se houver. */
export function garantirExpediente(horario: HorarioFuncionamento, data: string, faixa: Faixa): void {
  const problema = validarExpediente(horario, data, faixa);
  if (problema) throw conflito(`Horário indisponível. ${problema}`);
}

// ---------------------------------------------------------------- RF04: disponibilidade e bloqueios

export interface AgendaDoProfissional {
  /** Faixas do dia em que o profissional atende naquele local. null = sem disponibilidade cadastrada (atende todo o expediente). */
  janelas: Faixa[] | null;
  /** Bloqueios que tocam o dia, recortados para ele. */
  bloqueios: (Faixa & { motivo: string })[];
}

/**
 * Disponibilidade e bloqueios do profissional em uma data.
 * Um profissional sem nenhuma disponibilidade cadastrada segue só o expediente do local
 * (assim os cadastros antigos continuam funcionando).
 */
export async function agendaDoProfissional(
  banco: Banco,
  clinicaId: string,
  profissionalId: string,
  localId: string,
  data: string,
): Promise<AgendaDoProfissional> {
  const disponibilidades = await banco.todos(
    `SELECT local_id, dias, hora_inicio, hora_fim FROM disponibilidades
     WHERE profissional_id = ? AND clinica_id = ? AND deleted_at IS NULL AND status = 'ativo'`,
    [profissionalId, clinicaId],
  );
  const semana = diaDaSemana(data);
  const janelas =
    disponibilidades.length === 0
      ? null
      : disponibilidades
          .filter((d) => d.local_id === localId && (JSON.parse(String(d.dias)) as number[]).includes(semana))
          .map((d) => ({ inicio: paraMinutos(d.hora_inicio), fim: paraMinutos(d.hora_fim) }));

  const linhas = await banco.todos(
    `SELECT inicio, fim, motivo FROM bloqueios
     WHERE profissional_id = ? AND clinica_id = ? AND deleted_at IS NULL
       AND (local_id IS NULL OR local_id = ?)
       AND inicio < ? AND fim > ?`,
    [profissionalId, clinicaId, localId, `${data}T24:00:00`, `${data}T00:00:00`],
  );
  const bloqueios = linhas.map((b) => ({
    inicio: String(b.inicio).slice(0, 10) < data ? 0 : paraMinutos(separarDataHora(b.inicio).hora),
    fim: String(b.fim).slice(0, 10) > data ? MINUTOS_NO_DIA : paraMinutos(separarDataHora(b.fim).hora),
    motivo: String(b.motivo ?? ''),
  }));

  return { janelas, bloqueios };
}

/** Lança 409 se o profissional não atende naquele horário ou está bloqueado (RF04). */
export async function garantirAgendaDoProfissional(
  banco: Banco,
  dados: { clinica_id: string; profissional_id: string; local_id: string },
  data: string,
  faixa: Faixa,
): Promise<void> {
  const { janelas, bloqueios } = await agendaDoProfissional(banco, dados.clinica_id, dados.profissional_id, dados.local_id, data);
  if (janelas && !dentroDeAlgumaJanela(faixa, janelas)) {
    throw conflito(
      janelas.length === 0
        ? 'Horário indisponível. O profissional não atende neste local neste dia da semana.'
        : 'Horário indisponível. Fora da disponibilidade do profissional neste local.',
    );
  }
  const bloqueio = bloqueios.find((b) => seSobrepoem(faixa, b));
  if (bloqueio) {
    throw conflito(`Horário indisponível. O profissional está bloqueado neste período${bloqueio.motivo ? ` (${bloqueio.motivo})` : ''}.`);
  }
}

/** "2026-11-26" -> "26/11/2026" */
export function dataBr(data: string): string {
  return data.split('-').reverse().join('/');
}
