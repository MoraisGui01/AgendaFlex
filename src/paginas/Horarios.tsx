import { Archive, CalendarOff, Clock, Pencil, Plus, Power } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { toast } from 'sonner';
import { api, mensagemDeErro } from '@/lib/api';
import { DIAS_SEMANA, formatarData, formatarHora } from '@/lib/formato';
import { useDados } from '@/lib/useDados';
import type { Bloqueio, Disponibilidade, Local, Profissional } from '@/tipos';
import { AreaTexto, Botao, Campo, Carregando, Cartao, Entrada, Erro, Modal, Selecao, Selo, TituloCartao, Vazio } from '@/ui/componentes';

/**
 * RF04 — Gerenciar horários.
 * Disponibilidade: em que dias e horários cada profissional atende em cada local.
 * Bloqueio: período em que o profissional não atende (férias, congresso, folga).
 * Profissional sem disponibilidade cadastrada atende em todo o expediente do local.
 */

interface Cadastros {
  profissionais: Profissional[];
  locais: Local[];
}

const dataHoraBr = (iso: string) => `${formatarData(iso)} ${formatarHora(iso)}`;

function Rodape({ salvando, aoFechar }: { salvando: boolean; aoFechar: () => void }) {
  return (
    <div className="mt-6 flex justify-end gap-2">
      <Botao variante="secundario" onClick={aoFechar}>
        Cancelar
      </Botao>
      <Botao type="submit" carregando={salvando}>
        Salvar
      </Botao>
    </div>
  );
}

function SelecaoProfissional({ cadastros, valor, aoMudar }: { cadastros: Cadastros; valor: string; aoMudar: (v: string) => void }) {
  return (
    <Campo rotulo="Profissional">
      <Selecao required value={valor} onChange={(e) => aoMudar(e.target.value)}>
        <option value="">Selecione…</option>
        {cadastros.profissionais.map((p) => (
          <option key={p.id} value={p.id}>
            {p.nome} · {p.especialidade}
          </option>
        ))}
      </Selecao>
    </Campo>
  );
}

// ---------------------------------------------------------------- Modal de disponibilidade

function FormularioDisponibilidade({
  item,
  cadastros,
  profissionalPadrao,
  aoFechar,
  aoSalvar,
}: {
  item: Disponibilidade | null;
  cadastros: Cadastros;
  profissionalPadrao: string;
  aoFechar: () => void;
  aoSalvar: () => void;
}) {
  const [valores, setValores] = useState({
    profissional_id: item?.profissional_id ?? profissionalPadrao,
    local_id: item?.local_id ?? '',
    dias: item?.dias ?? [1, 2, 3, 4, 5],
    hora_inicio: item?.hora_inicio ?? '08:00',
    hora_fim: item?.hora_fim ?? '12:00',
  });
  const [salvando, setSalvando] = useState(false);
  const alterar = <K extends keyof typeof valores>(campo: K, valor: (typeof valores)[K]) => setValores((v) => ({ ...v, [campo]: valor }));
  const alternarDia = (dia: number) =>
    alterar('dias', valores.dias.includes(dia) ? valores.dias.filter((d) => d !== dia) : [...valores.dias, dia].sort());

  const local = cadastros.locais.find((l) => l.id === valores.local_id);

  async function salvar(e: FormEvent) {
    e.preventDefault();
    if (valores.dias.length === 0) return toast.error('Selecione ao menos um dia da semana.');
    setSalvando(true);
    try {
      const r = item
        ? await api.put<{ aviso?: string }>(`/api/disponibilidades/${item.id}`, valores)
        : await api.post<{ aviso?: string }>('/api/disponibilidades', valores);
      toast.success(item ? 'Disponibilidade atualizada.' : 'Disponibilidade cadastrada.');
      if (r.aviso) toast.warning(r.aviso);
      aoSalvar();
    } catch (erro) {
      toast.error(mensagemDeErro(erro));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <Modal
      aberto
      aoFechar={aoFechar}
      titulo={item ? 'Editar disponibilidade' : 'Nova disponibilidade'}
      descricao="Dias e horário em que o profissional atende neste local."
    >
      <form onSubmit={salvar} className="grid gap-4">
        <SelecaoProfissional cadastros={cadastros} valor={valores.profissional_id} aoMudar={(v) => alterar('profissional_id', v)} />
        <Campo rotulo="Local">
          <Selecao required value={valores.local_id} onChange={(e) => alterar('local_id', e.target.value)}>
            <option value="">Selecione…</option>
            {cadastros.locais.map((l) => (
              <option key={l.id} value={l.id}>
                {l.nome}
              </option>
            ))}
          </Selecao>
          {local && (
            <span className="text-xs text-slate-500">
              Expediente do local: {local.horario_func.abertura}–{local.horario_func.fechamento},{' '}
              {local.horario_func.dias.map((d) => DIAS_SEMANA[d]).join(', ')}
            </span>
          )}
        </Campo>
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-slate-700">Dias da semana</legend>
          <div className="flex flex-wrap gap-2">
            {DIAS_SEMANA.map((nome, dia) => (
              <button
                key={nome}
                type="button"
                onClick={() => alternarDia(dia)}
                aria-pressed={valores.dias.includes(dia)}
                className={`rounded-lg border px-3 py-1.5 text-sm ${
                  valores.dias.includes(dia) ? 'border-azul-600 bg-azul-50 text-azul-700' : 'border-slate-300 text-slate-500'
                }`}
              >
                {nome}
              </button>
            ))}
          </div>
        </fieldset>
        <div className="grid grid-cols-2 gap-4">
          <Campo rotulo="Horário inicial">
            <Entrada type="time" required value={valores.hora_inicio} onChange={(e) => alterar('hora_inicio', e.target.value)} />
          </Campo>
          <Campo rotulo="Horário final">
            <Entrada type="time" required value={valores.hora_fim} onChange={(e) => alterar('hora_fim', e.target.value)} />
          </Campo>
        </div>
        <Rodape salvando={salvando} aoFechar={aoFechar} />
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- Modal de bloqueio

function FormularioBloqueio({
  item,
  cadastros,
  profissionalPadrao,
  aoFechar,
  aoSalvar,
}: {
  item: Bloqueio | null;
  cadastros: Cadastros;
  profissionalPadrao: string;
  aoFechar: () => void;
  aoSalvar: () => void;
}) {
  const [valores, setValores] = useState({
    profissional_id: item?.profissional_id ?? profissionalPadrao,
    local_id: item?.local_id ?? '',
    inicio: item?.inicio.slice(0, 16) ?? '',
    fim: item?.fim.slice(0, 16) ?? '',
    motivo: item?.motivo ?? '',
  });
  const [salvando, setSalvando] = useState(false);
  const alterar = <K extends keyof typeof valores>(campo: K, valor: (typeof valores)[K]) => setValores((v) => ({ ...v, [campo]: valor }));

  async function salvar(e: FormEvent) {
    e.preventDefault();
    setSalvando(true);
    try {
      const corpo = { ...valores, local_id: valores.local_id || null };
      const r = item
        ? await api.put<{ agendamentos_afetados: number }>(`/api/bloqueios/${item.id}`, corpo)
        : await api.post<{ agendamentos_afetados: number }>('/api/bloqueios', corpo);
      toast.success(item ? 'Bloqueio atualizado.' : 'Bloqueio cadastrado.');
      if (r.agendamentos_afetados > 0) {
        toast.warning(
          `Há ${r.agendamentos_afetados} agendamento(s) deste profissional dentro do período. Remarque-os pela Agenda.`,
        );
      }
      aoSalvar();
    } catch (erro) {
      toast.error(mensagemDeErro(erro));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <Modal
      aberto
      aoFechar={aoFechar}
      titulo={item ? 'Editar bloqueio' : 'Novo bloqueio'}
      descricao="Período em que o profissional não atende. Nenhum horário será oferecido nesse intervalo."
    >
      <form onSubmit={salvar} className="grid gap-4">
        <SelecaoProfissional cadastros={cadastros} valor={valores.profissional_id} aoMudar={(v) => alterar('profissional_id', v)} />
        <Campo rotulo="Local">
          <Selecao value={valores.local_id} onChange={(e) => alterar('local_id', e.target.value)}>
            <option value="">Todos os locais</option>
            {cadastros.locais.map((l) => (
              <option key={l.id} value={l.id}>
                {l.nome}
              </option>
            ))}
          </Selecao>
        </Campo>
        <div className="grid grid-cols-2 gap-4">
          <Campo rotulo="Início do bloqueio">
            <Entrada type="datetime-local" required value={valores.inicio} onChange={(e) => alterar('inicio', e.target.value)} />
          </Campo>
          <Campo rotulo="Fim do bloqueio">
            <Entrada type="datetime-local" required min={valores.inicio} value={valores.fim} onChange={(e) => alterar('fim', e.target.value)} />
          </Campo>
        </div>
        <Campo rotulo="Motivo">
          <AreaTexto value={valores.motivo} maxLength={200} onChange={(e) => alterar('motivo', e.target.value)} placeholder="Férias, congresso, folga…" />
        </Campo>
        <Rodape salvando={salvando} aoFechar={aoFechar} />
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- Página

export function HorariosPagina() {
  const [profissional, setProfissional] = useState('todos');
  const [verPassados, setVerPassados] = useState(false);
  const [disponibilidadeEditada, setDisponibilidadeEditada] = useState<Disponibilidade | null | undefined>(undefined);
  const [bloqueioEditado, setBloqueioEditado] = useState<Bloqueio | null | undefined>(undefined);

  const { dados: cadastros } = useDados(async () => {
    const [profissionais, locais] = await Promise.all([
      api.get<Profissional[]>('/api/profissionais?status=ativo'),
      api.get<Local[]>('/api/locais?status=ativo'),
    ]);
    return { profissionais, locais };
  });

  const { dados, carregando, erro, recarregar } = useDados(async () => {
    const filtro = new URLSearchParams({ profissional_id: profissional });
    const [disponibilidades, bloqueios] = await Promise.all([
      api.get<Disponibilidade[]>(`/api/disponibilidades?${filtro}`),
      api.get<Bloqueio[]>(`/api/bloqueios?${filtro}&periodo=${verPassados ? 'todos' : 'futuros'}`),
    ]);
    return { disponibilidades, bloqueios };
  }, [profissional, verPassados]);

  const profissionalPadrao = profissional === 'todos' ? '' : profissional;
  const semDisponibilidade =
    cadastros && dados
      ? cadastros.profissionais.filter(
          (p) => (profissional === 'todos' || p.id === profissional) && !dados.disponibilidades.some((d) => d.profissional_id === p.id),
        )
      : [];

  async function alternarStatus(d: Disponibilidade) {
    const novo = d.status === 'ativo' ? 'inativo' : 'ativo';
    try {
      await api.put(`/api/disponibilidades/${d.id}`, { status: novo });
      toast.success(`Disponibilidade ${novo === 'ativo' ? 'reativada' : 'inativada'}.`);
      recarregar();
    } catch (e) {
      toast.error(mensagemDeErro(e));
    }
  }

  async function remover(caminho: string, texto: string) {
    if (!window.confirm(`Remover ${texto}? O histórico fica registrado na auditoria.`)) return;
    try {
      await api.delete(caminho);
      toast.success('Removido.');
      recarregar();
    } catch (e) {
      toast.error(mensagemDeErro(e));
    }
  }

  const fechar = () => {
    setDisponibilidadeEditada(undefined);
    setBloqueioEditado(undefined);
  };
  const salvo = () => {
    fechar();
    recarregar();
  };

  return (
    <div className="grid gap-6">
      <Cartao>
        <TituloCartao
          titulo="Horários dos profissionais"
          descricao="Disponibilidade semanal por local e bloqueios de agenda. A tela de agendamento só oferece horários dentro da disponibilidade e fora dos bloqueios."
        />
        <div className="flex flex-wrap items-center gap-3 px-5 py-3">
          <Selecao className="w-72" value={profissional} onChange={(e) => setProfissional(e.target.value)} aria-label="Filtrar por profissional">
            <option value="todos">Todos os profissionais</option>
            {cadastros?.profissionais.map((p) => (
              <option key={p.id} value={p.id}>
                {p.nome}
              </option>
            ))}
          </Selecao>
          {semDisponibilidade.length > 0 && (
            <p className="text-xs text-slate-500">
              Sem disponibilidade cadastrada (atendem em todo o expediente do local): {semDisponibilidade.map((p) => p.nome).join(', ')}.
            </p>
          )}
        </div>
      </Cartao>

      {erro && <Erro mensagem={erro} aoTentar={recarregar} />}

      <Cartao>
        <TituloCartao
          titulo="Disponibilidade"
          descricao="Dias e horários de atendimento de cada profissional em cada local."
          acoes={
            <Botao onClick={() => setDisponibilidadeEditada(null)} disabled={!cadastros}>
              <Plus className="size-4" /> Nova disponibilidade
            </Botao>
          }
        />
        {carregando && !dados ? (
          <Carregando />
        ) : dados?.disponibilidades.length === 0 ? (
          <Vazio icone={<Clock className="size-8" />} titulo="Nenhuma disponibilidade cadastrada" texto="Cadastre os dias e horários em que o profissional atende." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-5 py-3 font-medium">Profissional</th>
                  <th className="px-5 py-3 font-medium">Local</th>
                  <th className="px-5 py-3 font-medium">Dias</th>
                  <th className="px-5 py-3 font-medium">Horário</th>
                  <th className="px-5 py-3 font-medium">Status</th>
                  <th className="px-5 py-3 text-right font-medium">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {dados?.disponibilidades.map((d) => (
                  <tr key={d.id} className="hover:bg-slate-50/60">
                    <td className="px-5 py-3 font-medium text-slate-900">{d.profissional_nome}</td>
                    <td className="px-5 py-3">{d.local_nome}</td>
                    <td className="px-5 py-3">{d.dias.map((dia) => DIAS_SEMANA[dia]).join(', ')}</td>
                    <td className="px-5 py-3 tabular-nums">
                      {d.hora_inicio}–{d.hora_fim}
                    </td>
                    <td className="px-5 py-3">
                      <Selo cor={d.status === 'ativo' ? 'verde' : 'cinza'}>{d.status === 'ativo' ? 'Ativa' : 'Inativa'}</Selo>
                    </td>
                    <td className="px-5 py-3">
                      <div className="flex justify-end gap-1">
                        <Botao variante="fantasma" tamanho="p" onClick={() => setDisponibilidadeEditada(d)} title="Editar">
                          <Pencil className="size-4" />
                        </Botao>
                        <Botao variante="fantasma" tamanho="p" onClick={() => alternarStatus(d)} title={d.status === 'ativo' ? 'Inativar' : 'Reativar'}>
                          <Power className={`size-4 ${d.status === 'ativo' ? 'text-amber-600' : 'text-emerald-600'}`} />
                        </Botao>
                        <Botao
                          variante="fantasma"
                          tamanho="p"
                          onClick={() => remover(`/api/disponibilidades/${d.id}`, `a disponibilidade de ${d.profissional_nome}`)}
                          title="Remover"
                        >
                          <Archive className="size-4 text-red-600" />
                        </Botao>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Cartao>

      <Cartao>
        <TituloCartao
          titulo="Bloqueios"
          descricao="Férias, congressos e folgas: nenhum horário é oferecido nesses períodos."
          acoes={
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-sm text-slate-600">
                <input type="checkbox" checked={verPassados} onChange={(e) => setVerPassados(e.target.checked)} />
                Mostrar encerrados
              </label>
              <Botao onClick={() => setBloqueioEditado(null)} disabled={!cadastros}>
                <Plus className="size-4" /> Novo bloqueio
              </Botao>
            </div>
          }
        />
        {carregando && !dados ? (
          <Carregando />
        ) : dados?.bloqueios.length === 0 ? (
          <Vazio icone={<CalendarOff className="size-8" />} titulo="Nenhum bloqueio" texto="Cadastre férias, congressos ou folgas dos profissionais." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-5 py-3 font-medium">Profissional</th>
                  <th className="px-5 py-3 font-medium">Local</th>
                  <th className="px-5 py-3 font-medium">Período</th>
                  <th className="px-5 py-3 font-medium">Motivo</th>
                  <th className="px-5 py-3 text-right font-medium">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {dados?.bloqueios.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-50/60">
                    <td className="px-5 py-3 font-medium text-slate-900">{b.profissional_nome}</td>
                    <td className="px-5 py-3">{b.local_nome ?? <span className="text-slate-500">Todos os locais</span>}</td>
                    <td className="px-5 py-3 tabular-nums">
                      {dataHoraBr(b.inicio)} → {dataHoraBr(b.fim)}
                    </td>
                    <td className="px-5 py-3 text-slate-600">{b.motivo || '—'}</td>
                    <td className="px-5 py-3">
                      <div className="flex justify-end gap-1">
                        <Botao variante="fantasma" tamanho="p" onClick={() => setBloqueioEditado(b)} title="Editar">
                          <Pencil className="size-4" />
                        </Botao>
                        <Botao
                          variante="fantasma"
                          tamanho="p"
                          onClick={() => remover(`/api/bloqueios/${b.id}`, `o bloqueio de ${b.profissional_nome}`)}
                          title="Remover"
                        >
                          <Archive className="size-4 text-red-600" />
                        </Botao>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Cartao>

      {cadastros && disponibilidadeEditada !== undefined && (
        <FormularioDisponibilidade
          item={disponibilidadeEditada}
          cadastros={cadastros}
          profissionalPadrao={profissionalPadrao}
          aoFechar={fechar}
          aoSalvar={salvo}
        />
      )}
      {cadastros && bloqueioEditado !== undefined && (
        <FormularioBloqueio item={bloqueioEditado} cadastros={cadastros} profissionalPadrao={profissionalPadrao} aoFechar={fechar} aoSalvar={salvo} />
      )}
    </div>
  );
}
