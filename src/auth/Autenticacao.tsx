import { onAuthStateChanged, type User } from 'firebase/auth';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { api, definirOrganizacao, mensagemDeErro, quandoPerderAcesso } from '@/lib/api';
import { auth, entrarComGoogle, sairDoGoogle } from '@/lib/firebase';
import type { Organizacao } from '@/tipos';

export interface NovaOrganizacao {
  nome: string;
  clinica_nome?: string;
  cnpj?: string;
}

interface Contexto {
  usuario: User | null;
  verificando: boolean;
  entrando: boolean;
  erro: string | null;
  entrar: () => Promise<void>;
  sair: () => Promise<void>;
  /** Organizações em que a conta é dona ou convidada */
  organizacoes: Organizacao[];
  /** Organização escolhida; null = mostrar a escolha (ou a criação, se não houver nenhuma) */
  organizacao: Organizacao | null;
  escolher: (organizacao: Organizacao) => void;
  /** Volta para a lista de organizações */
  trocar: () => void;
  criarOrganizacao: (dados: NovaOrganizacao) => Promise<void>;
  recarregarOrganizacoes: () => Promise<void>;
}

const ContextoAuth = createContext<Contexto | null>(null);

// A última organização escolhida é lembrada por conta, para entrar direto nela na próxima vez
const chaveLembrada = (uid: string) => `agendaflex:organizacao:${uid}`;

function traduzirErroFirebase(erro: unknown): string {
  const codigo = (erro as { code?: string })?.code ?? '';
  const mensagens: Record<string, string> = {
    'auth/popup-closed-by-user': 'A janela do Google foi fechada antes de concluir o login.',
    'auth/popup-blocked': 'O navegador bloqueou a janela do Google. Libere pop-ups para este site.',
    'auth/cancelled-popup-request': 'O login anterior foi cancelado. Tente de novo.',
    'auth/network-request-failed': 'Sem conexão com o Google. Verifique sua internet.',
    'auth/unauthorized-domain': 'Este endereço ainda não foi autorizado no Firebase Authentication.',
  };
  return mensagens[codigo] ?? 'Não foi possível entrar com o Google. Tente novamente.';
}

/** Organização que abre sozinha: a lembrada, se ainda houver vínculo; senão a única que existir. */
function escolhaAutomatica(uid: string, lista: Organizacao[]): Organizacao | null {
  const lembrada = localStorage.getItem(chaveLembrada(uid));
  return lista.find((o) => o.id === lembrada) ?? (lista.length === 1 ? lista[0] : null);
}

export function ProvedorAutenticacao({ children }: { children: ReactNode }) {
  const [usuario, setUsuario] = useState<User | null>(null);
  const [verificando, setVerificando] = useState(true);
  const [entrando, setEntrando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [organizacoes, setOrganizacoes] = useState<Organizacao[]>([]);
  const [organizacao, setOrganizacao] = useState<Organizacao | null>(null);
  // Login acabou de acontecer: o LOGIN_GOOGLE é auditado ao entrar na organização
  const loginPendente = useRef(false);

  const escolher = useCallback((escolhida: Organizacao) => {
    definirOrganizacao(escolhida.id);
    const uid = auth.currentUser?.uid;
    if (uid) localStorage.setItem(chaveLembrada(uid), escolhida.id);
    setOrganizacao(escolhida);
    if (loginPendente.current) {
      loginPendente.current = false;
      api.post('/api/auth/audit', { evento: 'LOGIN_GOOGLE' }).catch(() => undefined);
    }
  }, []);

  const trocar = useCallback(() => {
    definirOrganizacao(null);
    const uid = auth.currentUser?.uid;
    if (uid) localStorage.removeItem(chaveLembrada(uid));
    setOrganizacao(null);
  }, []);

  const buscarOrganizacoes = useCallback(async () => {
    const resposta = await api.get<{ organizacoes: Organizacao[] }>('/api/auth/me');
    setOrganizacoes(resposta.organizacoes);
    return resposta.organizacoes;
  }, []);

  const recarregarOrganizacoes = useCallback(async () => {
    const lista = await buscarOrganizacoes();
    // Saiu da organização atual (foi removido da equipe): volta para a escolha
    setOrganizacao((atual) => {
      if (!atual) return atual;
      const ainda = lista.find((o) => o.id === atual.id);
      if (!ainda) definirOrganizacao(null);
      return ainda ?? null;
    });
  }, [buscarOrganizacoes]);

  useEffect(() => {
    quandoPerderAcesso(() => {
      toast.error('Você não faz mais parte desta organização.');
      recarregarOrganizacoes().catch(() => undefined);
    });
    return () => quandoPerderAcesso(null);
  }, [recarregarOrganizacoes]);

  useEffect(
    () =>
      onAuthStateChanged(auth, async (contaGoogle) => {
        definirOrganizacao(null);
        setOrganizacao(null);
        setOrganizacoes([]);
        if (contaGoogle) {
          try {
            const lista = await buscarOrganizacoes();
            const automatica = escolhaAutomatica(contaGoogle.uid, lista);
            if (automatica) escolher(automatica);
          } catch (e) {
            setErro(mensagemDeErro(e));
            toast.error(mensagemDeErro(e));
          }
        }
        setUsuario(contaGoogle);
        setVerificando(false);
      }),
    [buscarOrganizacoes, escolher],
  );

  const entrar = useCallback(async () => {
    setEntrando(true);
    setErro(null);
    loginPendente.current = true;
    try {
      const credencial = await entrarComGoogle();
      const primeiroNome = (credencial.user.displayName ?? credencial.user.email ?? '').split(' ')[0];
      toast.success(`Bem-vindo(a), ${primeiroNome}!`);
    } catch (e) {
      loginPendente.current = false;
      const mensagem = traduzirErroFirebase(e);
      setErro(mensagem);
      toast.error(mensagem);
    } finally {
      setEntrando(false);
    }
  }, []);

  const sair = useCallback(async () => {
    if (organizacao) await api.post('/api/auth/audit', { evento: 'LOGOFF_GOOGLE' }).catch(() => undefined);
    definirOrganizacao(null);
    await sairDoGoogle();
    toast.success('Sessão encerrada.');
  }, [organizacao]);

  const criarOrganizacao = useCallback(
    async (dados: NovaOrganizacao) => {
      const criada = await api.post<Organizacao>('/api/organizacoes', dados);
      await buscarOrganizacoes();
      escolher(criada);
      toast.success(`Organização "${criada.nome}" criada.`);
    },
    [buscarOrganizacoes, escolher],
  );

  const valor = useMemo(
    () => ({
      usuario, verificando, entrando, erro, entrar, sair,
      organizacoes, organizacao, escolher, trocar, criarOrganizacao, recarregarOrganizacoes,
    }),
    [usuario, verificando, entrando, erro, entrar, sair, organizacoes, organizacao, escolher, trocar, criarOrganizacao, recarregarOrganizacoes],
  );
  return <ContextoAuth.Provider value={valor}>{children}</ContextoAuth.Provider>;
}

export function useAutenticacao(): Contexto {
  const contexto = useContext(ContextoAuth);
  if (!contexto) throw new Error('useAutenticacao precisa estar dentro de ProvedorAutenticacao');
  return contexto;
}
