import path from 'node:path';
import express from 'express';
import { criarApi } from './server/app.ts';
import { abrirBanco } from './server/banco/conexao.ts';
import { criarEsquema } from './server/banco/esquema.ts';
import { DONO_ORGANIZACAO_DEMO, PORTA, PRODUCAO, SUPABASE_DB_URL } from './server/config.ts';
import { garantirDonoDemonstracao } from './server/organizacoes.ts';

async function iniciar() {
  const banco = await abrirBanco(SUPABASE_DB_URL);
  await criarEsquema(banco);
  console.log(`[AgendaFlex] Banco: ${banco.tipo === 'postgres' ? 'Supabase (SUPABASE_DB_URL)' : 'SQLite local (agendaflex.db)'}`);
  if (PRODUCAO && banco.tipo === 'sqlite') {
    console.warn('[AgendaFlex] Produção sem SUPABASE_DB_URL: os dados do SQLite somem quando o contêiner reinicia.');
  }
  // Organização de demonstração da primeira versão: ganha o dono configurado, se ainda não tiver
  if (await garantirDonoDemonstracao(banco, DONO_ORGANIZACAO_DEMO)) {
    console.log(`[AgendaFlex] Dono da organização de demonstração: ${DONO_ORGANIZACAO_DEMO}`);
  }

  const app = criarApi(banco);

  if (PRODUCAO) {
    // Em produção o front-end já foi gerado por "npm run build"
    const pastaDist = path.resolve(process.cwd(), 'dist');
    app.use(express.static(pastaDist));
    app.get('*', (_req, res) => res.sendFile(path.join(pastaDist, 'index.html')));
  } else {
    // Em desenvolvimento o Vite serve o React com recarga automática
    const { createServer } = await import('vite');
    const vite = await createServer({ server: { middlewareMode: true }, appType: 'spa' });
    app.use(vite.middlewares);
  }

  const servidor = app.listen(PORTA, '0.0.0.0', () => {
    console.log(`[AgendaFlex] Servidor em http://localhost:${PORTA}`);
  });

  // Cloud Run envia SIGTERM antes de desligar: termina as requisições e fecha o banco
  const desligar = () => {
    servidor.close(() => {
      banco.fechar().finally(() => process.exit(0));
    });
  };
  process.once('SIGTERM', desligar);
  process.once('SIGINT', desligar);
}

iniciar().catch((erro) => {
  console.error('[AgendaFlex] Falha ao iniciar:', erro);
  process.exit(1);
});
