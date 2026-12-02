import { abrirBanco } from '../server/banco/conexao.ts';
import { criarEsquema } from '../server/banco/esquema.ts';
import { popularDemonstracao } from '../server/banco/semente.ts';
import { SUPABASE_DB_URL } from '../server/config.ts';
import { chaveDoNome, criarOrganizacao } from '../server/organizacoes.ts';

/**
 * Gera dados de demonstração (locais, profissionais, clientes, procedimentos, agenda e lista de espera)
 * numa organização vazia. Usa o mesmo banco do servidor (SUPABASE_DB_URL ou SQLite local).
 *
 *   npm run demo -- "Nome da organização"
 *       popula uma organização que já existe
 *   npm run demo -- "Nome da organização" --dono email@exemplo.com
 *       cria a organização (com esse dono) se ela ainda não existir, e popula
 */

function lerArgumentos(argv: string[]) {
  const posicionais: string[] = [];
  let dono: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dono') dono = argv[++i];
    else posicionais.push(argv[i]);
  }
  return { nome: posicionais.join(' ').trim(), dono: dono?.trim() };
}

async function principal() {
  const { nome, dono } = lerArgumentos(process.argv.slice(2));
  if (!nome) {
    console.error('Uso: npm run demo -- "Nome da organização" [--dono email@exemplo.com]');
    process.exit(1);
  }

  const banco = await abrirBanco(SUPABASE_DB_URL);
  try {
    await criarEsquema(banco);
    const resultado = await banco.transacao(async (tx) => {
      let org = await tx.um<{ id: string; nome: string; clinica_id: string }>(
        `SELECT o.id, o.nome, c.id AS clinica_id FROM organizacoes o JOIN clinicas c ON c.organizacao_id = o.id WHERE o.nome_chave = ?`,
        [chaveDoNome(nome)],
      );
      let criada = false;
      if (!org) {
        if (!dono) throw new Error(`Organização "${nome}" não encontrada. Use --dono email para criá-la.`);
        const r = await criarOrganizacao(tx, { nome, donoEmail: dono });
        org = { id: r.organizacaoId, nome, clinica_id: r.clinicaId };
        criada = true;
      }
      const ids = await popularDemonstracao(tx, org.clinica_id);
      return { org, criada, total: Object.keys(ids).length };
    });

    console.log(
      `${resultado.criada ? 'Organização criada' : 'Organização encontrada'}: ${resultado.org.nome}. ` +
        `${resultado.total} registros de demonstração gravados.`,
    );
  } catch (erro: any) {
    console.error(`Não foi possível gerar os dados: ${erro?.message ?? erro}`);
    process.exitCode = 1;
  } finally {
    await banco.fechar();
  }
}

principal();
