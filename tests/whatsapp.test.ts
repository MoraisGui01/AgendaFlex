import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { before, describe, it } from 'node:test';
import request from 'supertest';
import { criarApi } from '../server/app.ts';
import { abrirBancoMemoria } from '../server/banco/conexao.ts';
import { criarEsquema } from '../server/banco/esquema.ts';
import { popularSeVazio } from '../server/banco/semente.ts';
import { MensagemConfirmacao } from '../server/dominio/MensagemConfirmacao.ts';
import { chaveTelefone, type ClienteWhatsapp, normalizarTelefone } from '../server/whatsapp/cliente.ts';

const interpretarResposta = MensagemConfirmacao.interpretarResposta;

// Integração com a WhatsApp Cloud API, com um cliente falso no lugar da Meta

const SEGREDO = 'segredo-do-app';
const VERIFICACAO = 'token-de-verificacao';

interface Enviada {
  tipo: 'template' | 'texto';
  telefone: string;
  conteudo: string[] | string;
  id: string;
}

const enviadas: Enviada[] = [];
let falharEnvio = false;

const whatsappFalso: ClienteWhatsapp = {
  ativo: true,
  config: {
    token: 't', phoneNumberId: '123', verifyToken: VERIFICACAO, appSecret: SEGREDO,
    template: 'confirmacao_agendamento', idioma: 'pt_BR', versao: 'v23.0',
  },
  async enviarTemplate(telefone, parametros) {
    if (falharEnvio) throw new Error('WhatsApp recusou o envio: número fora da lista de teste');
    const id = `wamid.saida.${enviadas.length + 1}`;
    enviadas.push({ tipo: 'template', telefone, conteudo: parametros, id });
    return { id };
  },
  async enviarTexto(telefone, texto) {
    const id = `wamid.saida.${enviadas.length + 1}`;
    enviadas.push({ tipo: 'texto', telefone, conteudo: texto, id });
    return { id };
  },
};

let app: ReturnType<typeof criarApi>;

function proximaQuinta(): string {
  const d = new Date();
  d.setDate(d.getDate() + ((4 - d.getDay() + 7) % 7 || 7));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const DIA = proximaQuinta();
const CONSULTA = { profissional_id: 'prof-diego', local_id: 'loc-centro-02', procedimento_id: 'proc-retorno', data: DIA };

async function agendar(cliente_id: string) {
  const livres = await request(app).get('/api/disponibilidade').query(CONSULTA).expect(200);
  const { profissional_id, local_id, procedimento_id } = CONSULTA;
  const r = await request(app)
    .post('/api/agendamentos')
    .send({ cliente_id, profissional_id, local_id, procedimento_id, data_hora_inicio: livres.body.slots[0].data_hora_inicio })
    .expect(201);
  return r.body as { id: string; whatsapp: { entrega: string; erro?: string } };
}

async function agendamento(id: string) {
  const lista = await request(app).get('/api/agendamentos').query({ data: DIA }).expect(200);
  return lista.body.find((a: { id: string }) => a.id === id);
}

async function mensagensDe(id: string) {
  const r = await request(app).get('/api/whatsapp/mensagens').expect(200);
  return r.body.filter((m: { agendamento_id: string }) => m.agendamento_id === id);
}

let entrada = 0;
function webhookMensagem(de: string, texto: string, citada?: string) {
  entrada += 1;
  return {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'waba',
      changes: [{
        field: 'messages',
        value: {
          messaging_product: 'whatsapp',
          messages: [{ from: de, id: `wamid.entrada.${entrada}`, timestamp: '1', type: 'text', text: { body: texto }, ...(citada ? { context: { id: citada } } : {}) }],
        },
      }],
    }],
  };
}

function webhookStatus(wamid: string, status: string) {
  return {
    object: 'whatsapp_business_account',
    entry: [{ id: 'waba', changes: [{ field: 'messages', value: { statuses: [{ id: wamid, status, timestamp: '1', recipient_id: 'x' }] } }] }],
  };
}

function postarWebhook(corpo: unknown, assinatura?: string) {
  const texto = JSON.stringify(corpo);
  const sig = assinatura ?? `sha256=${crypto.createHmac('sha256', SEGREDO).update(texto).digest('hex')}`;
  return request(app).post('/api/whatsapp/webhook').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sig).send(texto);
}

before(async () => {
  const banco = await abrirBancoMemoria();
  await criarEsquema(banco);
  await popularSeVazio(banco);
  app = criarApi(
    banco,
    (req, _res, next) => {
      req.usuario = { uid: 'teste', email: 'teste@exemplo.com', nome: 'Usuário de Teste' };
      next();
    },
    whatsappFalso,
  );
});

describe('Telefones e respostas', () => {
  it('normaliza telefones brasileiros', () => {
    assert.equal(normalizarTelefone('(62) 99812-4471'), '5562998124471');
    assert.equal(normalizarTelefone('+55 62 99812-4471'), '5562998124471');
    // A Meta pode devolver o celular sem o nono dígito
    assert.equal(chaveTelefone('556298124471'), chaveTelefone('(62) 99812-4471'));
  });

  it('entende as respostas do cliente', () => {
    assert.equal(interpretarResposta('1'), 'Confirmado');
    assert.equal(interpretarResposta(' Sim! '), 'Confirmado');
    assert.equal(interpretarResposta('Confirmar'), 'Confirmado');
    assert.equal(interpretarResposta('2'), 'Cancelado');
    assert.equal(interpretarResposta('Não'), 'Cancelado');
    assert.equal(interpretarResposta('qual o endereço?'), null);
  });
});

describe('WhatsApp Cloud API', () => {
  it('verifica o webhook com o token configurado', async () => {
    const ok = await request(app)
      .get('/api/whatsapp/webhook')
      .query({ 'hub.mode': 'subscribe', 'hub.verify_token': VERIFICACAO, 'hub.challenge': '12345' })
      .expect(200);
    assert.equal(ok.text, '12345');
    await request(app).get('/api/whatsapp/webhook').query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'errado', 'hub.challenge': '1' }).expect(403);
  });

  it('recusa chamadas sem assinatura válida', async () => {
    await postarWebhook(webhookMensagem('5562998124471', '2'), 'sha256=00').expect(401);
    await request(app).post('/api/whatsapp/webhook').set('Content-Type', 'application/json').send('{}').expect(401);
  });

  it('envia o template ao agendar e acompanha a entrega', async () => {
    const criado = await agendar('cli-01');
    assert.equal(criado.whatsapp.entrega, 'enviada');

    const envio = enviadas.at(-1)!;
    assert.equal(envio.tipo, 'template');
    assert.equal(envio.conteudo.length, 4);
    assert.equal((envio.conteudo as string[])[0], 'Mariana');

    await postarWebhook(webhookStatus(envio.id, 'delivered')).expect(200);
    await postarWebhook(webhookStatus(envio.id, 'read')).expect(200);
    // "sent" atrasado não volta o status
    await postarWebhook(webhookStatus(envio.id, 'sent')).expect(200);
    const [mensagem] = await mensagensDe(criado.id);
    assert.equal(mensagem.wamid, envio.id);
    assert.equal(mensagem.entrega, 'lida');
  });

  it('cancela pela resposta "2" à mensagem citada e ignora repetições', async () => {
    const criado = await agendar('cli-02');
    const pedido = enviadas.at(-1)!;

    const corpo = webhookMensagem('5562985441290', '2', pedido.id);
    await postarWebhook(corpo).expect(200);
    assert.equal((await agendamento(criado.id)).status, 'cancelado');
    assert.match(String(enviadas.at(-1)!.conteudo), /cancelado/);

    // A Meta reenviou o mesmo evento: nada muda
    const antes = enviadas.length;
    await postarWebhook(corpo).expect(200);
    assert.equal(enviadas.length, antes);
  });

  it('confirma pelo telefone mesmo sem o nono dígito', async () => {
    const cliente = await request(app)
      .post('/api/clientes')
      .send({ nome: 'Roberta Teste', whatsapp: '(62) 98888-1234', nascimento: '1990-01-01' })
      .expect(201);
    const criado = await agendar(cliente.body.id);

    await postarWebhook(webhookMensagem('556288881234', 'Sim')).expect(200);
    const ag = await agendamento(criado.id);
    assert.equal(ag.whatsapp_status, 'Confirmado');
    assert.equal(ag.status, 'agendado');
    assert.match(String(enviadas.at(-1)!.conteudo), /Presença confirmada/);
  });

  it('pede de novo quando não entende a resposta', async () => {
    const criado = await agendar('cli-04');
    const pedido = enviadas.at(-1)!;
    await postarWebhook(webhookMensagem('5562982336702', 'qual o endereço?', pedido.id)).expect(200);
    assert.equal((await agendamento(criado.id)).whatsapp_status, 'Aguardando Confirmação');
    assert.match(String(enviadas.at(-1)!.conteudo), /Não entendi/);
  });

  it('mantém o agendamento quando o envio falha', async () => {
    falharEnvio = true;
    try {
      const criado = await agendar('cli-05');
      assert.equal(criado.whatsapp.entrega, 'falhou');
      assert.match(criado.whatsapp.erro ?? '', /lista de teste/);
      assert.ok(await agendamento(criado.id));
      const [mensagem] = await mensagensDe(criado.id);
      assert.equal(mensagem.entrega, 'falhou');
    } finally {
      falharEnvio = false;
    }
  });

  it('reenvia o pedido pelo botão Lembrar', async () => {
    const criado = await agendar('cli-06');
    const antes = enviadas.length;
    const r = await request(app).post(`/api/whatsapp/lembrete/${criado.id}`).expect(200);
    assert.equal(r.body.entrega, 'enviada');
    assert.equal(enviadas.length, antes + 1);
  });
});
