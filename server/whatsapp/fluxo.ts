import crypto from 'node:crypto';
import { dataBr, garantirSemChoque } from '../agenda.ts';
import { auditar } from '../auditoria.ts';
import type { Banco, Linha } from '../banco/conexao.ts';
import { ErroHttp, naoEncontrado, requisicaoInvalida } from '../http.ts';
import { separarDataHora } from '../horarios.ts';
import { chaveTelefone, type ClienteWhatsapp } from './cliente.ts';

/**
 * Regras da confirmação pelo WhatsApp, usadas pela simulação (painel) e pelo webhook real.
 */

export type EstadoWhatsapp = 'Aguardando Confirmação' | 'Confirmado' | 'Cancelado';
export type Entrega = 'simulada' | 'enviada' | 'entregue' | 'lida' | 'falhou';

const AGENDAMENTO_COM_DADOS = `
  SELECT a.*, c.nome AS cliente_nome, c.whatsapp AS cliente_whatsapp, p.nome AS procedimento_nome
  FROM agendamentos a
  JOIN clientes c ON c.id = a.cliente_id
  JOIN procedimentos p ON p.id = a.procedimento_id
  WHERE a.id = ? AND a.deleted_at IS NULL`;

/**
 * Agendamento com os dados do cliente e do procedimento.
 * As rotas do painel passam a clínica da organização (id de outra organização = não encontrado);
 * o webhook da Meta não tem organização e busca em todas.
 */
export function carregarAgendamento(banco: Banco, id: string, clinicaId?: string): Promise<Linha | undefined> {
  if (clinicaId) return banco.um(`${AGENDAMENTO_COM_DADOS} AND a.clinica_id = ?`, [id, clinicaId]);
  return banco.um(AGENDAMENTO_COM_DADOS, [id]);
}

/** Data e hora atuais no fuso da clínica, no mesmo formato gravado nos agendamentos. */
export function agoraNaClinica(): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).format(new Date()).replace(' ', 'T');
}

function detalhes(ag: Linha) {
  const { data, hora } = separarDataHora(ag.data_hora_inicio);
  return { nome: String(ag.cliente_nome).split(' ')[0], procedimento: String(ag.procedimento_nome), data: dataBr(data), hora };
}

/** Parâmetros do template, na ordem {{1}} nome, {{2}} procedimento, {{3}} data, {{4}} hora. */
export function parametrosDoTemplate(ag: Linha): string[] {
  const d = detalhes(ag);
  return [d.nome, d.procedimento, d.data, d.hora];
}

export function textoPedido(ag: Linha, lembrete = false): string {
  const d = detalhes(ag);
  if (lembrete) return `🔔 Lembrete: ${d.nome}, confirme seu horário de ${d.procedimento} em ${d.data} às ${d.hora}. Responda 1 para confirmar ou 2 para cancelar.`;
  return `Olá, ${d.nome}! Seu horário de ${d.procedimento} ficou para ${d.data} às ${d.hora}. Responda 1 para confirmar ou 2 para cancelar.`;
}

export function textoRetorno(estado: EstadoWhatsapp, ag: Linha): string {
  const d = detalhes(ag);
  if (estado === 'Confirmado') return `✅ Presença confirmada para ${d.procedimento} em ${d.data} às ${d.hora}.`;
  if (estado === 'Cancelado') return '❌ Agendamento cancelado. O horário foi liberado na agenda.';
  return textoPedido(ag, true);
}

/** Entende a resposta do cliente: "1", "sim", "confirmar"... ou "2", "não", "cancelar"... */
export function interpretarResposta(texto: string): 'Confirmado' | 'Cancelado' | null {
  const t = texto
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]/g, '')
    .trim();
  if (['1', 'sim', 's', 'confirmar', 'confirmo', 'confirmado', 'confirma', 'ok'].includes(t)) return 'Confirmado';
  if (['2', 'nao', 'n', 'cancelar', 'cancelo', 'cancela', 'cancelado', 'desmarcar'].includes(t)) return 'Cancelado';
  return null;
}

interface NovaMensagem {
  agendamento_id: string;
  telefone: string;
  estado: EstadoWhatsapp;
  conteudo: string;
  direcao: 'enviada' | 'recebida';
  wamid?: string | null;
  entrega?: Entrega | null;
  erro?: string | null;
}

export async function registrarMensagem(banco: Banco, m: NovaMensagem): Promise<void> {
  await banco.executar(
    `INSERT INTO whatsapp_mensagens (id, agendamento_id, telefone, estado, conteudo, direcao, wamid, entrega, erro, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(), m.agendamento_id, m.telefone, m.estado, m.conteudo, m.direcao,
      m.wamid ?? null, m.entrega ?? null, m.erro ?? null, new Date().toISOString(),
    ],
  );
}

export interface ResultadoEnvio {
  entrega: Entrega;
  erro?: string;
}

/**
 * Manda uma mensagem ao cliente e registra no histórico.
 * Com a API configurada envia de verdade; sem ela, só registra (modo simulado).
 * Fica fora de transação: a chamada à Meta não deve travar o banco.
 */
async function enviarERegistrar(
  banco: Banco,
  whatsapp: ClienteWhatsapp,
  ag: Linha,
  estado: EstadoWhatsapp,
  conteudo: string,
  usarTemplate: boolean,
): Promise<ResultadoEnvio> {
  let entrega: Entrega = 'simulada';
  let wamid: string | null = null;
  let erro: string | undefined;

  if (whatsapp.ativo) {
    try {
      const r = usarTemplate && whatsapp.config.template
        ? await whatsapp.enviarTemplate(ag.cliente_whatsapp, parametrosDoTemplate(ag))
        : await whatsapp.enviarTexto(ag.cliente_whatsapp, conteudo);
      wamid = r.id;
      entrega = 'enviada';
    } catch (e: any) {
      entrega = 'falhou';
      erro = String(e?.message ?? e).slice(0, 500);
      console.warn(`[AgendaFlex] WhatsApp: ${erro}`);
    }
  }

  await banco.transacao((tx) =>
    registrarMensagem(tx, {
      agendamento_id: ag.id, telefone: ag.cliente_whatsapp, estado, conteudo, direcao: 'enviada', wamid, entrega, erro,
    }),
  );
  return erro ? { entrega, erro } : { entrega };
}

/** Pedido de confirmação (ao agendar) ou lembrete (botão do painel). Usa o template aprovado. */
export async function enviarPedidoConfirmacao(
  banco: Banco,
  whatsapp: ClienteWhatsapp,
  agendamentoId: string,
  opcoes: { clinicaId: string; lembrete?: boolean },
): Promise<ResultadoEnvio> {
  const { clinicaId, lembrete = false } = opcoes;
  const ag = await carregarAgendamento(banco, agendamentoId, clinicaId);
  if (!ag) throw naoEncontrado('Agendamento não encontrado.');
  return enviarERegistrar(banco, whatsapp, ag, 'Aguardando Confirmação', textoPedido(ag, lembrete), true);
}

/**
 * Aplica a resposta do cliente ao agendamento (dentro de uma transação).
 * Cancelar libera o horário; responder de novo num cancelado tenta reativar, se o horário ainda estiver livre.
 */
export async function aplicarResposta(tx: Banco, ag: Linha, estado: EstadoWhatsapp): Promise<string> {
  if (ag.status === 'realizado' || ag.status === 'falta') {
    throw requisicaoInvalida('Este atendimento já foi encerrado.');
  }

  let novoStatus = ag.status;
  if (estado === 'Cancelado') novoStatus = 'cancelado';
  else if (ag.status === 'cancelado') novoStatus = 'agendado';

  if (ag.status === 'cancelado' && novoStatus === 'agendado') {
    await garantirSemChoque(
      tx,
      {
        clinica_id: ag.clinica_id, profissional_id: ag.profissional_id, local_id: ag.local_id,
        inicio: ag.data_hora_inicio, fim: ag.data_hora_fim, ignorarId: ag.id,
      },
      'O horário já foi ocupado por outro cliente.',
    );
  }

  await tx.executar(`UPDATE agendamentos SET whatsapp_status = ?, status = ? WHERE id = ?`, [estado, novoStatus, ag.id]);
  return novoStatus;
}

// ---------------------------------------------------------------------------------------------
// Webhook da Meta
// ---------------------------------------------------------------------------------------------

/** Agendamento a que a mensagem se refere: pela mensagem citada ou pelo próximo pendente do telefone. */
async function localizarAgendamento(banco: Banco, telefone: string, citadaId?: string): Promise<Linha | undefined> {
  if (citadaId) {
    const citada = await banco.um(`SELECT agendamento_id FROM whatsapp_mensagens WHERE wamid = ?`, [citadaId]);
    if (citada) return carregarAgendamento(banco, citada.agendamento_id);
  }

  const chave = chaveTelefone(telefone);
  const clientes = await banco.todos(`SELECT id, whatsapp FROM clientes WHERE deleted_at IS NULL`);
  const ids = clientes.filter((c) => chaveTelefone(c.whatsapp) === chave).map((c) => c.id);
  if (ids.length === 0) return undefined;

  const proximo = await banco.um(
    `SELECT id FROM agendamentos
     WHERE deleted_at IS NULL AND status = 'agendado' AND whatsapp_status = 'Aguardando Confirmação'
       AND data_hora_inicio >= ? AND cliente_id IN (${ids.map(() => '?').join(',')})
     ORDER BY data_hora_inicio LIMIT 1`,
    [agoraNaClinica(), ...ids],
  );
  return proximo ? carregarAgendamento(banco, proximo.id) : undefined;
}

function textoDaMensagem(msg: any): string {
  return String(
    msg?.text?.body ??
      msg?.button?.text ??
      msg?.button?.payload ??
      msg?.interactive?.button_reply?.title ??
      msg?.interactive?.button_reply?.id ??
      '',
  );
}

async function processarMensagem(banco: Banco, whatsapp: ClienteWhatsapp, msg: any): Promise<void> {
  const telefone = String(msg?.from ?? '');
  const wamid = String(msg?.id ?? '');
  if (!telefone || !wamid) return;

  // A Meta reenvia o mesmo evento se não receber 200 a tempo: ignora repetidos
  if (await banco.um(`SELECT id FROM whatsapp_mensagens WHERE wamid = ?`, [wamid])) return;

  const ag = await localizarAgendamento(banco, telefone, msg?.context?.id);
  if (!ag) {
    console.info(`[AgendaFlex] WhatsApp: mensagem de ${telefone} sem agendamento pendente; ignorada.`);
    return;
  }

  const texto = textoDaMensagem(msg) || `[${msg?.type ?? 'mensagem'}]`;
  const estado = interpretarResposta(texto);

  let retorno: { estado: EstadoWhatsapp; texto: string };
  await banco.transacao(async (tx) => {
    await registrarMensagem(tx, {
      agendamento_id: ag.id, telefone: ag.cliente_whatsapp, estado: estado ?? ag.whatsapp_status,
      conteudo: texto.slice(0, 1000), direcao: 'recebida', wamid,
    });
  });

  if (!estado) {
    retorno = { estado: ag.whatsapp_status, texto: `Não entendi sua resposta. ${textoPedido(ag).replace(/^Olá, [^!]+! /, '')}` };
  } else {
    try {
      await banco.transacao(async (tx) => {
        const atual = await carregarAgendamento(tx, ag.id);
        if (!atual) throw naoEncontrado('Agendamento não encontrado.');
        const novoStatus = await aplicarResposta(tx, atual, estado);
        await auditar(tx, {
          clinica_id: ag.clinica_id,
          usuario: 'WhatsApp (cliente)',
          acao: `WHATSAPP_${estado.toUpperCase()}`,
          entidade: 'agendamentos',
          entidade_id: ag.id,
          detalhes: { cliente: ag.cliente_nome, novo_estado: estado, status: novoStatus },
        });
      });
      retorno = { estado, texto: textoRetorno(estado, ag) };
    } catch (e) {
      if (!(e instanceof ErroHttp)) throw e;
      retorno = { estado: ag.whatsapp_status, texto: `Não foi possível atualizar seu agendamento: ${e.message} Entre em contato com a clínica.` };
    }
  }

  // Resposta automática: o cliente acabou de escrever, então a janela de 24 h permite texto livre
  await enviarERegistrar(banco, whatsapp, ag, retorno.estado, retorno.texto, false);
}

const ORDEM_ENTREGA: Record<string, number> = { enviada: 1, entregue: 2, lida: 3 };
const STATUS_META: Record<string, Entrega> = { sent: 'enviada', delivered: 'entregue', read: 'lida', failed: 'falhou' };

async function processarStatus(banco: Banco, st: any): Promise<void> {
  const entrega = STATUS_META[st?.status];
  if (!entrega || !st?.id) return;
  await banco.transacao(async (tx) => {
    const atual = await tx.um(`SELECT entrega FROM whatsapp_mensagens WHERE wamid = ?`, [st.id]);
    if (!atual) return;
    // Os avisos podem chegar fora de ordem: "entregue" depois de "lida" não volta o status
    if (entrega !== 'falhou' && (ORDEM_ENTREGA[atual.entrega] ?? 0) >= ORDEM_ENTREGA[entrega]) return;
    const erro = entrega === 'falhou'
      ? String(st?.errors?.[0]?.error_data?.details || st?.errors?.[0]?.message || st?.errors?.[0]?.title || 'Falha na entrega.').slice(0, 500)
      : null;
    await tx.executar(`UPDATE whatsapp_mensagens SET entrega = ?, erro = ? WHERE wamid = ?`, [entrega, erro, st.id]);
  });
}

/** Trata um POST do webhook: respostas dos clientes e avisos de entrega/leitura. */
export async function processarWebhook(banco: Banco, whatsapp: ClienteWhatsapp, corpo: any): Promise<void> {
  if (corpo?.object !== 'whatsapp_business_account') return;
  for (const entrada of corpo.entry ?? []) {
    for (const mudanca of entrada.changes ?? []) {
      if (mudanca.field !== 'messages') continue;
      const valor = mudanca.value ?? {};
      for (const st of valor.statuses ?? []) {
        await processarStatus(banco, st).catch((e) => console.error('[AgendaFlex] WhatsApp status:', e));
      }
      for (const msg of valor.messages ?? []) {
        await processarMensagem(banco, whatsapp, msg).catch((e) => console.error('[AgendaFlex] WhatsApp mensagem:', e));
      }
    }
  }
}
