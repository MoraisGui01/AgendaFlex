import { Building2, CalendarDays, ChevronRight, LogOut, Plus } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useAutenticacao } from '@/auth/Autenticacao';
import { mensagemDeErro } from '@/lib/api';
import { mascaraCnpj } from '@/lib/formato';
import { Botao, Campo, Entrada, Selo } from '@/ui/componentes';

/**
 * Depois do login, antes de entrar no sistema:
 * - sem nenhuma organização (primeiro acesso) → formulário para criar a sua;
 * - com uma ou mais → lista para escolher (como dono ou convidado), com a opção de criar outra.
 */
export function EscolhaDeOrganizacao() {
  const { usuario, organizacoes, escolher, sair } = useAutenticacao();
  const [criando, setCriando] = useState(false);
  const primeiroAcesso = organizacoes.length === 0;

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-azul-900 to-azul-700 p-4">
      <div className="w-full max-w-lg rounded-2xl bg-white p-8 shadow-2xl">
        <div className="flex items-center gap-2 text-azul-900">
          <CalendarDays className="size-7" />
          <span className="text-2xl font-bold">AgendaFlex</span>
        </div>
        <p className="mt-2 text-sm text-slate-500">Entrou como {usuario?.email}.</p>

        {primeiroAcesso || criando ? (
          <FormularioOrganizacao primeiroAcesso={primeiroAcesso} aoCancelar={primeiroAcesso ? undefined : () => setCriando(false)} />
        ) : (
          <>
            <h1 className="mt-8 text-lg font-semibold text-slate-900">Escolha a organização</h1>
            <p className="mt-1 text-sm text-slate-500">Você faz parte de mais de uma. Cada uma tem a própria agenda e cadastros.</p>
            <ul className="mt-5 space-y-2">
              {organizacoes.map((o) => (
                <li key={o.id}>
                  <button
                    type="button"
                    onClick={() => escolher(o)}
                    className="flex w-full items-center gap-3 rounded-xl border border-slate-200 px-4 py-3 text-left transition-colors hover:border-azul-500 hover:bg-azul-50"
                  >
                    <Building2 className="size-5 shrink-0 text-azul-700" />
                    <span className="flex-1 font-medium text-slate-900">{o.nome}</span>
                    <Selo cor={o.papel === 'dono' ? 'azul' : o.papel === 'profissional' ? 'verde' : 'cinza'}>
                      {o.papel === 'dono' ? 'Dono' : o.papel === 'profissional' ? 'Profissional' : 'Convidado'}
                    </Selo>
                    <ChevronRight className="size-4 text-slate-400" />
                  </button>
                </li>
              ))}
            </ul>
            <Botao variante="secundario" className="mt-4 w-full" onClick={() => setCriando(true)}>
              <Plus className="size-4" /> Criar nova organização
            </Botao>
          </>
        )}

        <Botao variante="fantasma" tamanho="p" className="mt-6" onClick={sair}>
          <LogOut className="size-4" /> Sair da conta
        </Botao>
      </div>
    </div>
  );
}

function FormularioOrganizacao({ primeiroAcesso, aoCancelar }: { primeiroAcesso: boolean; aoCancelar?: () => void }) {
  const { criarOrganizacao } = useAutenticacao();
  const [nome, setNome] = useState('');
  const [clinicaNome, setClinicaNome] = useState('');
  const [cnpj, setCnpj] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function enviar(e: FormEvent) {
    e.preventDefault();
    setSalvando(true);
    setErro(null);
    try {
      await criarOrganizacao({ nome, clinica_nome: clinicaNome || undefined, cnpj: cnpj || undefined });
    } catch (falha) {
      setErro(mensagemDeErro(falha));
      setSalvando(false);
    }
  }

  return (
    <form onSubmit={enviar} className="mt-8 grid gap-4">
      <div>
        <h1 className="text-lg font-semibold text-slate-900">{primeiroAcesso ? 'Crie sua organização' : 'Nova organização'}</h1>
        <p className="mt-1 text-sm text-slate-500">
          {primeiroAcesso
            ? 'Primeiro acesso: sua organização guarda a agenda, os atendimentos, os locais e os procedimentos da sua clínica. Se alguém te convidou, peça para usar este mesmo e-mail.'
            : 'Ela começa vazia, com você como dono. Você continua nas organizações em que já está.'}
        </p>
      </div>
      <Campo rotulo="Nome da organização">
        <Entrada required minLength={3} maxLength={80} autoFocus value={nome} onChange={(e) => setNome(e.target.value)} placeholder="Ex.: Clínica Bem-Estar" />
      </Campo>
      <Campo rotulo="Nome da clínica (opcional)">
        <Entrada value={clinicaNome} maxLength={120} onChange={(e) => setClinicaNome(e.target.value)} placeholder={nome || 'Igual ao nome da organização'} />
      </Campo>
      <Campo rotulo="CNPJ (opcional)">
        <Entrada value={cnpj} inputMode="numeric" onChange={(e) => setCnpj(mascaraCnpj(e.target.value))} placeholder="00.000.000/0000-00" />
      </Campo>
      {erro && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{erro}</p>}
      <div className="flex justify-end gap-2">
        {aoCancelar && (
          <Botao variante="secundario" onClick={aoCancelar}>
            Voltar
          </Botao>
        )}
        <Botao type="submit" carregando={salvando}>
          Criar organização
        </Botao>
      </div>
    </form>
  );
}
