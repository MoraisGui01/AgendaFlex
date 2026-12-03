import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Agendamento } from '../server/dominio/Agendamento.ts';
import { Cliente, HorarioFuncionamento, Local, Procedimento, Profissional } from '../server/dominio/cadastros.ts';
import { ConflitoErro, ErroAplicacao, HorarioIndisponivelErro, RequisicaoInvalidaErro } from '../server/dominio/erros.ts';
import { FaixaHorario } from '../server/dominio/Faixa.ts';
import { AgendaDoProfissional, Bloqueio, Disponibilidade, resumirDatas } from '../server/dominio/horarios.ts';
import { RelatorioDeOcupacao } from '../server/dominio/Relatorio.ts';

// Regras do domínio testadas direto nas classes, sem banco nem HTTP

const QUINTA = '2026-12-10';
const local = new Local('loc', 'Consultório', 'ativo', new HorarioFuncionamento({ abertura: '08:00', fechamento: '18:00', intervalo_inicio: '12:00', intervalo_fim: '13:00', dias: [1, 2, 3, 4, 5] }));
const cliente = new Cliente('cli', 'Maria Souza', 'ativo', '(62) 99999-0000');
const consulta = new Procedimento('proc', 'Consulta', 'ativo', 30, 150);
const profissional = new Profissional('prof', 'Dra. Ana', 'ativo', 'Clínica geral', ['proc']);

const agendar = (inicio: string) =>
  Agendamento.agendar({ cliente, profissional, local, procedimento: consulta, inicio, origem: 'recepcao', observacoes: '' });

describe('Agendamento', () => {
  it('calcula o fim pela duração do procedimento', () => {
    const ag = agendar(`${QUINTA}T09:00`);
    assert.equal(ag.fim, `${QUINTA}T09:30:00`);
    assert.equal(ag.status, 'agendado');
    assert.equal(ag.valorTotal, 150);
  });

  it('recusa horário no intervalo do local', () => {
    assert.throws(() => agendar(`${QUINTA}T12:00`), HorarioIndisponivelErro);
  });

  it('cancelar e reativar sinaliza que o horário precisa ser conferido', () => {
    const ag = agendar(`${QUINTA}T09:00`);
    assert.equal(ag.alterarStatus('cancelado').reativado, false);
    assert.equal(ag.alterarStatus('agendado').reativado, true);
  });

  it('extra soma valor, estende o fim e é recusado em cancelado', () => {
    const ag = agendar(`${QUINTA}T09:00`);
    ag.adicionarExtra({ procedimentoId: null, nome: 'Curativo', duracaoMin: 15, valor: 40, adicionadoPor: 'teste' });
    assert.equal(ag.valorTotal, 190);
    assert.equal(ag.fim, `${QUINTA}T09:45:00`);
    ag.alterarStatus('cancelado');
    assert.throws(() => ag.garantirAceitaExtras(), RequisicaoInvalidaErro);
  });

  it('resposta pelo WhatsApp não altera atendimento encerrado', () => {
    const ag = agendar(`${QUINTA}T09:00`);
    ag.alterarStatus('realizado');
    assert.throws(() => ag.responderPeloWhatsapp('Cancelado'), /encerrado/);
  });
});

describe('Cadastros e horários', () => {
  it('profissional sem vínculos atende qualquer procedimento', () => {
    assert.equal(profissional.atende('outro'), false);
    assert.equal(new Profissional('p2', 'Dr. B', 'ativo', '', []).atende('outro'), true);
  });

  it('disponibilidades do mesmo profissional não podem se sobrepor nas mesmas datas', () => {
    const manha = Disponibilidade.nova({ profissional_id: 'prof', local_id: 'loc', datas: ['2026-12-07', QUINTA], hora_inicio: '08:00', hora_fim: '12:00', status: 'ativo' });
    const outra = Disponibilidade.nova({ profissional_id: 'prof', local_id: 'loc2', datas: [QUINTA], hora_inicio: '11:00', hora_fim: '15:00', status: 'ativo' });
    const conflito = () => outra.garantirSemConflitoCom([{ disponibilidade: manha, localNome: 'Consultório' }]);
    assert.throws(conflito, ConflitoErro);
    assert.throws(conflito, /Conflita.*Consultório, 10\/12/);
    // Mesma faixa em outra data não conflita
    const outroDia = outra.alterar({ datas: ['2026-12-11'] });
    assert.doesNotThrow(() => outroDia.garantirSemConflitoCom([{ disponibilidade: manha, localNome: 'Consultório' }]));
  });

  it('datas repetidas são ignoradas e ficam em ordem', () => {
    const d = Disponibilidade.nova({ profissional_id: 'prof', local_id: 'loc', datas: ['2026-12-15', '2026-12-03', '2026-12-15'], hora_inicio: '08:00', hora_fim: '12:00', status: 'ativo' });
    assert.deepEqual(d.datas, ['2026-12-03', '2026-12-15']);
    assert.equal(resumirDatas(d.datas), '03/12 e 15/12');
  });

  it('agenda do profissional respeita janelas, datas e bloqueios', () => {
    const manha = Disponibilidade.nova({ profissional_id: 'prof', local_id: 'loc', datas: [QUINTA], hora_inicio: '08:00', hora_fim: '12:00', status: 'ativo' });
    const bloqueio = Bloqueio.novo({ profissional_id: 'prof', local_id: null, inicio: `${QUINTA}T10:00:00`, fim: `${QUINTA}T11:00:00`, motivo: 'Reunião' });
    const agenda = new AgendaDoProfissional(QUINTA, 'loc', [manha], [bloqueio]);
    assert.doesNotThrow(() => agenda.garantirAtende(agendar(`${QUINTA}T08:00`).faixa));
    assert.throws(() => agenda.garantirAtende(agendar(`${QUINTA}T10:30`).faixa), /bloqueado.*Reunião/);
    assert.throws(() => agenda.garantirAtende(agendar(`${QUINTA}T14:00`).faixa), /Fora da disponibilidade/);
    // Na quinta seguinte (data não marcada) ele não atende
    const semana = new AgendaDoProfissional('2026-12-17', 'loc', [manha], []);
    assert.throws(() => semana.garantirAtende(agendar('2026-12-17T08:00').faixa), /não atende neste local nesta data/);
  });

  it('avisa quando a data marcada cai num dia em que o local está fechado', () => {
    assert.match(local.avisoParaDisponibilidade(['2026-12-12'], FaixaHorario.deHoras('09:00', '11:00')) ?? '', /12\/12 \(sábado\)/);
    assert.equal(local.avisoParaDisponibilidade([QUINTA], FaixaHorario.deHoras('09:00', '11:00')), undefined);
  });

  it('todos os erros do domínio carregam o status HTTP', () => {
    const erro = new HorarioIndisponivelErro('teste');
    assert.ok(erro instanceof ErroAplicacao);
    assert.equal(erro.status, 409);
  });
});

describe('Relatório', () => {
  it('conta status, receita e ocupação', () => {
    const relatorio = new RelatorioDeOcupacao(
      [
        { status: 'realizado', data_hora_inicio: `${QUINTA}T09:00:00`, duracao_total_min: 240, valor_total: 100, procedimento_nome: 'Consulta' },
        { status: 'cancelado', data_hora_inicio: `${QUINTA}T10:00:00`, duracao_total_min: 30, valor_total: 50, procedimento_nome: 'Consulta' },
      ],
      1,
    ).toJSON();
    assert.equal(relatorio.resumo.realizados, 1);
    assert.equal(relatorio.resumo.receita_realizada, 100);
    assert.equal(relatorio.ocupacao_diaria[0].ocupacao_pct, 50);
  });
});
