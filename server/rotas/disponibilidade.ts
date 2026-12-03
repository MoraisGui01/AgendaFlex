import crypto from 'node:crypto';
import { Router } from 'express';
import { operador, organizacaoDe } from '../auth.ts';
import { auditar } from '../auditoria.ts';
import type { Banco, Linha } from '../banco/conexao.ts';
import { conflito, naoEncontrado, rota, validar } from '../http.ts';
import { type HorarioFuncionamento, paraMinutos, seSobrepoem } from '../horarios.ts';
import { agoraNaClinica } from '../whatsapp/fluxo.ts';
import { bloqueioSchema, disponibilidadeSchema } from '../validacao.ts';

/**
 * RF04 — Gerenciar horários: disponibilidade semanal de cada profissional por local
 * e bloqueios de período (férias, congressos, folgas).
 * Tudo restrito à clínica da organização da requisição: id de outra organização dá 404.
 */

const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

async function ativo(banco: Banco, clinicaId: string, tabela: 'profissionais' | 'locais', id: string, mensagem: string): Promise<Linha> {
  const linha = await banco.um(
    `SELECT * FROM ${tabela} WHERE id = ? AND clinica_id = ? AND deleted_at IS NULL AND status = 'ativo'`,
    [id, clinicaId],
  );
  if (!linha) throw naoEncontrado(mensagem);
  return linha;
}

function deDisponibilidade(linha: Linha): Linha {
  return { ...linha, dias: JSON.parse(String(linha.dias || '[]')) };
}

/** Avisa (sem impedir) quando a disponibilidade sai do expediente do local: esses horários nunca ficarão livres. */
function avisoExpediente(local: Linha, d: { dias: number[]; hora_inicio: string; hora_fim: string }): string | undefined {
  const h = JSON.parse(String(local.horario_func)) as HorarioFuncionamento;
  const fechados = d.dias.filter((dia) => !h.dias.includes(dia)).map((dia) => DIAS[dia]);
  const avisos: string[] = [];
  if (fechados.length) avisos.push(`o local não abre ${fechados.join(', ')}`);
  if (paraMinutos(d.hora_inicio) < paraMinutos(h.abertura) || paraMinutos(d.hora_fim) > paraMinutos(h.fechamento)) {
    avisos.push(`o local funciona das ${h.abertura} às ${h.fechamento}`);
  }
  return avisos.length ? `Atenção: ${avisos.join(' e ')}. Fora disso não haverá horários livres.` : undefined;
}

/** Um profissional não pode estar disponível em dois lugares ao mesmo tempo. */
async function garantirSemSobreposicao(
  banco: Banco,
  clinicaId: string,
  d: { profissional_id: string; dias: number[]; hora_inicio: string; hora_fim: string },
  ignorarId = '',
): Promise<void> {
  const outras = await banco.todos(
    `SELECT d.*, l.nome AS local_nome FROM disponibilidades d JOIN locais l ON l.id = d.local_id
     WHERE d.profissional_id = ? AND d.clinica_id = ? AND d.deleted_at IS NULL AND d.status = 'ativo' AND d.id != ?`,
    [d.profissional_id, clinicaId, ignorarId],
  );
  const faixa = { inicio: paraMinutos(d.hora_inicio), fim: paraMinutos(d.hora_fim) };
  for (const outra of outras) {
    const diasEmComum = (JSON.parse(String(outra.dias)) as number[]).filter((dia) => d.dias.includes(dia));
    if (diasEmComum.length && seSobrepoem(faixa, { inicio: paraMinutos(outra.hora_inicio), fim: paraMinutos(outra.hora_fim) })) {
      throw conflito(
        `Conflita com outra disponibilidade do profissional: ${outra.local_nome}, ${diasEmComum.map((x) => DIAS[x]).join(', ')}, ` +
          `${outra.hora_inicio}–${outra.hora_fim}.`,
      );
    }
  }
}

/** Agendamentos ativos dentro do período bloqueado (a recepção precisa remarcá-los). */
async function agendamentosAfetados(banco: Banco, clinicaId: string, b: { profissional_id: string; local_id: string | null; inicio: string; fim: string }) {
  // Sem local = bloqueio em todos os locais (o filtro só entra quando há local, para o PostgreSQL não reclamar do tipo do nulo)
  const linha = await banco.um<{ total: number }>(
    `SELECT CAST(COUNT(*) AS INTEGER) AS total FROM agendamentos
     WHERE clinica_id = ? AND deleted_at IS NULL AND status = 'agendado' AND profissional_id = ?
       ${b.local_id ? 'AND local_id = ?' : ''}
       AND data_hora_inicio < ? AND data_hora_fim > ?`,
    [clinicaId, b.profissional_id, ...(b.local_id ? [b.local_id] : []), b.fim, b.inicio],
  );
  return Number(linha?.total ?? 0);
}

export function rotasDisponibilidade(banco: Banco): Router {
  const router = Router();

  // ------------------------------------------------------------ Disponibilidades

  const buscarDisponibilidade = async (clinicaId: string, id: string) => {
    const linha = await banco.um(`SELECT * FROM disponibilidades WHERE id = ? AND clinica_id = ? AND deleted_at IS NULL`, [id, clinicaId]);
    if (!linha) throw naoEncontrado('Disponibilidade não encontrada.');
    return deDisponibilidade(linha);
  };

  router.get(
    '/disponibilidades',
    rota(async (req, res) => {
      const { clinicaId } = organizacaoDe(req);
      const { profissional_id } = req.query as Record<string, string | undefined>;
      const filtro = profissional_id && profissional_id !== 'todos';
      const linhas = await banco.todos(
        `SELECT d.*, p.nome AS profissional_nome, l.nome AS local_nome
         FROM disponibilidades d
         JOIN profissionais p ON p.id = d.profissional_id
         JOIN locais l ON l.id = d.local_id
         WHERE d.clinica_id = ? AND d.deleted_at IS NULL ${filtro ? 'AND d.profissional_id = ?' : ''}
         ORDER BY p.nome, d.hora_inicio`,
        filtro ? [clinicaId, profissional_id] : [clinicaId],
      );
      res.json(linhas.map(deDisponibilidade));
    }),
  );

  router.post(
    '/disponibilidades',
    rota(async (req, res) => {
      const { clinicaId } = organizacaoDe(req);
      const d = validar(disponibilidadeSchema, req.body);
      const profissional = await ativo(banco, clinicaId, 'profissionais', d.profissional_id, 'Profissional não encontrado ou inativo.');
      const local = await ativo(banco, clinicaId, 'locais', d.local_id, 'Local não encontrado ou inativo.');
      const id = crypto.randomUUID();

      await banco.transacao(async (tx) => {
        if (d.status === 'ativo') await garantirSemSobreposicao(tx, clinicaId, d);
        await tx.executar(
          `INSERT INTO disponibilidades (id, clinica_id, profissional_id, local_id, dias, hora_inicio, hora_fim, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [id, clinicaId, d.profissional_id, d.local_id, JSON.stringify([...d.dias].sort()), d.hora_inicio, d.hora_fim, d.status, new Date().toISOString()],
        );
        await auditar(tx, {
          clinica_id: clinicaId,
          usuario: operador(req),
          acao: 'CRIACAO_DISPONIBILIDADE',
          entidade: 'disponibilidades',
          entidade_id: id,
          detalhes: { profissional: profissional.nome, local: local.nome, dias: d.dias, horario: `${d.hora_inicio}-${d.hora_fim}` },
        });
      });

      res.status(201).json({ ...(await buscarDisponibilidade(clinicaId, id)), aviso: avisoExpediente(local, d) });
    }),
  );

  router.put(
    '/disponibilidades/:id',
    rota(async (req, res) => {
      const { clinicaId } = organizacaoDe(req);
      const atual = await buscarDisponibilidade(clinicaId, req.params.id);
      // Aceita edição completa (modal) ou só { status } (ativar/inativar)
      const d = validar(disponibilidadeSchema, {
        profissional_id: atual.profissional_id,
        local_id: atual.local_id,
        dias: atual.dias,
        hora_inicio: atual.hora_inicio,
        hora_fim: atual.hora_fim,
        status: atual.status,
        ...req.body,
      });
      await ativo(banco, clinicaId, 'profissionais', d.profissional_id, 'Profissional não encontrado ou inativo.');
      const local = await ativo(banco, clinicaId, 'locais', d.local_id, 'Local não encontrado ou inativo.');

      await banco.transacao(async (tx) => {
        if (d.status === 'ativo') await garantirSemSobreposicao(tx, clinicaId, d, atual.id);
        await tx.executar(
          `UPDATE disponibilidades SET profissional_id = ?, local_id = ?, dias = ?, hora_inicio = ?, hora_fim = ?, status = ? WHERE id = ? AND clinica_id = ?`,
          [d.profissional_id, d.local_id, JSON.stringify([...d.dias].sort()), d.hora_inicio, d.hora_fim, d.status, atual.id, clinicaId],
        );
        await auditar(tx, {
          clinica_id: clinicaId,
          usuario: operador(req),
          acao: d.status !== atual.status ? `STATUS_DISPONIBILIDADE_${d.status.toUpperCase()}` : 'ATUALIZACAO_DISPONIBILIDADE',
          entidade: 'disponibilidades',
          entidade_id: atual.id,
          detalhes: { antes: { dias: atual.dias, horario: `${atual.hora_inicio}-${atual.hora_fim}` }, depois: { dias: d.dias, horario: `${d.hora_inicio}-${d.hora_fim}` } },
        });
      });

      res.json({ ...(await buscarDisponibilidade(clinicaId, atual.id)), aviso: avisoExpediente(local, d) });
    }),
  );

  router.delete(
    '/disponibilidades/:id',
    rota(async (req, res) => {
      const { clinicaId } = organizacaoDe(req);
      const atual = await buscarDisponibilidade(clinicaId, req.params.id);
      const agora = new Date().toISOString();
      await banco.transacao(async (tx) => {
        await tx.executar(`UPDATE disponibilidades SET deleted_at = ?, status = 'inativo' WHERE id = ? AND clinica_id = ?`, [agora, atual.id, clinicaId]);
        await auditar(tx, {
          clinica_id: clinicaId,
          usuario: operador(req),
          acao: 'SOFT_DELETE_DISPONIBILIDADE',
          entidade: 'disponibilidades',
          entidade_id: atual.id,
          detalhes: { deleted_at: agora },
        });
      });
      res.json({ ok: true, deleted_at: agora });
    }),
  );

  // ------------------------------------------------------------ Bloqueios

  const buscarBloqueio = async (clinicaId: string, id: string) => {
    const linha = await banco.um(`SELECT * FROM bloqueios WHERE id = ? AND clinica_id = ? AND deleted_at IS NULL`, [id, clinicaId]);
    if (!linha) throw naoEncontrado('Bloqueio não encontrado.');
    return linha;
  };

  router.get(
    '/bloqueios',
    rota(async (req, res) => {
      const { clinicaId } = organizacaoDe(req);
      const { profissional_id, periodo } = req.query as Record<string, string | undefined>;
      let sql = `SELECT b.*, p.nome AS profissional_nome, l.nome AS local_nome
                 FROM bloqueios b
                 JOIN profissionais p ON p.id = b.profissional_id
                 LEFT JOIN locais l ON l.id = b.local_id
                 WHERE b.clinica_id = ? AND b.deleted_at IS NULL`;
      const parametros: unknown[] = [clinicaId];
      if (profissional_id && profissional_id !== 'todos') {
        sql += ' AND b.profissional_id = ?';
        parametros.push(profissional_id);
      }
      // Por padrão só os bloqueios que ainda não terminaram
      if (periodo !== 'todos') {
        sql += ' AND b.fim > ?';
        parametros.push(agoraNaClinica());
      }
      sql += ' ORDER BY b.inicio';
      res.json(await banco.todos(sql, parametros));
    }),
  );

  router.post(
    '/bloqueios',
    rota(async (req, res) => {
      const { clinicaId } = organizacaoDe(req);
      const b = validar(bloqueioSchema, req.body);
      const profissional = await ativo(banco, clinicaId, 'profissionais', b.profissional_id, 'Profissional não encontrado ou inativo.');
      if (b.local_id) await ativo(banco, clinicaId, 'locais', b.local_id, 'Local não encontrado ou inativo.');
      const id = crypto.randomUUID();

      await banco.transacao(async (tx) => {
        await tx.executar(
          `INSERT INTO bloqueios (id, clinica_id, profissional_id, local_id, inicio, fim, motivo, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [id, clinicaId, b.profissional_id, b.local_id, b.inicio, b.fim, b.motivo, new Date().toISOString()],
        );
        await auditar(tx, {
          clinica_id: clinicaId,
          usuario: operador(req),
          acao: 'CRIACAO_BLOQUEIO',
          entidade: 'bloqueios',
          entidade_id: id,
          detalhes: { profissional: profissional.nome, inicio: b.inicio, fim: b.fim, motivo: b.motivo },
        });
      });

      res.status(201).json({ ...(await buscarBloqueio(clinicaId, id)), agendamentos_afetados: await agendamentosAfetados(banco, clinicaId, b) });
    }),
  );

  router.put(
    '/bloqueios/:id',
    rota(async (req, res) => {
      const { clinicaId } = organizacaoDe(req);
      const atual = await buscarBloqueio(clinicaId, req.params.id);
      const b = validar(bloqueioSchema, req.body);
      await ativo(banco, clinicaId, 'profissionais', b.profissional_id, 'Profissional não encontrado ou inativo.');
      if (b.local_id) await ativo(banco, clinicaId, 'locais', b.local_id, 'Local não encontrado ou inativo.');

      await banco.transacao(async (tx) => {
        await tx.executar(
          `UPDATE bloqueios SET profissional_id = ?, local_id = ?, inicio = ?, fim = ?, motivo = ? WHERE id = ? AND clinica_id = ?`,
          [b.profissional_id, b.local_id, b.inicio, b.fim, b.motivo, atual.id, clinicaId],
        );
        await auditar(tx, {
          clinica_id: clinicaId,
          usuario: operador(req),
          acao: 'ATUALIZACAO_BLOQUEIO',
          entidade: 'bloqueios',
          entidade_id: atual.id,
          detalhes: { antes: { inicio: atual.inicio, fim: atual.fim }, depois: { inicio: b.inicio, fim: b.fim }, motivo: b.motivo },
        });
      });

      res.json({ ...(await buscarBloqueio(clinicaId, atual.id)), agendamentos_afetados: await agendamentosAfetados(banco, clinicaId, b) });
    }),
  );

  router.delete(
    '/bloqueios/:id',
    rota(async (req, res) => {
      const { clinicaId } = organizacaoDe(req);
      const atual = await buscarBloqueio(clinicaId, req.params.id);
      const agora = new Date().toISOString();
      await banco.transacao(async (tx) => {
        await tx.executar(`UPDATE bloqueios SET deleted_at = ? WHERE id = ? AND clinica_id = ?`, [agora, atual.id, clinicaId]);
        await auditar(tx, {
          clinica_id: clinicaId,
          usuario: operador(req),
          acao: 'SOFT_DELETE_BLOQUEIO',
          entidade: 'bloqueios',
          entidade_id: atual.id,
          detalhes: { inicio: atual.inicio, fim: atual.fim, deleted_at: agora },
        });
      });
      res.json({ ok: true, deleted_at: agora });
    }),
  );

  return router;
}
