import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { calcularHorariosLivres } from '../server/horarios.ts';
import { configDoAmbiente, criarClienteWhatsapp } from '../server/whatsapp/cliente.ts';
import { abrirBancoDeTeste, type Ambiente, clienteHttp, prepararAmbiente, proximaQuinta } from './apoio.ts';

// RF04 — disponibilidade e bloqueios dos profissionais (dentro da organização de teste)

let ambiente: Ambiente;
let api: Ambiente['api'];
let ids: Ambiente['ids'];
const DIA = proximaQuinta();
const SEXTA = somar(DIA, 1);
const SEGUNDA = somar(DIA, 4);
const SABADO = somar(DIA, 2);

function somar(iso: string, dias: number): string {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + dias);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

before(async () => {
  ambiente = await prepararAmbiente(await abrirBancoDeTeste(), criarClienteWhatsapp(configDoAmbiente({})));
  ({ api, ids } = ambiente);
});

after(async () => {
  await ambiente.banco.fechar();
});

const livres = (profissional_id: string, local_id: string, procedimento_id = ids['proc-retorno']) =>
  api.get('/api/disponibilidade').query({ profissional_id, local_id, procedimento_id, data: DIA }).expect(200);

describe('Regras de horário com disponibilidade', () => {
  it('só oferece horários dentro das janelas do profissional', () => {
    const expediente = { abertura: '08:00', fechamento: '18:00', dias: [4] };
    const slots = calcularHorariosLivres(expediente, DIA, 30, [], [{ inicio: 14 * 60, fim: 16 * 60 }]);
    assert.deepEqual(slots.map((s) => s.inicio), [840, 870, 900, 930]);
    assert.equal(calcularHorariosLivres(expediente, DIA, 30, [], []).length, 0);
    // Sem janelas (null) vale só o expediente
    assert.equal(calcularHorariosLivres(expediente, DIA, 30, [], null).length, 20);
  });
});

describe('RF04 — Gerenciar horários', () => {
  it('lista a disponibilidade e o bloqueio de demonstração', async () => {
    const disp = await api.get('/api/disponibilidades').query({ profissional_id: ids['prof-ana'] }).expect(200);
    assert.equal(disp.body.length, 2);
    // A demonstração marca os dias úteis do mês atual e do próximo
    assert.ok(disp.body[0].datas.includes(DIA));
    assert.ok(!disp.body[0].datas.includes(SABADO));
    assert.equal(disp.body[0].dias, undefined);
    const bloq = await api.get('/api/bloqueios').expect(200);
    assert.ok(bloq.body.some((b: { motivo: string }) => /Congresso/.test(b.motivo)));
  });

  it('restringe a agenda à disponibilidade do profissional', async () => {
    const manha = await livres(ids['prof-ana'], ids['loc-centro-01']);
    assert.ok(manha.body.slots.length > 0);
    assert.ok(manha.body.slots.every((s: { hora_fim: string }) => s.hora_fim <= '12:00'));

    // A Dra. Ana não tem disponibilidade no Consultório 2
    const outroLocal = await livres(ids['prof-ana'], ids['loc-centro-02']);
    assert.equal(outroLocal.body.slots.length, 0);
    assert.match(outroLocal.body.motivo, /não atende neste local/);

    const fora = await api
      .post('/api/agendamentos')
      .send({ cliente_id: ids['cli-01'], profissional_id: ids['prof-ana'], local_id: ids['loc-centro-01'], procedimento_id: ids['proc-retorno'], data_hora_inicio: `${DIA}T14:00` })
      .expect(409);
    assert.match(fora.body.error, /disponibilidade/);
  });

  it('impede disponibilidades sobrepostas do mesmo profissional', async () => {
    const r = await api
      .post('/api/disponibilidades')
      .send({ profissional_id: ids['prof-ana'], local_id: ids['loc-centro-02'], datas: [DIA], hora_inicio: '11:00', hora_fim: '15:00' })
      .expect(409);
    assert.match(r.body.error, /Conflita/);

    // Numa data em que ela não atende no Centro, a mesma faixa é aceita
    const fimDeSemana = await api
      .post('/api/disponibilidades')
      .send({ profissional_id: ids['prof-ana'], local_id: ids['loc-centro-02'], datas: [SABADO], hora_inicio: '11:00', hora_fim: '15:00' })
      .expect(201);
    await api.delete(`/api/disponibilidades/${fimDeSemana.body.id}`).expect(200);
  });

  it('cria, edita, inativa e remove uma disponibilidade', async () => {
    const criada = await api
      .post('/api/disponibilidades')
      .send({ profissional_id: ids['prof-carla'], local_id: ids['loc-centro-proc'], datas: [DIA, SEGUNDA], hora_inicio: '07:00', hora_fim: '12:00' })
      .expect(201);
    // O local só abre às 08:00: grava, mas avisa
    assert.match(criada.body.aviso, /08:00/);

    const editada = await api.put(`/api/disponibilidades/${criada.body.id}`).send({ datas: [DIA, SEXTA, SEGUNDA], hora_inicio: '08:00' }).expect(200);
    assert.deepEqual(editada.body.datas, [DIA, SEXTA, SEGUNDA].sort());
    assert.equal(editada.body.aviso, undefined);

    await api.put(`/api/disponibilidades/${criada.body.id}`).send({ status: 'inativo' }).expect(200);
    await api.delete(`/api/disponibilidades/${criada.body.id}`).expect(200);
    const lista = await api.get('/api/disponibilidades').query({ profissional_id: ids['prof-carla'] }).expect(200);
    assert.equal(lista.body.length, 0);
  });

  it('bloqueio tira os horários da agenda e avisa sobre agendamentos afetados', async () => {
    const consulta = { profissional_id: ids['prof-diego'], local_id: ids['loc-centro-02'], procedimento_id: ids['proc-retorno'] };
    await api.post('/api/agendamentos').send({ ...consulta, cliente_id: ids['cli-02'], data_hora_inicio: `${DIA}T15:00` }).expect(201);

    const bloqueio = await api
      .post('/api/bloqueios')
      .send({ profissional_id: ids['prof-diego'], local_id: null, inicio: `${DIA}T14:00`, fim: `${DIA}T16:00`, motivo: 'Consulta médica' })
      .expect(201);
    assert.equal(bloqueio.body.agendamentos_afetados, 1);
    assert.equal(bloqueio.body.inicio, `${DIA}T14:00:00`);

    const depois = await livres(ids['prof-diego'], ids['loc-centro-02']);
    assert.ok(!depois.body.slots.some((s: { hora_inicio: string }) => s.hora_inicio >= '14:00' && s.hora_inicio < '16:00'));

    const bloqueado = await api
      .post('/api/agendamentos')
      .send({ ...consulta, cliente_id: ids['cli-03'], data_hora_inicio: `${DIA}T14:30` })
      .expect(409);
    assert.match(bloqueado.body.error, /bloqueado.*Consulta médica/);

    // Removido o bloqueio, o horário volta
    await api.delete(`/api/bloqueios/${bloqueio.body.id}`).expect(200);
    const liberado = await livres(ids['prof-diego'], ids['loc-centro-02']);
    assert.ok(liberado.body.slots.some((s: { hora_inicio: string }) => s.hora_inicio === '14:00'));
  });

  it('bloqueio de vários dias cobre o dia inteiro', async () => {
    const anterior = new Date(`${DIA}T12:00:00`);
    anterior.setDate(anterior.getDate() - 1);
    const ontem = anterior.toISOString().slice(0, 10);
    await api
      .post('/api/bloqueios')
      .send({ profissional_id: ids['prof-carla'], local_id: ids['loc-centro-proc'], inicio: `${ontem}T08:00`, fim: `${DIA}T23:59`, motivo: 'Férias' })
      .expect(201);
    const r = await livres(ids['prof-carla'], ids['loc-centro-proc'], ids['proc-fisio']);
    assert.equal(r.body.slots.length, 0);
    assert.match(r.body.motivo, /bloqueio.*Férias/);
  });

  it('a agenda só abre nas datas marcadas', async () => {
    const criada = await api
      .post('/api/disponibilidades')
      .send({ profissional_id: ids['prof-carla'], local_id: ids['loc-centro-proc'], datas: [SEXTA], hora_inicio: '08:00', hora_fim: '12:00' })
      .expect(201);
    // Carla passou a ter disponibilidade: atende na sexta marcada, mas não na quinta
    const sexta = await api.get('/api/disponibilidade').query({ profissional_id: ids['prof-carla'], local_id: ids['loc-centro-proc'], procedimento_id: ids['proc-fisio'], data: SEXTA }).expect(200);
    assert.ok(sexta.body.slots.length > 0);
    const quinta = await api.get('/api/disponibilidade').query({ profissional_id: ids['prof-carla'], local_id: ids['loc-centro-proc'], procedimento_id: ids['proc-fisio'], data: DIA }).expect(200);
    assert.equal(quinta.body.slots.length, 0);
    await api.delete(`/api/disponibilidades/${criada.body.id}`).expect(200);
  });

  it('valida as datas da disponibilidade', async () => {
    const vazia = await api
      .post('/api/disponibilidades')
      .send({ profissional_id: ids['prof-carla'], local_id: ids['loc-centro-proc'], datas: [], hora_inicio: '08:00', hora_fim: '12:00' })
      .expect(400);
    assert.match(vazia.body.error, /ao menos uma data/);
    await api
      .post('/api/disponibilidades')
      .send({ profissional_id: ids['prof-carla'], local_id: ids['loc-centro-proc'], datas: ['2026-02-30'], hora_inicio: '08:00', hora_fim: '12:00' })
      .expect(400);
  });

  it('valida o período do bloqueio', async () => {
    await api
      .post('/api/bloqueios')
      .send({ profissional_id: ids['prof-diego'], inicio: `${DIA}T16:00`, fim: `${DIA}T10:00` })
      .expect(400);
  });

  it('outra organização não vê nem altera disponibilidades e bloqueios', async () => {
    const disp = (await api.get('/api/disponibilidades').expect(200)).body[0];
    const bloq = (await api.get('/api/bloqueios').expect(200)).body[0];

    const criada = await clienteHttp(ambiente.app, 'outra@exemplo.com').post('/api/organizacoes').send({ nome: 'Outra Clínica RF04' }).expect(201);
    const outra = clienteHttp(ambiente.app, 'outra@exemplo.com', criada.body.id);
    assert.deepEqual((await outra.get('/api/disponibilidades').expect(200)).body, []);
    assert.deepEqual((await outra.get('/api/bloqueios?periodo=todos').expect(200)).body, []);
    await outra.put(`/api/disponibilidades/${disp.id}`).send({ status: 'inativo' }).expect(404);
    await outra.delete(`/api/disponibilidades/${disp.id}`).expect(404);
    await outra.put(`/api/bloqueios/${bloq.id}`).send({ ...bloq, motivo: 'Invadido' }).expect(404);
    await outra.delete(`/api/bloqueios/${bloq.id}`).expect(404);
    // Nem cadastrar usando profissional e local da organização de teste
    await outra
      .post('/api/disponibilidades')
      .send({ profissional_id: ids['prof-carla'], local_id: ids['loc-centro-proc'], datas: [DIA], hora_inicio: '08:00', hora_fim: '10:00' })
      .expect(404);
    await outra.post('/api/bloqueios').send({ profissional_id: ids['prof-carla'], inicio: `${DIA}T08:00`, fim: `${DIA}T09:00` }).expect(404);

    // Nada mudou na organização de teste
    const depois = (await api.get('/api/disponibilidades').expect(200)).body.find((d: { id: string }) => d.id === disp.id);
    assert.equal(depois.status, 'ativo');
  });

  it('papel profissional não gerencia horários', async () => {
    await api.post('/api/equipe').send({ email: 'diego.alves@exemplo.com', papel: 'profissional' }).expect(201);
    const diego = clienteHttp(ambiente.app, 'diego.alves@exemplo.com', ambiente.organizacaoId);
    await diego.get('/api/disponibilidades').expect(403);
    await diego.post('/api/bloqueios').send({ profissional_id: ids['prof-diego'], inicio: `${DIA}T08:00`, fim: `${DIA}T09:00` }).expect(403);
  });

  it('editar bloqueio inexistente responde 404 antes de validar os dados', async () => {
    const r = await api.put('/api/bloqueios/nao-existe').send({ inicio: 'x' }).expect(404);
    assert.match(r.body.error, /Bloqueio não encontrado/);
  });
});
