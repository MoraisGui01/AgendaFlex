import fs from 'node:fs';
import path from 'node:path';
import { sqlExtrasSupabase, sqlTabelas } from '../server/banco/esquema.ts';

/**
 * Gera supabase/migrations/001_agendaflex.sql a partir de server/banco/esquema.ts,
 * para o esquema do Supabase nunca ficar diferente do que o servidor cria.
 *
 * Uso: npm run supabase:sql
 * O arquivo pode ser aplicado com a Supabase CLI (supabase db push) ou colado no SQL Editor.
 * Não é obrigatório: o servidor cria as mesmas tabelas sozinho ao iniciar.
 */

const destino = path.resolve(process.cwd(), 'supabase/migrations/001_agendaflex.sql');

// Tira a indentação das template strings
const limpar = (sql: string) =>
  sql
    .split('\n')
    .map((linha) => linha.replace(/^ {4}/, ''))
    .join('\n')
    .trim();

const conteudo = `-- AgendaFlex: esquema do banco no Supabase (PostgreSQL)
-- ARQUIVO GERADO por "npm run supabase:sql" a partir de server/banco/esquema.ts. Não edite à mão.
--
-- É o mesmo esquema que o servidor cria ao iniciar com SUPABASE_DB_URL, mais:
--   * restrições EXCLUDE que impedem horários sobrepostos no próprio banco;
--   * Row Level Security ligada e sem políticas, fechando as tabelas para a API REST pública
--     (chave anon). O servidor e a Edge Function usam papéis com acesso total.

-- ---------------------------------------------------------------- Tabelas

${limpar(sqlTabelas('postgres'))}

-- ---------------------------------------------------------------- Proteções do Supabase

${limpar(sqlExtrasSupabase())}
`;

fs.writeFileSync(destino, conteudo);
console.log(`Gerado: ${path.relative(process.cwd(), destino)}`);
