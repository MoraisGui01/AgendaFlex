import { CalendarX2, Check, ChevronLeft, ChevronRight, UserX } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api, mensagemDeErro } from '@/lib/api';
import { dataPorExtenso, formatarHora, hojeIso, mascaraCpf, somarDias } from '@/lib/formato';
import { useDados } from '@/lib/useDados';
import type { Agendamento, PerfilProfissional } from '@/tipos';
import { Botao, Campo, Cartao, Carregando, Entrada, Erro, TituloCartao, Vazio } from '@/ui/componentes';
import { SeloStatus } from '@/ui/status';

/**
 * Telas do papel profissional: a própria agenda (com presença e falta) e o próprio cadastro.
 * O servidor já devolve só os atendimentos dele; aqui não há filtro de profissional.
 */
export function MinhaAgendaPagina() {
  const [data, setData] = useState(hojeIso());
  const agenda = useDados(() => api.get<Agendamento[]>(`/api/agendamentos?data=${data}`), [data]);
  const [salvando, setSalvando] = useState<string | null>(null);

  async function registrar(a: Agendamento, status: 'realizado' | 'falta') {
    setSalvando(a.id);
    try {
      await api.patch(`/api/agendamentos/${a.id}/status`, { status });
      toast.success(status === 'realizado' ? `Presença de ${a.cliente_nome} registrada.` : `Falta de ${a.cliente_nome} registrada.`);
      agenda.recarregar();
    } catch (e) {
      toast.error(mensagemDeErro(e));
    } finally {
      setSalvando(null);
    }
  }

  return (
    <Cartao>
      <TituloCartao
        titulo="Minha agenda"
        descricao={dataPorExtenso(data)}
        acoes={
          <div className="flex items-center gap-2">
            <Botao variante="secundario" tamanho="p" onClick={() => setData(somarDias(data, -1))} aria-label="Dia anterior">
              <ChevronLeft className="size-4" />
            </Botao>
            <Entrada type="date" value={data} onChange={(e) => e.target.value && setData(e.target.value)} className="w-40" />
            <Botao variante="secundario" tamanho="p" onClick={() => setData(somarDias(data, 1))} aria-label="Próximo dia">
              <ChevronRight className="size-4" />
            </Botao>
            {data !== hojeIso() && (
              <Botao variante="fantasma" tamanho="p" onClick={() => setData(hojeIso())}>
                Hoje
              </Botao>
            )}
          </div>
        }
      />
      {agenda.carregando && !agenda.dados ? (
        <Carregando />
      ) : agenda.erro || !agenda.dados ? (
        <Erro mensagem={agenda.erro ?? 'Não foi possível carregar a agenda.'} aoTentar={agenda.recarregar} />
      ) : agenda.dados.length === 0 ? (
        <Vazio icone={<CalendarX2 className="size-6" />} titulo="Nenhum atendimento neste dia" />
      ) : (
        <ul className="divide-y divide-slate-100">
          {agenda.dados.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-4 px-5 py-4">
              <div className="w-20 shrink-0">
                <p className="text-base font-semibold text-slate-900">{formatarHora(a.data_hora_inicio)}</p>
                <p className="text-xs text-slate-500">até {formatarHora(a.data_hora_fim)}</p>
              </div>
              <div className="min-w-0 flex-1">
                <p className="font-medium text-slate-900">{a.cliente_nome}</p>
                <p className="text-sm text-slate-500">
                  {a.procedimento_nome}
                  {a.extras.length > 0 && ` + ${a.extras.length} extra(s)`} · {a.local_nome}
                </p>
                {a.observacoes && <p className="mt-1 text-xs text-slate-500">{a.observacoes}</p>}
              </div>
              <SeloStatus status={a.status} />
              {a.status !== 'cancelado' && (
                <div className="flex gap-2">
                  <Botao
                    variante={a.status === 'realizado' ? 'sucesso' : 'secundario'}
                    tamanho="p"
                    disabled={a.status === 'realizado'}
                    carregando={salvando === a.id}
                    onClick={() => registrar(a, 'realizado')}
                  >
                    <Check className="size-4" /> Presença
                  </Botao>
                  <Botao
                    variante={a.status === 'falta' ? 'perigo' : 'secundario'}
                    tamanho="p"
                    disabled={a.status === 'falta'}
                    carregando={salvando === a.id}
                    onClick={() => registrar(a, 'falta')}
                  >
                    <UserX className="size-4" /> Falta
                  </Botao>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Cartao>
  );
}

export function MeuCadastroPagina() {
  const { dados, carregando, erro, recarregar } = useDados(() => api.get<PerfilProfissional>('/api/meu-perfil'));
  const [valores, setValores] = useState({ nome: '', cpf: '', registro_conselho: '', especialidade: '' });
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    if (dados) {
      setValores({ nome: dados.nome, cpf: dados.cpf, registro_conselho: dados.registro_conselho, especialidade: dados.especialidade });
    }
  }, [dados]);

  if (carregando && !dados) return <Carregando />;
  if (erro || !dados) return <Erro mensagem={erro ?? 'Não foi possível carregar seu cadastro.'} aoTentar={recarregar} />;

  async function salvar(e: FormEvent) {
    e.preventDefault();
    setSalvando(true);
    try {
      await api.put('/api/meu-perfil', valores);
      toast.success('Cadastro atualizado.');
      recarregar();
    } catch (falha) {
      toast.error(mensagemDeErro(falha));
    } finally {
      setSalvando(false);
    }
  }

  const alterar = (campo: keyof typeof valores, valor: string) => setValores({ ...valores, [campo]: valor });

  return (
    <Cartao className="max-w-2xl">
      <TituloCartao titulo="Meu cadastro" descricao="Seus dados de profissional nesta clínica." />
      <form onSubmit={salvar} className="grid gap-4 p-5">
        <Campo rotulo="Nome completo">
          <Entrada required minLength={2} value={valores.nome} onChange={(e) => alterar('nome', e.target.value)} />
        </Campo>
        <div className="grid grid-cols-2 gap-4">
          <Campo rotulo="CPF">
            <Entrada required value={valores.cpf} onChange={(e) => alterar('cpf', mascaraCpf(e.target.value))} />
          </Campo>
          <Campo rotulo="Registro no conselho">
            <Entrada value={valores.registro_conselho} onChange={(e) => alterar('registro_conselho', e.target.value)} />
          </Campo>
        </div>
        <Campo rotulo="Especialidade">
          <Entrada required minLength={2} value={valores.especialidade} onChange={(e) => alterar('especialidade', e.target.value)} />
        </Campo>
        <Campo rotulo="E-mail">
          <Entrada value={dados.email ?? ''} disabled />
          <span className="text-xs text-slate-500">É o e-mail do seu acesso. Para trocar, fale com o dono da organização.</span>
        </Campo>
        <div className="flex justify-end">
          <Botao type="submit" carregando={salvando}>
            Salvar
          </Botao>
        </div>
      </form>
    </Cartao>
  );
}
