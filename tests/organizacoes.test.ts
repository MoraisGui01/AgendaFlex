import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Banco } from '../server/banco/conexao.ts';
import { criarEsquema, sqlTabelas } from '../server/banco/esquema.ts';
import { popularDemonstracao } from '../server/banco/semente.ts';
import { acessoDoEmail, CLINICA_DEMONSTRACAO, criarOrganizacao, garantirDonoDemonstracao } from '../server/organizacoes.ts';
import { configDoAmbiente, criarClienteWhatsapp } from '../server/whatsapp/cliente.ts';
import { abrirBancoDeTeste, type Ambiente, clienteHttp, EMAIL_DONO, prepararAmbiente, proximaQuinta, URL_TESTE } from './apoio.ts';

/**
 * Multi-tenant: organizações, equipe e isolamento dos dados.
 * Com TEST_SUPABASE_DB_URL roda num PostgreSQL/Supabase (as tabelas são APAGADAS: use um banco descartável).
 */

const DIA = proximaQuinta();
const banco = URL_TESTE ? 'Supabase/PostgreSQL' : 'SQLite';

describe(`Migração de um banco da versão anterior (${banco})`, () => {
  let antigo: Banco;

  before(async () => {
    antigo = await abrirBancoDeTeste();
    // Formato antigo: clinicas sem organização e com CNPJ obrigatório
    await antigo.script(`
      CREATE TABLE clinicas (id TEXT PRIMARY KEY, nome TEXT NOT NULL, cnpj TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL);
      INSERT INTO clinicas VALUES ('${CLINICA_DEMONSTRACAO}', 'Clínica Integrada AgendaFlex', '12.345.678/0001-95', '2026-01-01T00:00:00.000Z');
    `);
    await antigo.script(sqlTabelas(antigo.tipo));
    // Profissionais ainda sem e-mail; equipe ainda sem o papel profissional
    await antigo.script(`ALTER TABLE profissionais DROP COLUMN email;`);
    await antigo.script(`
      DROP TABLE organizacao_usuarios;
      CREATE TABLE organizacao_usuarios (
        id TEXT PRIMARY KEY, organizacao_id TEXT NOT NULL REFERENCES organizacoes(id), email TEXT NOT NULL,
        papel TEXT NOT NULL CHECK (papel IN ('dono', 'membro')), convidado_por TEXT NOT NULL,
        created_at TEXT NOT NULL, removido_em TEXT NULL, UNIQUE (organizacao_id, email));
    `);
    await antigo.executar(
      `INSERT INTO locais (id, clinica_id, nome, endereco, horario_func, created_at) VALUES ('loc-antigo', ?, 'Sala 1', 'Rua 1, 100', '{}', ?)`,
      [CLINICA_DEMONSTRACAO, new Date().toISOString()],
    );
  });

  after(async () => {
    await antigo.fechar();
  });

  it('cria a organização da clínica antiga sem perder dados, e roda uma vez só', async () => {
    await criarEsquema(antigo);
    await criarEsquema(antigo);

    const clinica = (await antigo.um(`SELECT * FROM clinicas WHERE id = ?`, [CLINICA_DEMONSTRACAO]))!;
    assert.equal(clinica.cnpj, '12.345.678/0001-95');
    const org = (await antigo.um(`SELECT * FROM organizacoes WHERE id = ?`, [clinica.organizacao_id]))!;
    assert.equal(org.nome, 'Clínica Integrada AgendaFlex');
    assert.equal(org.nome_chave, 'clinica integrada agendaflex');
    assert.ok(await antigo.um(`SELECT id FROM locais WHERE id = 'loc-antigo' AND clinica_id = ?`, [CLINICA_DEMONSTRACAO]));

    const migracoes = await antigo.todos(`SELECT id FROM migracoes ORDER BY id`);
    assert.deepEqual(migracoes.map((m) => m.id), [
      '000_whatsapp_cloud_api', '001_organizacoes', '002_email_profissionais', '003_papel_profissional', '004_disponibilidade_por_datas',
    ]);
    await antigo.um(`SELECT email FROM profissionais LIMIT 1`); // a coluna existe
    // O papel novo é aceito
    await antigo.executar(
      `INSERT INTO organizacao_usuarios (id, organizacao_id, email, papel, convidado_por, created_at) VALUES ('v1', ?, 'p@x.com', 'profissional', 'Teste', '2026-01-01')`,
      [org.id],
    );
  });

  it('aceita clínica sem CNPJ e só uma clínica por organização', async () => {
    const r = await antigo.transacao((tx) => criarOrganizacao(tx, { nome: 'Sem CNPJ', donoEmail: 'a@exemplo.com' }));
    const clinica = (await antigo.um(`SELECT cnpj FROM clinicas WHERE id = ?`, [r.clinicaId]))!;
    assert.equal(clinica.cnpj, null);
    await assert.rejects(
      antigo.executar(`INSERT INTO clinicas (id, organizacao_id, nome, created_at) VALUES ('outra', ?, 'Outra', ?)`, [
        r.organizacaoId, new Date().toISOString(),
      ]),
    );
  });

  it('liga o dono da organização de demonstração uma vez', async () => {
    assert.equal(await garantirDonoDemonstracao(antigo, 'Dono.Demo@Exemplo.com'), true);
    assert.equal(await garantirDonoDemonstracao(antigo, 'outra@exemplo.com'), false);
    const clinica = (await antigo.um(`SELECT organizacao_id FROM clinicas WHERE id = ?`, [CLINICA_DEMONSTRACAO]))!;
    const acesso = await acessoDoEmail(antigo, clinica.organizacao_id, 'dono.demo@exemplo.com');
    assert.equal(acesso?.papel, 'dono');
    assert.equal(acesso?.clinica_id, CLINICA_DEMONSTRACAO);
  });
});

describe(`Organizações, equipe e isolamento (${banco})`, () => {
  let ambiente: Ambiente;
  /** Organização A: a de teste, com dados de demonstração; dona = EMAIL_DONO */
  let a: Ambiente['api'];
  /** Organização B: criada pela API por outra conta, vazia */
  let b: ReturnType<typeof clienteHttp>;
  let organizacaoB: string;
  const EMAIL_B = 'bruno@exemplo.com';
  const conta = (email: string, organizacaoId?: string) => clienteHttp(ambiente.app, email, organizacaoId);

  before(async () => {
    ambiente = await prepararAmbiente(await abrirBancoDeTeste(), criarClienteWhatsapp(configDoAmbiente({})));
    a = ambiente.api;
  });

  after(async () => {
    await ambiente.banco.fechar();
  });

  it('conta nova não tem organização e cria a sua como dona', async () => {
    const antes = await conta(EMAIL_B).get('/api/auth/me').expect(200);
    assert.deepEqual(antes.body.organizacoes, []);

    const criada = await conta(EMAIL_B).post('/api/organizacoes').send({ nome: '  Clínica   Sol ', cnpj: '11222333000181' }).expect(201);
    assert.equal(criada.body.nome, 'Clínica Sol');
    assert.equal(criada.body.papel, 'dono');
    organizacaoB = criada.body.id;
    b = conta(EMAIL_B, organizacaoB);

    const depois = await conta(EMAIL_B).get('/api/auth/me').expect(200);
    assert.deepEqual(depois.body.organizacoes, [{ id: organizacaoB, nome: 'Clínica Sol', papel: 'dono' }]);

    const dados = await b.get('/api/organizacao').expect(200);
    assert.equal(dados.body.clinica_nome, 'Clínica Sol');
    assert.equal(dados.body.cnpj, '11.222.333/0001-81');

    // Organização nova começa vazia
    assert.deepEqual((await b.get('/api/clientes').expect(200)).body, []);
    assert.deepEqual((await b.get('/api/agendamentos').expect(200)).body, []);
  });

  it('recusa nome de organização repetido, mesmo com outra caixa e sem acento', async () => {
    const r = await conta('carla@exemplo.com').post('/api/organizacoes').send({ nome: 'CLINICA sol' }).expect(409);
    assert.match(r.body.error, /nome/);
    await a.put('/api/organizacao').send({ nome: 'clínica SOL' }).expect(409);
    await conta('carla@exemplo.com').post('/api/organizacoes').send({ nome: 'Outra', cnpj: '11.222.333/0001-81' }).expect(409);
    await conta('carla@exemplo.com').post('/api/organizacoes').send({ nome: 'Outra', cnpj: '123' }).expect(400);
    await conta('carla@exemplo.com').post('/api/organizacoes').send({ nome: 'X' }).expect(400);
  });

  it('exige organização escolhida e vínculo com ela', async () => {
    await conta(EMAIL_DONO).get('/api/clientes').expect(400);
    const alheia = await conta(EMAIL_B, ambiente.organizacaoId).get('/api/clientes').expect(403);
    assert.equal(alheia.body.codigo, 'SEM_ACESSO_ORGANIZACAO');
    await conta(EMAIL_B, 'nao-existe').get('/api/clientes').expect(403);
    await conta(EMAIL_DONO).post('/api/organizacoes').set('X-Teste-Nao-Verificado', '1').send({ nome: 'Sem verificação' }).expect(403);
  });

  it('dono convida; convidado entra, pode ter a própria organização e escolhe entre elas', async () => {
    const convite = await a.post('/api/equipe').send({ email: 'Convidada@Exemplo.com' }).expect(201);
    assert.equal(convite.body.email, 'convidada@exemplo.com');
    await a.post('/api/equipe').send({ email: 'convidada@exemplo.com' }).expect(409);

    const convidada = conta('convidada@exemplo.com', ambiente.organizacaoId);
    await convidada.get('/api/clientes').expect(200);
    await conta('convidada@exemplo.com').post('/api/organizacoes').send({ nome: 'Consultório da Convidada' }).expect(201);

    const me = await conta('convidada@exemplo.com').get('/api/auth/me').expect(200);
    assert.deepEqual(
      me.body.organizacoes.map((o: { nome: string; papel: string }) => [o.nome, o.papel]),
      [['Clínica de Teste', 'membro'], ['Consultório da Convidada', 'dono']],
    );

    // Membro vê a equipe, mas não convida, não remove e não edita a organização
    const equipe = await convidada.get('/api/equipe').expect(200);
    assert.deepEqual(equipe.body.map((m: { email: string }) => m.email), [EMAIL_DONO, 'convidada@exemplo.com']);
    await convidada.post('/api/equipe').send({ email: 'x@exemplo.com' }).expect(403);
    await convidada.delete(`/api/equipe/${equipe.body[0].id}`).expect(403);
    await convidada.put('/api/organizacao').send({ nome: 'Tomada' }).expect(403);

    // Removida perde o acesso; convidada de novo, volta
    await a.delete(`/api/equipe/${convite.body.id}`).expect(200);
    await convidada.get('/api/clientes').expect(403);
    await a.post('/api/equipe').send({ email: 'convidada@exemplo.com' }).expect(201);
    await convidada.get('/api/clientes').expect(200);

    // O último dono não pode sair
    const dona = equipe.body.find((m: { papel: string }) => m.papel === 'dono');
    await a.delete(`/api/equipe/${dona.id}`).expect(400);
  });

  it('dono renomeia a organização e muda o CNPJ', async () => {
    const r = await b.put('/api/organizacao').send({ nome: 'Clínica Sol Nascente', clinica_nome: 'Unidade Sol', cnpj: '' }).expect(200);
    assert.equal(r.body.nome, 'Clínica Sol Nascente');
    assert.equal(r.body.clinica_nome, 'Unidade Sol');
    assert.equal(r.body.cnpj, null);
  });

  it('uma organização não enxerga nem altera dados de outra', async () => {
    const { ids } = ambiente;
    const agendamentosA = (await a.get('/api/agendamentos').expect(200)).body;
    const alvo = agendamentosA.find((x: { status: string }) => x.status === 'agendado');
    const pedidoA = (await a.get('/api/lista-espera').expect(200)).body[0];

    // Listas de B não trazem nada de A
    for (const rota of ['/api/clientes', '/api/locais', '/api/profissionais', '/api/procedimentos', '/api/agendamentos', '/api/lista-espera', '/api/whatsapp/mensagens']) {
      assert.deepEqual((await b.get(rota).expect(200)).body, [], rota);
    }
    const logsB = (await b.get('/api/logs-auditoria').expect(200)).body;
    assert.ok(logsB.every((l: { entidade_id: string }) => l.entidade_id !== alvo.id));

    // Pelo id, os dados de A não existem para B
    await b.put(`/api/clientes/${ids['cli-01']}`).send({ nome: 'Invadido' }).expect(404);
    await b.delete(`/api/locais/${ids['loc-centro-01']}`).expect(404);
    await b.patch(`/api/agendamentos/${alvo.id}/status`).send({ status: 'cancelado' }).expect(404);
    await b.post(`/api/agendamentos/${alvo.id}/extras`).send({ nome_procedimento: 'Extra', duracao_min: 10, valor: 1 }).expect(404);
    await b.patch(`/api/lista-espera/${pedidoA.id}/status`).send({ status: 'cancelado' }).expect(404);
    await b.post(`/api/whatsapp/lembrete/${alvo.id}`).expect(404);
    await b.post('/api/whatsapp/simular').send({ agendamento_id: alvo.id, novo_estado: 'Cancelado' }).expect(404);

    // Nem usar cadastros de A num agendamento ou pedido de espera de B
    const usandoA = {
      cliente_id: ids['cli-01'], profissional_id: ids['prof-diego'], local_id: ids['loc-centro-02'], procedimento_id: ids['proc-retorno'],
    };
    await b.post('/api/agendamentos').send({ ...usandoA, data_hora_inicio: `${DIA}T10:00` }).expect(404);
    await b.post('/api/lista-espera').send({ ...usandoA, data_desejada: DIA }).expect(404);
    const livres = await b.get('/api/disponibilidade').query({ ...usandoA, data: DIA }).expect(200);
    assert.deepEqual(livres.body.slots, []);

    // Nada de A mudou
    const depois = (await a.get('/api/agendamentos').expect(200)).body.find((x: { id: string }) => x.id === alvo.id);
    assert.equal(depois.status, 'agendado');
    assert.equal(depois.valor_total, alvo.valor_total);
    const cliente = (await a.get('/api/clientes').expect(200)).body.find((c: { id: string }) => c.id === ids['cli-01']);
    assert.equal(cliente.nome, 'Mariana Costa Lima');
  });

  it('gera dados de demonstração em outra organização sem colidir ids', async () => {
    const outra = await ambiente.banco.transacao((tx) => criarOrganizacao(tx, { nome: 'Demonstração 2', donoEmail: 'demo2@exemplo.com' }));
    const ids2 = await ambiente.banco.transacao((tx) => popularDemonstracao(tx, outra.clinicaId));
    for (const chave of Object.keys(ids2)) assert.notEqual(ids2[chave], ambiente.ids[chave], chave);

    const api2 = conta('demo2@exemplo.com', outra.organizacaoId);
    assert.equal((await api2.get('/api/clientes').expect(200)).body.length, 8);

    // Organização que já tem cadastros não recebe outra carga
    await assert.rejects(ambiente.banco.transacao((tx) => popularDemonstracao(tx, outra.clinicaId)), /vazia/);
  });

  it('profissional tem e-mail único na clínica e aparece ligado ao membro da equipe', async () => {
    const novo = { nome: 'Dra. Eva Lima', cpf: '390.533.447-05', especialidade: 'Pediatria' };
    const criado = await a.post('/api/profissionais').send({ ...novo, email: '  Eva.Lima@Exemplo.com ' }).expect(201);
    assert.equal(criado.body.email, 'eva.lima@exemplo.com');

    // Sem e-mail continua valendo; inválido não
    const semEmail = await a.post('/api/profissionais').send({ ...novo, nome: 'Sem E-mail', email: '' }).expect(201);
    assert.equal(semEmail.body.email, null);
    await a.post('/api/profissionais').send({ ...novo, email: 'nao-e-email' }).expect(400);

    // Repetido na mesma clínica (criar ou editar) → 409; em outra organização pode
    await a.post('/api/profissionais').send({ ...novo, email: 'EVA.LIMA@exemplo.com' }).expect(409);
    await a.put(`/api/profissionais/${ambiente.ids['prof-diego']}`).send({ email: 'eva.lima@exemplo.com' }).expect(409);
    await a.put(`/api/profissionais/${criado.body.id}`).send({ email: 'eva.lima@exemplo.com', nome: 'Dra. Eva Lima' }).expect(200);
    await b.post('/api/profissionais').send({ ...novo, email: 'eva.lima@exemplo.com' }).expect(201);
    const busca = await a.get('/api/profissionais?search=eva.lima').expect(200);
    assert.deepEqual(busca.body.map((p: { id: string }) => p.id), [criado.body.id]);

    // Convidado com o mesmo e-mail: a equipe mostra quem é o profissional
    await a.post('/api/equipe').send({ email: 'eva.lima@exemplo.com' }).expect(201);
    const equipe = await a.get('/api/equipe').expect(200);
    const eva = equipe.body.find((m: { email: string }) => m.email === 'eva.lima@exemplo.com');
    assert.equal(eva.profissional_id, criado.body.id);
    assert.equal(eva.profissional_nome, 'Dra. Eva Lima');
    const dona = equipe.body.find((m: { email: string }) => m.email === EMAIL_DONO);
    assert.equal(dona.profissional_id, null);

    // Arquivado deixa de ligar e libera o e-mail
    await a.delete(`/api/profissionais/${criado.body.id}`).expect(200);
    const depois = await a.get('/api/equipe').expect(200);
    assert.equal(depois.body.find((m: { email: string }) => m.email === 'eva.lima@exemplo.com').profissional_id, null);
    await a.post('/api/profissionais').send({ ...novo, email: 'eva.lima@exemplo.com' }).expect(201);
  });

  it('profissional só vê a própria agenda, edita o próprio cadastro e marca presença ou falta', async () => {
    const { ids } = ambiente;
    const EMAIL_DIEGO = 'diego.alves@exemplo.com';

    // Papel profissional exige um profissional cadastrado com o e-mail
    await a.post('/api/equipe').send({ email: 'ninguem@exemplo.com', papel: 'profissional' }).expect(400);
    const convite = await a.post('/api/equipe').send({ email: EMAIL_DIEGO, papel: 'profissional' }).expect(201);
    assert.equal(convite.body.papel, 'profissional');
    const diego = conta(EMAIL_DIEGO, ambiente.organizacaoId);
    const me = await conta(EMAIL_DIEGO).get('/api/auth/me').expect(200);
    assert.equal(me.body.organizacoes[0].papel, 'profissional');

    // Fora da lista liberada, tudo é 403
    await diego.get('/api/clientes').expect(403);
    await diego.get('/api/equipe').expect(403);
    await diego.get('/api/relatorios').expect(403);
    await diego.get('/api/logs-auditoria').expect(403);
    await diego.get('/api/whatsapp/mensagens').expect(403);
    await diego.get('/api/lista-espera').expect(403);
    await diego.put(`/api/profissionais/${ids['prof-diego']}`).send({ nome: 'X' }).expect(403);
    await diego.post('/api/agendamentos').send({}).expect(403);
    await diego.put('/api/organizacao').send({ nome: 'Tomada' }).expect(403);
    await diego.get('/api/organizacao').expect(200);

    // Próprio cadastro: edita nome, CPF, registro e especialidade; e-mail, status e procedimentos não
    const perfil = await diego.get('/api/meu-perfil').expect(200);
    assert.equal(perfil.body.id, ids['prof-diego']);
    const editado = await diego.put('/api/meu-perfil').send({ especialidade: 'Clínica Médica' }).expect(200);
    assert.equal(editado.body.especialidade, 'Clínica Médica');
    await diego.put('/api/meu-perfil').send({ email: 'outro@exemplo.com' }).expect(403);
    await diego.put('/api/meu-perfil').send({ status: 'inativo' }).expect(403);
    await diego.put('/api/meu-perfil').send({ procedimentos_vinculados: [] }).expect(403);
    const semMudanca = await a.get('/api/profissionais?search=diego').expect(200);
    assert.equal(semMudanca.body[0].email, EMAIL_DIEGO);
    assert.equal(semMudanca.body[0].status, 'ativo');

    // Agenda: só os próprios atendimentos, mesmo pedindo os de outro profissional
    const proprio = await a.post('/api/agendamentos').send({
      cliente_id: ids['cli-05'], profissional_id: ids['prof-diego'], local_id: ids['loc-centro-02'],
      procedimento_id: ids['proc-retorno'], data_hora_inicio: `${proximaQuinta()}T15:30`,
    }).expect(201);
    const todos = (await a.get('/api/agendamentos').expect(200)).body as { id: string; profissional_id: string; status: string }[];
    const deOutro = todos.find((x) => x.profissional_id === ids['prof-ana'] && x.status !== 'cancelado')!;
    for (const filtro of ['', `?profissional_id=${ids['prof-ana']}`, '?profissional_id=todos']) {
      const agenda = (await diego.get(`/api/agendamentos${filtro}`).expect(200)).body as { profissional_id: string }[];
      assert.ok(agenda.length > 0 && agenda.every((x) => x.profissional_id === ids['prof-diego']), filtro);
    }

    // Presença ou falta nos próprios; nada além disso
    await diego.patch(`/api/agendamentos/${proprio.body.id}/status`).send({ status: 'falta' }).expect(200);
    await diego.patch(`/api/agendamentos/${proprio.body.id}/status`).send({ status: 'realizado' }).expect(200);
    await diego.patch(`/api/agendamentos/${proprio.body.id}/status`).send({ status: 'cancelado' }).expect(403);
    await diego.patch(`/api/agendamentos/${proprio.body.id}/status`).send({ status: 'agendado' }).expect(403);
    await diego.patch(`/api/agendamentos/${deOutro.id}/status`).send({ status: 'realizado' }).expect(404);
    await diego.post(`/api/agendamentos/${proprio.body.id}/extras`).send({ nome_procedimento: 'X', duracao_min: 5, valor: 1 }).expect(403);
    const cancelado = todos.find((x) => x.profissional_id === ids['prof-diego'] && x.status === 'cancelado');
    if (cancelado) await diego.patch(`/api/agendamentos/${cancelado.id}/status`).send({ status: 'falta' }).expect(400);

    // Dono troca o papel: como membro, o acesso fica completo
    const vinculo = (await a.get('/api/equipe').expect(200)).body.find((m: { email: string }) => m.email === EMAIL_DIEGO);
    await diego.patch(`/api/equipe/${vinculo.id}/papel`).send({ papel: 'membro' }).expect(403);
    await a.patch(`/api/equipe/${vinculo.id}/papel`).send({ papel: 'membro' }).expect(200);
    await diego.get('/api/clientes').expect(200);
    await a.patch(`/api/equipe/${vinculo.id}/papel`).send({ papel: 'profissional' }).expect(200);
    await diego.get('/api/clientes').expect(403);

    // A dona única não deixa de ser dona
    const dona = (await a.get('/api/equipe').expect(200)).body.find((m: { email: string }) => m.email === EMAIL_DONO);
    await a.patch(`/api/equipe/${dona.id}/papel`).send({ papel: 'membro' }).expect(400);
  });
});
