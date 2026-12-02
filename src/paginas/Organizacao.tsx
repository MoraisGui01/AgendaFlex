import { type FormEvent, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useAutenticacao } from '@/auth/Autenticacao';
import { api, mensagemDeErro } from '@/lib/api';
import { formatarData, mascaraCnpj } from '@/lib/formato';
import { useDados } from '@/lib/useDados';
import type { DadosOrganizacao } from '@/tipos';
import { Botao, Campo, Cartao, Carregando, Entrada, Erro, TituloCartao } from '@/ui/componentes';

/** Nome da organização (único no sistema), nome e CNPJ da clínica. Só o dono altera. */
export function OrganizacaoPagina() {
  const { recarregarOrganizacoes } = useAutenticacao();
  const { dados, carregando, erro, recarregar } = useDados(() => api.get<DadosOrganizacao>('/api/organizacao'));
  const [valores, setValores] = useState({ nome: '', clinica_nome: '', cnpj: '' });
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    if (dados) setValores({ nome: dados.nome, clinica_nome: dados.clinica_nome, cnpj: dados.cnpj ?? '' });
  }, [dados]);

  if (carregando && !dados) return <Carregando />;
  if (erro || !dados) return <Erro mensagem={erro ?? 'Não foi possível carregar a organização.'} aoTentar={recarregar} />;

  const ehDono = dados.papel === 'dono';

  async function salvar(e: FormEvent) {
    e.preventDefault();
    setSalvando(true);
    try {
      await api.put('/api/organizacao', valores);
      await recarregarOrganizacoes();
      toast.success('Dados da organização salvos.');
      recarregar();
    } catch (falha) {
      toast.error(mensagemDeErro(falha));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <Cartao className="max-w-2xl">
      <TituloCartao
        titulo="Organização"
        descricao={`Criada em ${formatarData(dados.created_at.slice(0, 10))}.${ehDono ? '' : ' Só o dono pode alterar estes dados.'}`}
      />
      <form onSubmit={salvar} className="grid gap-4 p-5">
        <Campo rotulo="Nome da organização (único no AgendaFlex)">
          <Entrada required minLength={3} maxLength={80} disabled={!ehDono} value={valores.nome} onChange={(e) => setValores({ ...valores, nome: e.target.value })} />
        </Campo>
        <Campo rotulo="Nome da clínica">
          <Entrada required minLength={2} maxLength={120} disabled={!ehDono} value={valores.clinica_nome} onChange={(e) => setValores({ ...valores, clinica_nome: e.target.value })} />
        </Campo>
        <Campo rotulo="CNPJ (opcional)">
          <Entrada
            disabled={!ehDono}
            inputMode="numeric"
            value={valores.cnpj}
            onChange={(e) => setValores({ ...valores, cnpj: mascaraCnpj(e.target.value) })}
            placeholder="00.000.000/0000-00"
          />
        </Campo>
        {ehDono && (
          <div className="flex justify-end">
            <Botao type="submit" carregando={salvando}>
              Salvar
            </Botao>
          </div>
        )}
      </form>
    </Cartao>
  );
}
