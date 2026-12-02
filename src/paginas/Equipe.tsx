import { Mail, Trash2, UserPlus, Users } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { toast } from 'sonner';
import { useAutenticacao } from '@/auth/Autenticacao';
import { api, mensagemDeErro } from '@/lib/api';
import { formatarData } from '@/lib/formato';
import { useDados } from '@/lib/useDados';
import { type MembroEquipe, type PapelOrganizacao, type Profissional, ROTULO_PAPEL } from '@/tipos';
import { Botao, Cartao, Carregando, Entrada, Erro, Selecao, Selo, TituloCartao, Vazio } from '@/ui/componentes';

const COR_PAPEL = { dono: 'azul', membro: 'cinza', profissional: 'verde' } as const;

/**
 * Quem pode entrar na organização. O dono convida por e-mail: quando a pessoa entrar com esse
 * e-mail no Google, a organização já aparece para ela. Membros só veem a lista.
 */
export function EquipePagina() {
  const { organizacao, usuario, recarregarOrganizacoes } = useAutenticacao();
  const ehDono = organizacao?.papel === 'dono';
  const { dados, carregando, erro, recarregar } = useDados(() => api.get<MembroEquipe[]>('/api/equipe'));
  const { dados: profissionais, recarregar: recarregarProfissionais } = useDados(() =>
    api.get<Profissional[]>('/api/profissionais?status=ativo'),
  );
  // Profissionais com e-mail que ainda não estão na equipe
  const semAcesso = (profissionais ?? []).filter((p) => p.email && !dados?.some((m) => m.email === p.email));
  const [email, setEmail] = useState('');
  const [papel, setPapel] = useState<'membro' | 'profissional'>('membro');
  const [convidando, setConvidando] = useState(false);

  async function convidar(e: FormEvent | null, convidado = email, papelConvite = papel) {
    e?.preventDefault();
    setConvidando(true);
    try {
      await api.post('/api/equipe', { email: convidado, papel: papelConvite });
      toast.success(`${convidado} foi convidado(a). Ao entrar com esse e-mail, a organização já aparece.`);
      if (convidado === email) setEmail('');
      recarregar();
      recarregarProfissionais();
    } catch (falha) {
      toast.error(mensagemDeErro(falha));
    } finally {
      setConvidando(false);
    }
  }

  async function mudarPapel(membro: MembroEquipe, novo: PapelOrganizacao) {
    const proprio = membro.email === usuario?.email?.toLowerCase();
    if (proprio && !window.confirm(`Mudar o seu próprio papel para ${ROTULO_PAPEL[novo]}? Você pode perder acesso a esta tela.`)) return;
    try {
      await api.patch(`/api/equipe/${membro.id}/papel`, { papel: novo });
      toast.success(`${membro.email} agora é ${ROTULO_PAPEL[novo].toLowerCase()}.`);
      if (proprio) await recarregarOrganizacoes();
      else recarregar();
    } catch (falha) {
      toast.error(mensagemDeErro(falha));
    }
  }

  async function remover(membro: MembroEquipe) {
    const proprio = membro.email === usuario?.email?.toLowerCase();
    const aviso = proprio
      ? 'Sair desta organização? Você perde o acesso a ela.'
      : `Remover ${membro.email} da equipe? A pessoa perde o acesso a esta organização.`;
    if (!window.confirm(aviso)) return;
    try {
      await api.delete(`/api/equipe/${membro.id}`);
      toast.success(proprio ? 'Você saiu da organização.' : `${membro.email} foi removido(a).`);
      if (proprio) await recarregarOrganizacoes();
      else recarregar();
    } catch (falha) {
      toast.error(mensagemDeErro(falha));
    }
  }

  return (
    <Cartao>
      <TituloCartao titulo="Equipe" descricao={`Pessoas com acesso a ${organizacao?.nome ?? 'esta organização'}.`} />

      {ehDono && (
        <form onSubmit={convidar} className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-5 py-4">
          <div className="relative min-w-64 flex-1">
            <Mail className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
            <Entrada
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="email@exemplo.com (conta Google)"
              className="pl-9"
            />
          </div>
          <Selecao value={papel} onChange={(e) => setPapel(e.target.value as typeof papel)} className="w-44" aria-label="Papel">
            <option value="membro">Membro (acesso completo)</option>
            <option value="profissional">Profissional (só a própria agenda)</option>
          </Selecao>
          <Botao type="submit" carregando={convidando}>
            <UserPlus className="size-4" /> Convidar
          </Botao>
          <p className="w-full text-xs text-slate-500">
            Profissional vê só os próprios atendimentos, registra presença ou falta e edita o próprio cadastro. O e-mail precisa
            estar cadastrado em Profissionais.
          </p>
        </form>
      )}

      {carregando && !dados ? (
        <Carregando />
      ) : erro || !dados ? (
        <Erro mensagem={erro ?? 'Não foi possível carregar a equipe.'} aoTentar={recarregar} />
      ) : dados.length === 0 ? (
        <Vazio icone={<Users className="size-6" />} titulo="Ninguém na equipe" />
      ) : (
        <ul className="divide-y divide-slate-100">
          {dados.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-slate-900">
                  {m.profissional_nome ? `${m.profissional_nome} · ` : ''}
                  {m.email}
                </p>
                <p className="text-xs text-slate-500">
                  Desde {formatarData(m.created_at.slice(0, 10))}
                  {m.convidado_por !== 'Sistema' && ` · convidado(a) por ${m.convidado_por}`}
                </p>
              </div>
              {ehDono ? (
                <Selecao
                  value={m.papel}
                  onChange={(e) => mudarPapel(m, e.target.value as PapelOrganizacao)}
                  className="h-8 w-36"
                  aria-label={`Papel de ${m.email}`}
                >
                  <option value="dono">Dono</option>
                  <option value="membro">Membro</option>
                  <option value="profissional" disabled={!m.profissional_id}>
                    Profissional
                  </option>
                </Selecao>
              ) : (
                <Selo cor={COR_PAPEL[m.papel]}>{ROTULO_PAPEL[m.papel]}</Selo>
              )}
              {ehDono && (
                <Botao variante="fantasma" tamanho="p" onClick={() => remover(m)} title="Remover da equipe">
                  <Trash2 className="size-4" />
                </Botao>
              )}
            </li>
          ))}
        </ul>
      )}

      {semAcesso.length > 0 && (
        <div className="border-t border-slate-100">
          <p className="px-5 pt-4 text-sm font-medium text-slate-700">Profissionais sem acesso ao sistema</p>
          <ul className="divide-y divide-slate-100">
            {semAcesso.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-slate-900">{p.nome}</p>
                  <p className="text-xs text-slate-500">{p.email}</p>
                </div>
                {ehDono && (
                  <Botao variante="secundario" tamanho="p" carregando={convidando} onClick={() => convidar(null, p.email!, 'profissional')}>
                    <UserPlus className="size-4" /> Convidar como profissional
                  </Botao>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Cartao>
  );
}
