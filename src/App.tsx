import { Loader2 } from 'lucide-react';
import type { ComponentType } from 'react';
import { Toaster } from 'sonner';
import { ProvedorAutenticacao, useAutenticacao } from './auth/Autenticacao';
import { Estrutura } from './layout/Estrutura';
import { ProvedorNavegacao, useNavegacao } from './navegacao';
import { AgendaPagina } from './paginas/Agenda';
import { MeuCadastroPagina, MinhaAgendaPagina } from './paginas/AreaProfissional';
import { AtendimentoPagina } from './paginas/Atendimento';
import { EquipePagina } from './paginas/Equipe';
import { ClientesPagina, LocaisPagina, ProcedimentosPagina, ProfissionaisPagina } from './paginas/cadastros';
import { HorariosPagina } from './paginas/Horarios';
import { InicioPagina } from './paginas/Inicio';
import { LoginPagina } from './paginas/Login';
import { OrganizacaoPagina } from './paginas/Organizacao';
import { EscolhaDeOrganizacao } from './paginas/Organizacoes';
import { RelatoriosPagina } from './paginas/Relatorios';

const PAGINAS: Record<string, ComponentType> = {
  '/admin': InicioPagina,
  '/agenda': AgendaPagina,
  '/atendimento': AtendimentoPagina,
  '/relatorios': RelatoriosPagina,
  '/admin/locais': LocaisPagina,
  '/admin/profissionais': ProfissionaisPagina,
  '/admin/clientes': ClientesPagina,
  '/admin/procedimentos': ProcedimentosPagina,
  '/admin/equipe': EquipePagina,
  '/admin/organizacao': OrganizacaoPagina,
  '/admin/horarios': HorariosPagina,
};

// Papel profissional: só a própria agenda e o próprio cadastro (o servidor também bloqueia o resto)
const PAGINAS_PROFISSIONAL: Record<string, ComponentType> = {
  '/minha-agenda': MinhaAgendaPagina,
  '/meu-cadastro': MeuCadastroPagina,
};

function Conteudo() {
  const { usuario, verificando, organizacao } = useAutenticacao();
  const { caminho } = useNavegacao();

  if (verificando) {
    return (
      <div className="flex min-h-screen items-center justify-center gap-2 text-slate-500">
        <Loader2 className="size-5 animate-spin" /> Verificando sessão…
      </div>
    );
  }
  if (!usuario) return <LoginPagina />;
  // Primeiro acesso cria a organização; com mais de uma, a pessoa escolhe em qual entrar
  if (!organizacao) return <EscolhaDeOrganizacao />;

  const Pagina =
    organizacao.papel === 'profissional'
      ? (PAGINAS_PROFISSIONAL[caminho] ?? MinhaAgendaPagina)
      : (PAGINAS[caminho] ?? InicioPagina);
  return (
    <Estrutura>
      {/* key: trocar de organização remonta a página e recarrega os dados */}
      <Pagina key={organizacao.id} />
    </Estrutura>
  );
}

export default function App() {
  return (
    <ProvedorAutenticacao>
      <ProvedorNavegacao>
        <Conteudo />
      </ProvedorNavegacao>
      <Toaster position="top-right" richColors closeButton />
    </ProvedorAutenticacao>
  );
}
