import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';

// Configurações lidas do ambiente (.env no desenvolvimento, Secrets no AI Studio / Cloud Run)

// Porta fixa: é a que o AI Studio / Cloud Run espera para este app
export const PORTA = 3000;
export const PRODUCAO = process.env.NODE_ENV === 'production';

/**
 * Banco de dados:
 * - SUPABASE_DB_URL preenchida → Supabase (PostgreSQL). Use em produção.
 * - vazia → SQLite local no arquivo agendaflex.db. Use no desenvolvimento.
 * DATABASE_URL continua aceita no lugar de SUPABASE_DB_URL, para instalações antigas.
 */
export const SUPABASE_DB_URL = (process.env.SUPABASE_DB_URL || process.env.DATABASE_URL)?.trim() || null;

/**
 * Dono da organização de demonstração criada pela primeira versão do sistema.
 * Se ela ainda não tiver dono, este e-mail é ligado a ela ao iniciar o servidor.
 */
export const DONO_ORGANIZACAO_DEMO = process.env.DONO_ORGANIZACAO_DEMO?.trim().toLowerCase() || null;

// O projeto Firebase é o mesmo usado pelo front-end
const firebaseConfig = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'firebase-applet-config.json'), 'utf8'),
) as { projectId: string };

export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
