// Supabase Edge Function (Deno): recebe as respostas do cliente pelo WhatsApp.
// O provedor (ex.: WhatsApp Business API) chama este endpoint quando o cliente responde
// "1" (confirmar) ou "2" (cancelar). A função atualiza o agendamento e registra a mensagem
// e a auditoria, como a rota /api/whatsapp/simular faz no servidor.
//
// Usa as mesmas tabelas que o servidor cria (server/banco/esquema.ts): ids e datas em texto,
// detalhes da auditoria como texto JSON.
//
// Segredos necessários (supabase secrets set ...):
//   WHATSAPP_WEBHOOK_SECRET   segredo compartilhado com o provedor
//   SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY já vêm preenchidos pelo Supabase

// @ts-ignore: import resolvido pelo Deno
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

declare const Deno: { env: { get(nome: string): string | undefined }; serve(fn: (req: Request) => Promise<Response>): void };

type Estado = 'Aguardando Confirmação' | 'Confirmado' | 'Cancelado';

interface Mensagem {
  agendamento_id: string;
  resposta: string;
}

const RESPOSTAS: Record<string, Estado> = { '1': 'Confirmado', '2': 'Cancelado' };

// Código do PostgreSQL para violação da restrição EXCLUDE (horário sobreposto)
const HORARIO_OCUPADO = '23P01';

const json = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } });

const dataBr = (iso: string) => iso.slice(0, 10).split('-').reverse().join('/');

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405);

  // O provedor assina as chamadas com um segredo compartilhado. Sem segredo configurado, nada entra.
  const segredo = Deno.env.get('WHATSAPP_WEBHOOK_SECRET');
  if (!segredo || req.headers.get('x-webhook-secret') !== segredo) {
    return json({ error: 'Assinatura inválida.' }, 401);
  }

  const { agendamento_id, resposta } = (await req.json().catch(() => ({}))) as Partial<Mensagem>;
  const estado = RESPOSTAS[String(resposta ?? '').trim()];
  if (!agendamento_id || !estado) return json({ error: 'Resposta não reconhecida.' }, 400);

  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  const { data: ag, error } = await supabase
    .from('agendamentos')
    .select('id, clinica_id, status, data_hora_inicio, clientes(whatsapp, nome), procedimentos(nome)')
    .eq('id', agendamento_id)
    .is('deleted_at', null)
    .single();
  if (error || !ag) return json({ error: 'Agendamento não encontrado.' }, 404);

  // Mesma regra do servidor: "2" cancela; "1" num cancelado tenta reativar
  let novoStatus = ag.status as string;
  if (estado === 'Cancelado') novoStatus = 'cancelado';
  else if (ag.status === 'cancelado') novoStatus = 'agendado';

  const { error: erroAtualizacao } = await supabase
    .from('agendamentos')
    .update({ whatsapp_status: estado, status: novoStatus })
    .eq('id', agendamento_id);
  if (erroAtualizacao) {
    // A restrição EXCLUDE do banco impede reativar um horário que já foi ocupado
    if (erroAtualizacao.code === HORARIO_OCUPADO) {
      return json({ error: 'O horário já foi ocupado por outro cliente.' }, 409);
    }
    return json({ error: 'Não foi possível atualizar o agendamento.' }, 500);
  }

  const cliente = ag.clientes as unknown as { whatsapp: string; nome: string };
  const procedimento = ag.procedimentos as unknown as { nome: string };
  const quando = `${dataBr(ag.data_hora_inicio)} às ${String(ag.data_hora_inicio).slice(11, 16)}`;
  const agora = new Date().toISOString();

  await supabase.from('whatsapp_mensagens').insert({
    id: crypto.randomUUID(),
    agendamento_id,
    telefone: cliente.whatsapp,
    estado,
    conteudo:
      estado === 'Confirmado'
        ? `✅ Presença confirmada para ${procedimento.nome} em ${quando}.`
        : '❌ Agendamento cancelado pelo cliente. O horário foi liberado na agenda.',
    direcao: 'recebida',
    created_at: agora,
  });
  await supabase.from('logs_auditoria').insert({
    id: crypto.randomUUID(),
    clinica_id: ag.clinica_id,
    usuario: 'WhatsApp (webhook)',
    acao: `WHATSAPP_${estado.toUpperCase()}`,
    entidade: 'agendamentos',
    entidade_id: agendamento_id,
    detalhes: JSON.stringify({ cliente: cliente.nome, novo_estado: estado }),
    created_at: agora,
  });

  return json({ ok: true, agendamento_id, whatsapp_status: estado, status: novoStatus });
});
