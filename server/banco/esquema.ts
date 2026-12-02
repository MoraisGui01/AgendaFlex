import type { Banco } from './conexao.ts';

/**
 * Esquema do banco, o mesmo para SQLite e Supabase.
 * As tabelas são criadas na inicialização se ainda não existirem (migração idempotente).
 * Os nomes e colunas são os mesmos das versões anteriores, então um banco já populado continua funcionando.
 * Datas ficam como texto ISO ("2026-11-26T14:30:00") nos dois bancos.
 *
 * O arquivo supabase/migrations/001_agendaflex.sql é gerado a partir daqui (npm run supabase:sql).
 */

export const TABELAS = [
  'clinicas',
  'locais',
  'profissionais',
  'clientes',
  'procedimentos',
  'agendamentos',
  'atendimento_procedimentos_extras',
  'lista_espera',
  'disponibilidades',
  'bloqueios',
  'logs_auditoria',
  'whatsapp_mensagens',
] as const;

/** CREATE TABLE de todas as tabelas, no dialeto do banco informado. */
export function sqlTabelas(tipo: Banco['tipo']): string {
  const decimal = tipo === 'postgres' ? 'DOUBLE PRECISION' : 'REAL';
  const status = `status TEXT NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo', 'inativo'))`;
  const estadosWhatsapp = `('Aguardando Confirmação', 'Confirmado', 'Cancelado')`;

  return `    CREATE TABLE IF NOT EXISTS clinicas (
      id TEXT PRIMARY KEY,
      nome TEXT NOT NULL,
      cnpj TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS locais (
      id TEXT PRIMARY KEY,
      clinica_id TEXT NOT NULL REFERENCES clinicas(id),
      nome TEXT NOT NULL,
      endereco TEXT NOT NULL,
      horario_func TEXT NOT NULL,
      ${status},
      created_at TEXT NOT NULL,
      deleted_at TEXT NULL
    );

    CREATE TABLE IF NOT EXISTS profissionais (
      id TEXT PRIMARY KEY,
      clinica_id TEXT NOT NULL REFERENCES clinicas(id),
      nome TEXT NOT NULL,
      cpf TEXT NOT NULL,
      registro_conselho TEXT NOT NULL DEFAULT '',
      especialidade TEXT NOT NULL,
      ${status},
      procedimentos_vinculados TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      deleted_at TEXT NULL
    );

    CREATE TABLE IF NOT EXISTS clientes (
      id TEXT PRIMARY KEY,
      clinica_id TEXT NOT NULL REFERENCES clinicas(id),
      nome TEXT NOT NULL,
      whatsapp TEXT NOT NULL,
      nascimento TEXT NOT NULL,
      lgpd_consentimento INTEGER NOT NULL DEFAULT 1 CHECK (lgpd_consentimento IN (0, 1)),
      lgpd_consentimento_em TEXT NOT NULL,
      ${status},
      created_at TEXT NOT NULL,
      deleted_at TEXT NULL
    );

    CREATE TABLE IF NOT EXISTS procedimentos (
      id TEXT PRIMARY KEY,
      clinica_id TEXT NOT NULL REFERENCES clinicas(id),
      nome TEXT NOT NULL,
      duracao_min INTEGER NOT NULL CHECK (duracao_min > 0),
      valor ${decimal} NOT NULL CHECK (valor >= 0),
      orientacoes TEXT NOT NULL DEFAULT '',
      ${status},
      created_at TEXT NOT NULL,
      deleted_at TEXT NULL
    );

    CREATE TABLE IF NOT EXISTS agendamentos (
      id TEXT PRIMARY KEY,
      clinica_id TEXT NOT NULL REFERENCES clinicas(id),
      cliente_id TEXT NOT NULL REFERENCES clientes(id),
      profissional_id TEXT NOT NULL REFERENCES profissionais(id),
      local_id TEXT NOT NULL REFERENCES locais(id),
      procedimento_id TEXT NOT NULL REFERENCES procedimentos(id),
      data_hora_inicio TEXT NOT NULL,
      data_hora_fim TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'agendado' CHECK (status IN ('agendado', 'realizado', 'falta', 'cancelado')),
      whatsapp_status TEXT NOT NULL DEFAULT 'Aguardando Confirmação' CHECK (whatsapp_status IN ${estadosWhatsapp}),
      origem TEXT NOT NULL DEFAULT 'recepcao' CHECK (origem IN ('recepcao', 'whatsapp', 'portal', 'lista_espera')),
      valor_total ${decimal} NOT NULL DEFAULT 0,
      duracao_total_min INTEGER NOT NULL DEFAULT 30,
      observacoes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      deleted_at TEXT NULL,
      CHECK (data_hora_fim > data_hora_inicio)
    );

    CREATE TABLE IF NOT EXISTS atendimento_procedimentos_extras (
      id TEXT PRIMARY KEY,
      agendamento_id TEXT NOT NULL REFERENCES agendamentos(id) ON DELETE CASCADE,
      procedimento_id TEXT NULL REFERENCES procedimentos(id),
      nome_procedimento TEXT NOT NULL,
      duracao_min INTEGER NOT NULL CHECK (duracao_min > 0),
      valor ${decimal} NOT NULL CHECK (valor >= 0),
      adicionado_por TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS lista_espera (
      id TEXT PRIMARY KEY,
      clinica_id TEXT NOT NULL REFERENCES clinicas(id),
      cliente_id TEXT NOT NULL REFERENCES clientes(id),
      profissional_id TEXT NOT NULL REFERENCES profissionais(id),
      procedimento_id TEXT NOT NULL REFERENCES procedimentos(id),
      local_id TEXT NOT NULL REFERENCES locais(id),
      data_desejada TEXT NOT NULL,
      observacoes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'aguardando' CHECK (status IN ('aguardando', 'atendido', 'cancelado')),
      created_at TEXT NOT NULL
    );

    -- RF04: quando cada profissional atende em cada local (dias da semana + faixa de horário)
    CREATE TABLE IF NOT EXISTS disponibilidades (
      id TEXT PRIMARY KEY,
      clinica_id TEXT NOT NULL REFERENCES clinicas(id),
      profissional_id TEXT NOT NULL REFERENCES profissionais(id),
      local_id TEXT NOT NULL REFERENCES locais(id),
      dias TEXT NOT NULL DEFAULT '[]',
      hora_inicio TEXT NOT NULL,
      hora_fim TEXT NOT NULL,
      ${status},
      created_at TEXT NOT NULL,
      deleted_at TEXT NULL,
      CHECK (hora_fim > hora_inicio)
    );

    -- RF04: períodos em que o profissional não atende (férias, congresso...). local_id nulo = todos os locais
    CREATE TABLE IF NOT EXISTS bloqueios (
      id TEXT PRIMARY KEY,
      clinica_id TEXT NOT NULL REFERENCES clinicas(id),
      profissional_id TEXT NOT NULL REFERENCES profissionais(id),
      local_id TEXT NULL REFERENCES locais(id),
      inicio TEXT NOT NULL,
      fim TEXT NOT NULL,
      motivo TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      deleted_at TEXT NULL,
      CHECK (fim > inicio)
    );

    CREATE TABLE IF NOT EXISTS logs_auditoria (
      id TEXT PRIMARY KEY,
      clinica_id TEXT NOT NULL REFERENCES clinicas(id),
      usuario TEXT NOT NULL,
      acao TEXT NOT NULL,
      entidade TEXT NOT NULL,
      entidade_id TEXT NOT NULL,
      detalhes TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS whatsapp_mensagens (
      id TEXT PRIMARY KEY,
      agendamento_id TEXT NOT NULL REFERENCES agendamentos(id) ON DELETE CASCADE,
      telefone TEXT NOT NULL,
      estado TEXT NOT NULL CHECK (estado IN ${estadosWhatsapp}),
      conteudo TEXT NOT NULL,
      direcao TEXT NOT NULL CHECK (direcao IN ('enviada', 'recebida')),
      wamid TEXT NULL,
      entrega TEXT NULL,
      erro TEXT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_agendamentos_inicio ON agendamentos(data_hora_inicio);
    CREATE INDEX IF NOT EXISTS idx_agendamentos_prof ON agendamentos(profissional_id);
    CREATE INDEX IF NOT EXISTS idx_agendamentos_local ON agendamentos(local_id);
    CREATE INDEX IF NOT EXISTS idx_logs_created ON logs_auditoria(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_locais_clinica ON locais(clinica_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_profissionais_clinica ON profissionais(clinica_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_clientes_clinica ON clientes(clinica_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_procedimentos_clinica ON procedimentos(clinica_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_disponibilidades_prof ON disponibilidades(profissional_id);
    CREATE INDEX IF NOT EXISTS idx_bloqueios_prof ON bloqueios(profissional_id, inicio);
  `;
}

/**
 * Proteções que só existem no Supabase (PostgreSQL). Todas podem rodar de novo sem erro.
 *
 * 1. Restrições EXCLUDE: o próprio banco recusa dois agendamentos ativos sobrepostos para o
 *    mesmo profissional ou a mesma sala, mesmo que a gravação venha de fora do servidor
 *    (ex.: a Edge Function do WhatsApp). O servidor transforma a recusa em HTTP 409.
 * 2. Row Level Security sem políticas: o Supabase publica as tabelas do schema "public" na
 *    API REST (chave anon). Como o login do AgendaFlex é pelo Firebase, ninguém deve ler os
 *    dados por esse caminho. Com RLS ligada e nenhuma política, os papéis anon e authenticated
 *    não veem nada; o servidor (usuário postgres, dono das tabelas) e a service_role continuam
 *    com acesso total.
 */
export function sqlExtrasSupabase(): string {
  const tabelas = TABELAS.map((t) => `'${t}'`).join(', ');
  return `
    CREATE SCHEMA IF NOT EXISTS extensions;
    CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;

    -- As datas são texto ISO; a função converte para intervalo de tempo.
    -- IMMUTABLE é seguro porque o formato ISO não depende de configuração de data.
    CREATE OR REPLACE FUNCTION agendaflex_faixa(inicio TEXT, fim TEXT) RETURNS tsrange
      LANGUAGE sql IMMUTABLE STRICT
      SET search_path = ''
      AS $$ SELECT pg_catalog.tsrange(inicio::timestamp, fim::timestamp) $$;

    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agendamentos_sem_choque_profissional') THEN
        ALTER TABLE agendamentos ADD CONSTRAINT agendamentos_sem_choque_profissional
          EXCLUDE USING gist (profissional_id WITH =, agendaflex_faixa(data_hora_inicio, data_hora_fim) WITH &&)
          WHERE (status <> 'cancelado' AND deleted_at IS NULL);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agendamentos_sem_choque_local') THEN
        ALTER TABLE agendamentos ADD CONSTRAINT agendamentos_sem_choque_local
          EXCLUDE USING gist (local_id WITH =, agendaflex_faixa(data_hora_inicio, data_hora_fim) WITH &&)
          WHERE (status <> 'cancelado' AND deleted_at IS NULL);
      END IF;
    END $$;

    DO $$
    DECLARE
      tabela TEXT;
    BEGIN
      FOREACH tabela IN ARRAY ARRAY[${tabelas}] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tabela);
      END LOOP;
    END $$;
  `;
}

export async function criarEsquema(banco: Banco): Promise<void> {
  await banco.script(sqlTabelas(banco.tipo));
  if (banco.tipo === 'postgres') {
    await banco.script(sqlExtrasSupabase());
  }

  // Colunas da WhatsApp Cloud API (wamid, entrega, erro): bancos criados antes delas ganham as colunas aqui.
  // O índice fica fora de sqlTabelas porque, num banco antigo, a coluna ainda não existe naquele ponto.
  for (const coluna of ['wamid', 'entrega', 'erro']) {
    await garantirColuna(banco, 'whatsapp_mensagens', coluna, 'TEXT NULL');
  }
  await banco.script(`CREATE INDEX IF NOT EXISTS idx_whatsapp_wamid ON whatsapp_mensagens(wamid);`);
}

async function garantirColuna(banco: Banco, tabela: string, coluna: string, definicao: string): Promise<void> {
  if (banco.tipo === 'postgres') {
    await banco.script(`ALTER TABLE ${tabela} ADD COLUMN IF NOT EXISTS ${coluna} ${definicao};`);
    return;
  }
  const colunas = await banco.todos<{ name: string }>(`PRAGMA table_info(${tabela})`);
  if (!colunas.some((c) => c.name === coluna)) {
    await banco.script(`ALTER TABLE ${tabela} ADD COLUMN ${coluna} ${definicao};`);
  }
}
