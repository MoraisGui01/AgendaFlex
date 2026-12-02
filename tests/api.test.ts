import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import { criarApi } from '../server/app.ts';
import { abrirBanco, abrirBancoMemoria, type Banco, paraParametrosPostgres } from '../server/banco/conexao.ts';
import { criarEsquema, TABELAS } from '../server/banco/esquema.ts';
import { popularSeVazio } from '../server/banco/semente.ts';
import { configDoAmbiente, criarClienteWhatsapp } from '../server/whatsapp/cliente.ts';

/**
 * Testes da API com um usuário fixo no lugar do login Google.
 * - Padrão: SQLite em memória.
 * - Com TEST_SUPABASE_DB_URL: roda os mesmos testes num PostgreSQL/Supabase.
 *   ATENÇÃO: as tabelas do AgendaFlex nesse banco são APAGADAS antes dos testes. Use um banco descartável.
 *   Ex.: TEST_SUPABASE_DB_URL=postgresql://postgres:senha@localhost:5432/postgres npm run test:supabase
 */
const URL_TESTE = process.env.TEST_SUPABASE_DB_URL?.trim();

let app: ReturnType<typeof criarApi>;
let banco: Banco;

// Próxima quinta-feira (dia útil em que todos os locais abrem)
function proximaQuinta(): string {
  const d = new Date();
  d.setDate(d.getDate() + ((4 - d.getDay() + 7) % 7 || 7));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const DIA = proximaQuinta();

before(async () => {
  banco = URL_TESTE ? await abrirBanco(URL_TESTE) : await abrirBancoMemoria();
  if (URL_TESTE) {
    await banco.script(`DROP TABLE IF EXISTS ${TABELAS.join(', ')} CASCADE`);
  }
  await criarEsquema(banco);
  await popularSeVazio(banco);
  // WhatsApp sem credenciais (modo simulado), mesmo que o .env local tenha as variáveis
  const whatsappSimulado = criarClienteWhatsapp(configDoAmbiente({}));
  app = criarApi(
    banco,
    (req, _res, next) => {
      req.usuario = { uid: 'teste', email: 'teste@exemplo.com', nome: 'Usuário de Teste' };
      next();
    },
    whatsappSimulado,
  );
});

after(async () => {
  await banco.fechar();
});

describe(`API do AgendaFlex (${URL_TESTE ? 'Supabase/PostgreSQL' : 'SQLite'})`, () => {
  it('converte parâmetros para o PostgreSQL ignorando textos', () => {
    assert.equal(paraParametrosPostgres("SELECT * FROM t WHERE a = ? AND b = '?' AND c = ?"), "SELECT * FROM t WHERE a = $1 AND b = '?' AND c = $2");
  });

  it('cria, edita e arquiva um procedimento', async () => {
    const criado = await request(app).post('/api/procedimentos').send({ nome: 'Avaliação Postural', duracao_min: 40, valor: 200 }).expect(201);
    assert.equal(criado.body.status, 'ativo');

    // Editar só o valor não pode reativar nem mudar outros campos
    await request(app).put(`/api/procedimentos/${criado.body.id}`).send({ status: 'inativo' }).expect(200);
    const editado = await request(app).put(`/api/procedimentos/${criado.body.id}`).send({ valor: 250 }).expect(200);
    assert.equal(editado.body.valor, 250);
    assert.equal(editado.body.status, 'inativo');
    assert.equal(editado.body.duracao_min, 40);

    await request(app).delete(`/api/procedimentos/${criado.body.id}`).expect(200);
    const lista = await request(app).get('/api/procedimentos').expect(200);
    assert.ok(!lista.body.some((p: { id: string }) => p.id === criado.body.id));
  });

  it('filtra e busca cadastros no banco', async () => {
    const criado = await request(app).post('/api/clientes').send({ nome: 'ÁLVARO Ítalo Busca', whatsapp: '(62) 98888-1234', nascimento: '1980-05-05' }).expect(201);

    // Maiúsculas acentuadas: a busca ignora caixa nos dois bancos
    const porNome = await request(app).get('/api/clientes').query({ search: 'álvaro ítalo' }).expect(200);
    assert.deepEqual(porNome.body.map((c: { id: string }) => c.id), [criado.body.id]);

    // Outro campo de busca (WhatsApp)
    const porTelefone = await request(app).get('/api/clientes').query({ search: '98888-1234' }).expect(200);
    assert.deepEqual(porTelefone.body.map((c: { id: string }) => c.id), [criado.body.id]);

    // % e _ são texto, não curinga
    const curinga = await request(app).get('/api/clientes').query({ search: '%' }).expect(200);
    assert.equal(curinga.body.length, 0);
    const sublinhado = await request(app).get('/api/clientes').query({ search: '_' }).expect(200);
    assert.equal(sublinhado.body.length, 0);

    // Filtro de status combinado com a busca
    await request(app).put(`/api/clientes/${criado.body.id}`).send({ status: 'inativo' }).expect(200);
    const ativos = await request(app).get('/api/clientes').query({ search: 'álvaro', status: 'ativo' }).expect(200);
    assert.equal(ativos.body.length, 0);
    const inativos = await request(app).get('/api/clientes').query({ search: 'álvaro', status: 'inativo' }).expect(200);
    assert.equal(inativos.body.length, 1);
    assert.equal(inativos.body[0].lgpd_consentimento, true);

    // Sem filtros: todos os não arquivados, mais novos primeiro
    const todos = await request(app).get('/api/clientes').expect(200);
    assert.equal(todos.body[0].id, criado.body.id);
    assert.ok(todos.body.length > 1);
  });

  it('valida os dados enviados', async () => {
    const resposta = await request(app).post('/api/clientes').send({ nome: 'A', whatsapp: '1', nascimento: '2026-02-30' }).expect(400);
    assert.ok(resposta.body.error);
  });

  it('oferece horários livres e impede choque de horário', async () => {
    const consulta = { profissional_id: 'prof-diego', local_id: 'loc-centro-02', procedimento_id: 'proc-retorno', data: DIA };
    const livres = await request(app).get('/api/disponibilidade').query(consulta).expect(200);
    assert.ok(livres.body.slots.length > 0);
    const primeiro = livres.body.slots.at(-1).data_hora_inicio;

    const novo = { cliente_id: 'cli-01', profissional_id: 'prof-diego', local_id: 'loc-centro-02', procedimento_id: 'proc-retorno', data_hora_inicio: primeiro };
    await request(app).post('/api/agendamentos').send(novo).expect(201);

    // Mesmo profissional no mesmo horário, outro local
    const choque = await request(app).post('/api/agendamentos').send({ ...novo, cliente_id: 'cli-02', local_id: 'loc-centro-01' }).expect(409);
    assert.match(choque.body.error, /profissional/);

    const depois = await request(app).get('/api/disponibilidade').query(consulta).expect(200);
    assert.ok(!depois.body.slots.some((s: { data_hora_inicio: string }) => s.data_hora_inicio === primeiro));
  });

  it('recusa horário fora do expediente e procedimento não vinculado', async () => {
    const base = { cliente_id: 'cli-03', profissional_id: 'prof-diego', local_id: 'loc-centro-02', procedimento_id: 'proc-retorno' };
    const cedo = await request(app).post('/api/agendamentos').send({ ...base, data_hora_inicio: `${DIA}T07:00` }).expect(409);
    assert.match(cedo.body.error, /expediente/);

    await request(app)
      .post('/api/agendamentos')
      .send({ ...base, profissional_id: 'prof-carla', procedimento_id: 'proc-laser', data_hora_inicio: `${DIA}T09:00` })
      .expect(400);
  });

  it('soma procedimento extra ao valor e à duração', async () => {
    const criado = await request(app)
      .post('/api/agendamentos')
      .send({ cliente_id: 'cli-04', profissional_id: 'prof-diego', local_id: 'loc-centro-01', procedimento_id: 'proc-curativo', data_hora_inicio: `${DIA}T17:00` })
      .expect(201);
    const extra = await request(app)
      .post(`/api/agendamentos/${criado.body.id}/extras`)
      .send({ nome_procedimento: 'Curativo adicional', duracao_min: 15, valor: 60 })
      .expect(201);
    assert.equal(extra.body.duracao_total_min, 45);
    assert.equal(extra.body.data_hora_fim, `${DIA}T17:45:00`);

    await request(app).patch(`/api/agendamentos/${criado.body.id}/status`).send({ status: 'realizado' }).expect(200);
  });

  it('cancelamento pelo WhatsApp libera o horário', async () => {
    const lista = await request(app).get('/api/agendamentos').query({ data: DIA }).expect(200);
    const alvo = lista.body.find((a: { status: string }) => a.status === 'agendado');
    const resposta = await request(app).post('/api/whatsapp/simular').send({ agendamento_id: alvo.id, novo_estado: 'Cancelado' }).expect(200);
    assert.equal(resposta.body.status, 'cancelado');
  });

  it('gera relatório e registra auditoria', async () => {
    const relatorio = await request(app).get('/api/relatorios').query({ from: '2000-01-01', to: '2099-12-31' }).expect(200);
    assert.ok(relatorio.body.resumo.total_agendamentos > 0);
    const logs = await request(app).get('/api/logs-auditoria').expect(200);
    assert.ok(logs.body.some((l: { acao: string }) => l.acao === 'CRIACAO_AGENDAMENTO'));
  });

  it('inscreve na lista de espera e muda o status com auditoria', async () => {
    const pedido = { cliente_id: 'cli-07', profissional_id: 'prof-ana', procedimento_id: 'proc-laser', local_id: 'loc-centro-proc', data_desejada: DIA };
    const criado = await request(app).post('/api/lista-espera').send(pedido).expect(201);
    assert.equal(criado.body.status, 'aguardando');

    await request(app).patch(`/api/lista-espera/${criado.body.id}/status`).send({ status: 'atendido' }).expect(200);
    const atendidos = await request(app).get('/api/lista-espera').query({ status: 'atendido' }).expect(200);
    assert.ok(atendidos.body.some((p: { id: string }) => p.id === criado.body.id));

    const logs = await request(app).get('/api/logs-auditoria').query({ limit: 200 }).expect(200);
    const log = logs.body.find((l: { acao: string; entidade_id: string }) => l.acao === 'LISTA_ESPERA_ATENDIDO' && l.entidade_id === criado.body.id);
    assert.deepEqual(JSON.parse(log.detalhes), { anterior: 'aguardando', novo: 'atendido' });

    await request(app).patch('/api/lista-espera/nao-existe/status').send({ status: 'cancelado' }).expect(404);
  });

  it('recusa lista de espera com cadastro arquivado e não grava nada', async () => {
    const cliente = await request(app).post('/api/clientes').send({ nome: 'Cliente Arquivado', whatsapp: '(62) 99999-0000', nascimento: '1990-01-01' }).expect(201);
    await request(app).delete(`/api/clientes/${cliente.body.id}`).expect(200);

    const pedido = { cliente_id: cliente.body.id, profissional_id: 'prof-ana', procedimento_id: 'proc-laser', local_id: 'loc-centro-proc', data_desejada: DIA };
    const resposta = await request(app).post('/api/lista-espera').send(pedido).expect(404);
    assert.match(resposta.body.error, /Cliente/);

    const lista = await request(app).get('/api/lista-espera').expect(200);
    assert.ok(!lista.body.some((p: { cliente_id: string }) => p.cliente_id === cliente.body.id));
  });

  it('o banco recusa sobreposição gravada fora da API (só Supabase)', { skip: !URL_TESTE }, async () => {
    const inserir = (id: string, local: string) =>
      banco.executar(
        `INSERT INTO agendamentos (id, clinica_id, cliente_id, profissional_id, local_id, procedimento_id,
           data_hora_inicio, data_hora_fim, valor_total, duracao_total_min, created_at)
         SELECT ?, id, 'cli-05', 'prof-diego', ?, 'proc-retorno', ?, ?, 0, 30, ? FROM clinicas LIMIT 1`,
        [id, local, `${DIA}T06:00:00`, `${DIA}T06:30:00`, new Date().toISOString()],
      );
    await inserir('ag-teste-exclude-1', 'loc-centro-01');
    await assert.rejects(inserir('ag-teste-exclude-2', 'loc-centro-02'), (erro: { code?: string }) => erro.code === '23P01');
  });

  it('fecha as tabelas para a API REST pública (só Supabase)', { skip: !URL_TESTE }, async () => {
    const semRls = await banco.todos<{ relname: string }>(
      `SELECT relname FROM pg_class WHERE relname IN (${TABELAS.map(() => '?').join(', ')}) AND NOT relrowsecurity`,
      [...TABELAS],
    );
    assert.deepEqual(semRls, []);
  });
});
