import crypto from 'node:crypto';
import { Router } from 'express';
import {
  agendaDoProfissional,
  carregarRecursos,
  faixasOcupadas,
  garantirAgendaDoProfissional,
  garantirExpediente,
  garantirSemChoque,
} from '../agenda.ts';
import { operador, organizacaoDe, profissionalDe } from '../auth.ts';
import { auditar } from '../auditoria.ts';
import type { Banco, Linha } from '../banco/conexao.ts';
import { naoEncontrado, proibido, requisicaoInvalida, rota, validar } from '../http.ts';
import {
  calcularHorariosLivres,
  dataValida,
  MINUTOS_NO_DIA,
  montarDataHora,
  paraHora,
  paraMinutos,
  separarDataHora,
} from '../horarios.ts';
import { extraSchema, novoAgendamentoSchema, statusAgendamentoSchema } from '../validacao.ts';
import type { ClienteWhatsapp } from '../whatsapp/cliente.ts';
import { enviarPedidoConfirmacao } from '../whatsapp/fluxo.ts';

const CONSULTA_AGENDAMENTOS = `
  SELECT a.*,
         c.nome AS cliente_nome, c.whatsapp AS cliente_whatsapp,
         pr.nome AS profissional_nome, pr.especialidade AS profissional_especialidade,
         l.nome AS local_nome,
         p.nome AS procedimento_nome, p.duracao_min AS procedimento_duracao_min,
         p.valor AS procedimento_valor, p.orientacoes AS procedimento_orientacoes
  FROM agendamentos a
  JOIN clientes c ON c.id = a.cliente_id
  JOIN profissionais pr ON pr.id = a.profissional_id
  JOIN locais l ON l.id = a.local_id
  JOIN procedimentos p ON p.id = a.procedimento_id
  WHERE a.deleted_at IS NULL AND a.clinica_id = ?`;

function numeros(linha: Linha): Linha {
  return {
    ...linha,
    valor_total: Number(linha.valor_total),
    duracao_total_min: Number(linha.duracao_total_min),
    procedimento_valor: Number(linha.procedimento_valor),
    procedimento_duracao_min: Number(linha.procedimento_duracao_min),
  };
}

/** Junta os procedimentos extras de cada agendamento (uma consulta só). */
async function comExtras(banco: Banco, agendamentos: Linha[]): Promise<Linha[]> {
  if (agendamentos.length === 0) return [];
  const ids = agendamentos.map((a) => a.id);
  const extras = await banco.todos(
    `SELECT * FROM atendimento_procedimentos_extras WHERE agendamento_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at`,
    ids,
  );
  return agendamentos.map((a) => ({
    ...numeros(a),
    extras: extras
      .filter((e) => e.agendamento_id === a.id)
      .map((e) => ({ ...e, valor: Number(e.valor), duracao_min: Number(e.duracao_min) })),
  }));
}

export function rotasAgendamentos(banco: Banco, whatsapp: ClienteWhatsapp): Router {
  const router = Router();

  // Horários livres para um profissional + local + procedimento em uma data
  router.get(
    '/disponibilidade',
    rota(async (req, res) => {
      const { profissional_id, local_id, procedimento_id, data } = req.query as Record<string, string>;
      if (!profissional_id || !local_id || !procedimento_id || !dataValida(String(data ?? ''))) {
        throw requisicaoInvalida('Informe profissional_id, local_id, procedimento_id e uma data válida (AAAA-MM-DD).');
      }

      const { clinicaId } = organizacaoDe(req);
      let recursos;
      try {
        recursos = await carregarRecursos(banco, clinicaId, { profissional_id, local_id, procedimento_id });
      } catch (erro: any) {
        // Cadastro inativo ou sem vínculo: a tela mostra o motivo em vez de um erro
        return res.json({ slots: [], motivo: erro.message });
      }

      const duracao = recursos.procedimento.duracao_min;
      const ocupadas = await faixasOcupadas(banco, clinicaId, data, profissional_id, local_id);
      const { janelas, bloqueios } = await agendaDoProfissional(banco, clinicaId, profissional_id, local_id, data);
      const livres = calcularHorariosLivres(recursos.local.horario, data, duracao, [...ocupadas, ...bloqueios], janelas);

      let motivo: string | undefined;
      if (livres.length === 0) {
        motivo = janelas && janelas.length === 0
          ? 'O profissional não atende neste local nesse dia da semana.'
          : bloqueios.length > 0
            ? `Sem horários: o profissional tem bloqueio nesta data${bloqueios[0].motivo ? ` (${bloqueios[0].motivo})` : ''}.`
            : 'Nenhum horário livre nesta data.';
      }

      res.json({
        duracao_min: duracao,
        motivo,
        slots: livres.map((f) => ({
          hora_inicio: paraHora(f.inicio),
          hora_fim: paraHora(f.fim),
          data_hora_inicio: montarDataHora(data, f.inicio),
          data_hora_fim: montarDataHora(data, f.fim),
        })),
      });
    }),
  );

  router.get(
    '/agendamentos',
    rota(async (req, res) => {
      let sql = CONSULTA_AGENDAMENTOS;
      const org = organizacaoDe(req);
      const parametros: unknown[] = [org.clinicaId];
      const filtros = req.query as Record<string, string | undefined>;
      const { data, cliente_id, local_id } = filtros;
      // O profissional só enxerga a própria agenda, qualquer que seja o filtro pedido
      const profissional_id = org.papel === 'profissional' ? profissionalDe(req) : filtros.profissional_id;

      if (data) {
        sql += ' AND substr(a.data_hora_inicio, 1, 10) = ?';
        parametros.push(data);
      }
      if (cliente_id) {
        sql += ' AND a.cliente_id = ?';
        parametros.push(cliente_id);
      }
      if (profissional_id && profissional_id !== 'todos') {
        sql += ' AND a.profissional_id = ?';
        parametros.push(profissional_id);
      }
      if (local_id && local_id !== 'todos') {
        sql += ' AND a.local_id = ?';
        parametros.push(local_id);
      }
      sql += ' ORDER BY a.data_hora_inicio';

      res.json(await comExtras(banco, await banco.todos(sql, parametros)));
    }),
  );

  router.post(
    '/agendamentos',
    rota(async (req, res) => {
      const dados = validar(novoAgendamentoSchema, req.body);
      const inicioIso = dados.data_hora_inicio.length === 16 ? `${dados.data_hora_inicio}:00` : dados.data_hora_inicio;
      const { data, hora } = separarDataHora(inicioIso);
      const { clinicaId } = organizacaoDe(req);

      const criado = await banco.transacao(async (tx) => {
        const r = await carregarRecursos(tx, clinicaId, dados);
        const inicio = paraMinutos(hora);
        const fim = inicio + r.procedimento.duracao_min;
        garantirExpediente(r.local.horario, data, { inicio, fim });
        await garantirAgendaDoProfissional(tx, { ...dados, clinica_id: clinicaId }, data, { inicio, fim });

        const fimIso = montarDataHora(data, fim);
        await garantirSemChoque(tx, { ...dados, clinica_id: clinicaId, inicio: inicioIso, fim: fimIso });

        const id = crypto.randomUUID();
        const agora = new Date().toISOString();
        await tx.executar(
          `INSERT INTO agendamentos (id, clinica_id, cliente_id, profissional_id, local_id, procedimento_id,
             data_hora_inicio, data_hora_fim, status, whatsapp_status, origem, valor_total, duracao_total_min, observacoes, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'agendado', 'Aguardando Confirmação', ?, ?, ?, ?, ?)`,
          [
            id, clinicaId, dados.cliente_id, dados.profissional_id, dados.local_id, dados.procedimento_id,
            inicioIso, fimIso, dados.origem, r.procedimento.valor, r.procedimento.duracao_min, dados.observacoes, agora,
          ],
        );

        await auditar(tx, {
          clinica_id: clinicaId,
          usuario: operador(req),
          acao: 'CRIACAO_AGENDAMENTO',
          entidade: 'agendamentos',
          entidade_id: id,
          detalhes: { cliente: r.cliente.nome, procedimento: r.procedimento.nome, inicio: inicioIso, fim: fimIso },
        });

        return { ok: true, id, data_hora_inicio: inicioIso, data_hora_fim: fimIso };
      });

      // Pedido de confirmação pelo WhatsApp, depois de gravar: uma falha no envio não desfaz o agendamento
      const envio = await enviarPedidoConfirmacao(banco, whatsapp, criado.id, { clinicaId }).catch((erro: any) => ({
        entrega: 'falhou' as const,
        erro: String(erro?.message ?? erro),
      }));

      res.status(201).json({ ...criado, whatsapp: envio });
    }),
  );

  router.patch(
    '/agendamentos/:id/status',
    rota(async (req, res) => {
      const { status } = validar(statusAgendamentoSchema, req.body);
      const org = organizacaoDe(req);
      const { clinicaId } = org;
      // O profissional só registra presença (realizado) ou falta, e só nos próprios atendimentos
      const doProfissional = org.papel === 'profissional' ? profissionalDe(req) : null;
      if (doProfissional && status !== 'realizado' && status !== 'falta') {
        throw proibido('Você só pode registrar presença ou falta.');
      }

      await banco.transacao(async (tx) => {
        const atual = await tx.um(`SELECT * FROM agendamentos WHERE id = ? AND clinica_id = ? AND deleted_at IS NULL`, [
          req.params.id,
          clinicaId,
        ]);
        if (!atual || (doProfissional && atual.profissional_id !== doProfissional)) {
          throw naoEncontrado('Agendamento não encontrado.');
        }
        if (doProfissional && atual.status === 'cancelado') {
          throw requisicaoInvalida('Agendamento cancelado não recebe presença nem falta.');
        }

        // Reativar um cancelado só se o horário continuar livre
        if (atual.status === 'cancelado' && status !== 'cancelado') {
          await garantirSemChoque(
            tx,
            { ...(atual as any), inicio: atual.data_hora_inicio, fim: atual.data_hora_fim, ignorarId: atual.id },
            'O horário foi ocupado depois do cancelamento.',
          );
        }

        await tx.executar(`UPDATE agendamentos SET status = ? WHERE id = ?`, [status, atual.id]);
        await auditar(tx, {
          clinica_id: clinicaId,
          usuario: operador(req),
          acao: `STATUS_AGENDAMENTO_${status.toUpperCase()}`,
          entidade: 'agendamentos',
          entidade_id: atual.id,
          detalhes: { anterior: atual.status, novo: status },
        });
      });

      res.json({ ok: true, status });
    }),
  );

  // Procedimento adicional durante o atendimento: soma valor e estende a duração
  router.post(
    '/agendamentos/:id/extras',
    rota(async (req, res) => {
      const dados = validar(extraSchema, req.body);
      const { clinicaId } = organizacaoDe(req);

      const resultado = await banco.transacao(async (tx) => {
        const ag = await tx.um(`SELECT * FROM agendamentos WHERE id = ? AND clinica_id = ? AND deleted_at IS NULL`, [
          req.params.id,
          clinicaId,
        ]);
        if (!ag) throw naoEncontrado('Agendamento não encontrado.');
        if (ag.status === 'cancelado') throw requisicaoInvalida('Não é possível adicionar extras a um agendamento cancelado.');

        if (dados.procedimento_id) {
          const existe = await tx.um(`SELECT id FROM procedimentos WHERE id = ? AND clinica_id = ? AND deleted_at IS NULL`, [
            dados.procedimento_id,
            clinicaId,
          ]);
          if (!existe) throw naoEncontrado('Procedimento extra não existe no catálogo.');
        }

        const { data, hora } = separarDataHora(ag.data_hora_inicio);
        const novaDuracao = Number(ag.duracao_total_min) + dados.duracao_min;
        const novoFim = paraMinutos(hora) + novaDuracao;
        if (novoFim > MINUTOS_NO_DIA) throw requisicaoInvalida('A duração estendida ultrapassa o fim do dia.');
        const novoFimIso = montarDataHora(data, novoFim);

        await garantirSemChoque(
          tx,
          { clinica_id: clinicaId, profissional_id: ag.profissional_id, local_id: ag.local_id, inicio: ag.data_hora_inicio, fim: novoFimIso, ignorarId: ag.id },
          'O tempo extra invade o próximo horário reservado.',
        );

        const extra = {
          id: crypto.randomUUID(),
          agendamento_id: ag.id,
          procedimento_id: dados.procedimento_id ?? null,
          nome_procedimento: dados.nome_procedimento,
          duracao_min: dados.duracao_min,
          valor: dados.valor,
          adicionado_por: operador(req),
          created_at: new Date().toISOString(),
        };
        await tx.executar(
          `INSERT INTO atendimento_procedimentos_extras (id, agendamento_id, procedimento_id, nome_procedimento, duracao_min, valor, adicionado_por, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          Object.values(extra),
        );

        const novoValor = Number(ag.valor_total) + dados.valor;
        await tx.executar(`UPDATE agendamentos SET valor_total = ?, duracao_total_min = ?, data_hora_fim = ? WHERE id = ?`, [
          novoValor, novaDuracao, novoFimIso, ag.id,
        ]);

        await auditar(tx, {
          clinica_id: clinicaId,
          usuario: extra.adicionado_por,
          acao: 'PROCEDIMENTO_EXTRA_ADICIONADO',
          entidade: 'agendamentos',
          entidade_id: ag.id,
          detalhes: { procedimento: dados.nome_procedimento, valor: dados.valor, novo_valor_total: novoValor },
        });

        return { ok: true, extra, valor_total: novoValor, duracao_total_min: novaDuracao, data_hora_fim: novoFimIso };
      });

      res.status(201).json(resultado);
    }),
  );

  return router;
}
