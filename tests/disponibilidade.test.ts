import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import request from 'supertest';
import { criarApi } from '../server/app.ts';
import { abrirBancoMemoria } from '../server/banco/conexao.ts';
import { criarEsquema } from '../server/banco/esquema.ts';
import { popularSeVazio } from '../server/banco/semente.ts';
import { calcularHorariosLivres } from '../server/horarios.ts';
import { configDoAmbiente, criarClienteWhatsapp } from '../server/whatsapp/cliente.ts';

// RF04 — disponibilidade e bloqueios dos profissionais

let app: ReturnType<typeof criarApi>;

function proximaQuinta(): string {
  const d = new Date();
  d.setDate(d.getDate() + ((4 - d.getDay() + 7) % 7 || 7));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const DIA = proximaQuinta();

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
    criarClienteWhatsapp(configDoAmbiente({})),
  );
});

const livres = (profissional_id: string, local_id: string, procedimento_id = 'proc-retorno') =>
  request(app).get('/api/disponibilidade').query({ profissional_id, local_id, procedimento_id, data: DIA }).expect(200);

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
    const disp = await request(app).get('/api/disponibilidades').query({ profissional_id: 'prof-ana' }).expect(200);
    assert.equal(disp.body.length, 2);
    assert.deepEqual(disp.body[0].dias, [1, 2, 3, 4, 5]);
    const bloq = await request(app).get('/api/bloqueios').expect(200);
    assert.ok(bloq.body.some((b: { motivo: string }) => /Congresso/.test(b.motivo)));
  });

  it('restringe a agenda à disponibilidade do profissional', async () => {
    const manha = await livres('prof-ana', 'loc-centro-01');
    assert.ok(manha.body.slots.length > 0);
    assert.ok(manha.body.slots.every((s: { hora_fim: string }) => s.hora_fim <= '12:00'));

    // A Dra. Ana não tem disponibilidade no Consultório 2
    const outroLocal = await livres('prof-ana', 'loc-centro-02');
    assert.equal(outroLocal.body.slots.length, 0);
    assert.match(outroLocal.body.motivo, /não atende neste local/);

    const fora = await request(app)
      .post('/api/agendamentos')
      .send({ cliente_id: 'cli-01', profissional_id: 'prof-ana', local_id: 'loc-centro-01', procedimento_id: 'proc-retorno', data_hora_inicio: `${DIA}T14:00` })
      .expect(409);
    assert.match(fora.body.error, /disponibilidade/);
  });

  it('impede disponibilidades sobrepostas do mesmo profissional', async () => {
    const r = await request(app)
      .post('/api/disponibilidades')
      .send({ profissional_id: 'prof-ana', local_id: 'loc-centro-02', dias: [4], hora_inicio: '11:00', hora_fim: '15:00' })
      .expect(409);
    assert.match(r.body.error, /Conflita/);
  });

  it('cria, edita, inativa e remove uma disponibilidade', async () => {
    const criada = await request(app)
      .post('/api/disponibilidades')
      .send({ profissional_id: 'prof-carla', local_id: 'loc-centro-proc', dias: [1, 3], hora_inicio: '07:00', hora_fim: '12:00' })
      .expect(201);
    // O local só abre às 08:00: grava, mas avisa
    assert.match(criada.body.aviso, /08:00/);

    const editada = await request(app).put(`/api/disponibilidades/${criada.body.id}`).send({ dias: [1, 3, 5], hora_inicio: '08:00' }).expect(200);
    assert.deepEqual(editada.body.dias, [1, 3, 5]);
    assert.equal(editada.body.aviso, undefined);

    await request(app).put(`/api/disponibilidades/${criada.body.id}`).send({ status: 'inativo' }).expect(200);
    await request(app).delete(`/api/disponibilidades/${criada.body.id}`).expect(200);
    const lista = await request(app).get('/api/disponibilidades').query({ profissional_id: 'prof-carla' }).expect(200);
    assert.equal(lista.body.length, 0);
  });

  it('bloqueio tira os horários da agenda e avisa sobre agendamentos afetados', async () => {
    const consulta = { profissional_id: 'prof-diego', local_id: 'loc-centro-02', procedimento_id: 'proc-retorno' };
    await request(app).post('/api/agendamentos').send({ ...consulta, cliente_id: 'cli-02', data_hora_inicio: `${DIA}T15:00` }).expect(201);

    const bloqueio = await request(app)
      .post('/api/bloqueios')
      .send({ profissional_id: 'prof-diego', local_id: null, inicio: `${DIA}T14:00`, fim: `${DIA}T16:00`, motivo: 'Consulta médica' })
      .expect(201);
    assert.equal(bloqueio.body.agendamentos_afetados, 1);
    assert.equal(bloqueio.body.inicio, `${DIA}T14:00:00`);

    const depois = await livres('prof-diego', 'loc-centro-02');
    assert.ok(!depois.body.slots.some((s: { hora_inicio: string }) => s.hora_inicio >= '14:00' && s.hora_inicio < '16:00'));

    const bloqueado = await request(app)
      .post('/api/agendamentos')
      .send({ ...consulta, cliente_id: 'cli-03', data_hora_inicio: `${DIA}T14:30` })
      .expect(409);
    assert.match(bloqueado.body.error, /bloqueado.*Consulta médica/);

    // Removido o bloqueio, o horário volta
    await request(app).delete(`/api/bloqueios/${bloqueio.body.id}`).expect(200);
    const liberado = await livres('prof-diego', 'loc-centro-02');
    assert.ok(liberado.body.slots.some((s: { hora_inicio: string }) => s.hora_inicio === '14:00'));
  });

  it('bloqueio de vários dias cobre o dia inteiro', async () => {
    const anterior = new Date(`${DIA}T12:00:00`);
    anterior.setDate(anterior.getDate() - 1);
    const ontem = anterior.toISOString().slice(0, 10);
    await request(app)
      .post('/api/bloqueios')
      .send({ profissional_id: 'prof-carla', local_id: 'loc-centro-proc', inicio: `${ontem}T08:00`, fim: `${DIA}T23:59`, motivo: 'Férias' })
      .expect(201);
    const r = await livres('prof-carla', 'loc-centro-proc', 'proc-fisio');
    assert.equal(r.body.slots.length, 0);
    assert.match(r.body.motivo, /bloqueio.*Férias/);
  });

  it('valida o período do bloqueio', async () => {
    await request(app)
      .post('/api/bloqueios')
      .send({ profissional_id: 'prof-diego', inicio: `${DIA}T16:00`, fim: `${DIA}T10:00` })
      .expect(400);
  });

  it('editar bloqueio inexistente responde 404 antes de validar os dados', async () => {
    const r = await request(app).put('/api/bloqueios/nao-existe').send({ inicio: 'x' }).expect(404);
    assert.match(r.body.error, /Bloqueio não encontrado/);
  });
});
