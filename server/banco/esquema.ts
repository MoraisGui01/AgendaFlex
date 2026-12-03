import crypto from 'node:crypto';
import { chaveDoNome } from '../organizacoes.ts';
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
  'migracoes',
  'organizacoes',
  'organizacao_usuarios',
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

  return `    CREATE TABLE IF NOT EXISTS migracoes (
      id TEXT PRIMARY KEY,
      aplicada_em TEXT NOT NULL
    );

    -- Tenant: cada organização tem uma clínica e uma equipe
    CREATE TABLE IF NOT EXISTS organizacoes (
      id TEXT PRIMARY KEY,
      nome TEXT NOT NULL,
      -- nome em minúsculas, sem acentos e com espaços normalizados: garante o nome único
      nome_chave TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );

${SQL_ORGANIZACAO_USUARIOS('organizacao_usuarios')}

${SQL_CLINICAS('clinicas')}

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
      email TEXT NULL,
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

    -- RF04: quando cada profissional atende em cada local (datas do calendário + faixa de horário)
    CREATE TABLE IF NOT EXISTS disponibilidades (
      id TEXT PRIMARY KEY,
      clinica_id TEXT NOT NULL REFERENCES clinicas(id),
      profissional_id TEXT NOT NULL REFERENCES profissionais(id),
      local_id TEXT NOT NULL REFERENCES locais(id),
      datas TEXT NOT NULL DEFAULT '[]',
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
    CREATE INDEX IF NOT EXISTS idx_organizacao_usuarios_email ON organizacao_usuarios(email);
    CREATE INDEX IF NOT EXISTS idx_disponibilidades_prof ON disponibilidades(profissional_id);
    CREATE INDEX IF NOT EXISTS idx_bloqueios_prof ON bloqueios(profissional_id, inicio);
  `;
}

/** Tabela clinicas no formato atual: uma por organização, CNPJ opcional e único. */
/**
 * Equipe: e-mail + papel. dono e membro usam o sistema todo; profissional só vê a própria agenda e
 * o próprio cadastro (ligado pelo e-mail ao registro em profissionais).
 */
function SQL_ORGANIZACAO_USUARIOS(nomeTabela: string): string {
  return `
    CREATE TABLE IF NOT EXISTS ${nomeTabela} (
      id TEXT PRIMARY KEY,
      organizacao_id TEXT NOT NULL REFERENCES organizacoes(id),
      email TEXT NOT NULL,
      papel TEXT NOT NULL CHECK (papel IN ('dono', 'membro', 'profissional')),
      convidado_por TEXT NOT NULL,
      created_at TEXT NOT NULL,
      removido_em TEXT NULL,
      UNIQUE (organizacao_id, email)
    );`;
}

function SQL_CLINICAS(nomeTabela: string): string {
  return `    CREATE TABLE IF NOT EXISTS ${nomeTabela} (
      id TEXT PRIMARY KEY,
      organizacao_id TEXT NOT NULL UNIQUE REFERENCES organizacoes(id),
      nome TEXT NOT NULL,
      cnpj TEXT NULL UNIQUE,
      created_at TEXT NOT NULL
    );`;
}

/**
 * Proteções que só existem no Supabase (PostgreSQL). Todas podem rodar de novo sem erro.
 *
 * 1. Restrições EXCLUDE: o próprio banco recusa dois agendamentos ativos sobrepostos para o
 *    mesmo profissional ou a mesma sala, mesmo que a gravação venha de fora do servidor
 *    (ex.: o webhook do WhatsApp). O servidor transforma a recusa em HTTP 409.
 * 2. Row Level Security sem políticas: o Supabase publica as tabelas do schema "public" na
 *    API REST (chave anon). Como o login do AgendaFlex é pelo Firebase, ninguém deve ler os
 *    dados por esse caminho. Com RLS ligada e nenhuma política, os papéis anon e authenticated
 *    não veem nada; o servidor (usuário postgres, dono das tabelas) e a service_role continuam
 *    com acesso total.
 */
export function sqlExtrasSupabase(): string {
  const tabelas = TABELAS.map((t) => `'${t}'`).join(', ');
  return `
    -- Índice de colunas acrescentadas por migração (aqui para constar também no SQL gerado)
    CREATE INDEX IF NOT EXISTS idx_profissionais_email ON profissionais(clinica_id, email);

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
  await aplicarMigracoes(banco);
  if (banco.tipo === 'postgres') {
    await banco.script(sqlExtrasSupabase());
  }
}

// ---------------------------------------------------------------------------------------------
// Migrações: ajustes em bancos criados por versões anteriores. Cada uma roda uma vez por banco.
// Num banco novo, sqlTabelas já cria tudo no formato atual e as migrações não mudam nada.
// ---------------------------------------------------------------------------------------------

interface Migracao {
  id: string;
  executar(banco: Banco): Promise<void>;
}

const MIGRACOES: Migracao[] = [
  {
    // Colunas da WhatsApp Cloud API (wamid, entrega, erro) em bancos criados antes delas
    id: '000_whatsapp_cloud_api',
    async executar(banco) {
      for (const coluna of ['wamid', 'entrega', 'erro']) {
        await garantirColuna(banco, 'whatsapp_mensagens', coluna, 'TEXT NULL');
      }
      await banco.script(`CREATE INDEX IF NOT EXISTS idx_whatsapp_wamid ON whatsapp_mensagens(wamid);`);
    },
  },
  {
    // Multi-tenant: clinicas passa a pertencer a uma organização, e o CNPJ fica opcional
    id: '001_organizacoes',
    executar: migrarParaOrganizacoes,
  },
  {
    // Profissional ganha e-mail: é por ele que o profissional se liga a um membro da Equipe
    id: '002_email_profissionais',
    async executar(banco) {
      await garantirColuna(banco, 'profissionais', 'email', 'TEXT NULL');
      await banco.script(`CREATE INDEX IF NOT EXISTS idx_profissionais_email ON profissionais(clinica_id, email);`);
    },
  },
  {
    // Novo papel na equipe: profissional (acesso restrito à própria agenda e ao próprio cadastro)
    id: '003_papel_profissional',
    executar: permitirPapelProfissional,
  },
  {
    // RF04: disponibilidade passa de dias da semana para datas do calendário (lista JSON de AAAA-MM-DD).
    // A coluna antiga "dias" fica no banco, sem uso.
    id: '004_disponibilidade_por_datas',
    async executar(banco) {
      await garantirColuna(banco, 'disponibilidades', 'datas', "TEXT NOT NULL DEFAULT '[]'");
      await converterDiasDaSemanaEmDatas(banco);
    },
  },
];

/**
 * Registros antigos (dias da semana) viram as datas correspondentes do mês atual e do próximo,
 * para a agenda não ficar vazia depois da atualização. Só mexe em quem ainda não tem datas.
 */
async function converterDiasDaSemanaEmDatas(banco: Banco): Promise<void> {
  if (!(await colunaExiste(banco, 'disponibilidades', 'dias'))) return;
  const antigas = await banco.todos<{ id: string; dias: string }>(
    `SELECT id, dias FROM disponibilidades WHERE datas = '[]' AND dias <> '[]' AND deleted_at IS NULL`,
  );
  const hoje = new Date();
  for (const { id, dias } of antigas) {
    const semana: number[] = JSON.parse(dias);
    const datas: string[] = [];
    for (let d = new Date(hoje.getFullYear(), hoje.getMonth(), 1); d < new Date(hoje.getFullYear(), hoje.getMonth() + 2, 1); d.setDate(d.getDate() + 1)) {
      if (semana.includes(d.getDay())) {
        datas.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
      }
    }
    await banco.executar(`UPDATE disponibilidades SET datas = ? WHERE id = ?`, [JSON.stringify(datas), id]);
  }
}

async function permitirPapelProfissional(banco: Banco): Promise<void> {
  if (banco.tipo === 'postgres') {
    await banco.script(`
      ALTER TABLE organizacao_usuarios DROP CONSTRAINT IF EXISTS organizacao_usuarios_papel_check;
      ALTER TABLE organizacao_usuarios ADD CONSTRAINT organizacao_usuarios_papel_check
        CHECK (papel IN ('dono', 'membro', 'profissional'));
    `);
    return;
  }
  // SQLite: tabela criada já com o papel novo não precisa de nada
  const tabela = await banco.um<{ sql: string }>(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'organizacao_usuarios'`);
  if (tabela?.sql.includes("'profissional'")) return;

  // Mesmo procedimento da 001: reconstrói a tabela com a nova restrição
  await banco.script('PRAGMA foreign_keys = OFF');
  try {
    await banco.transacao(async (tx) => {
      await tx.script(SQL_ORGANIZACAO_USUARIOS('organizacao_usuarios_nova'));
      await tx.script(`
        INSERT INTO organizacao_usuarios_nova (id, organizacao_id, email, papel, convidado_por, created_at, removido_em)
          SELECT id, organizacao_id, email, papel, convidado_por, created_at, removido_em FROM organizacao_usuarios;
        DROP TABLE organizacao_usuarios;
        ALTER TABLE organizacao_usuarios_nova RENAME TO organizacao_usuarios;
        CREATE INDEX IF NOT EXISTS idx_organizacao_usuarios_email ON organizacao_usuarios(email);
      `);
      const quebradas = await tx.todos(`PRAGMA foreign_key_check`);
      if (quebradas.length > 0) throw new Error(`Migração 003: ${quebradas.length} referência(s) quebrada(s).`);
    });
  } finally {
    await banco.script('PRAGMA foreign_keys = ON');
  }
}

async function aplicarMigracoes(banco: Banco): Promise<void> {
  const aplicadas = new Set((await banco.todos<{ id: string }>(`SELECT id FROM migracoes`)).map((m) => m.id));
  for (const migracao of MIGRACOES) {
    if (aplicadas.has(migracao.id)) continue;
    await migracao.executar(banco);
    await banco.executar(`INSERT INTO migracoes (id, aplicada_em) VALUES (?, ?)`, [migracao.id, new Date().toISOString()]);
    console.log(`[AgendaFlex] Migração aplicada: ${migracao.id}`);
  }
}

async function colunaExiste(banco: Banco, tabela: string, coluna: string): Promise<boolean> {
  if (banco.tipo === 'postgres') {
    const linha = await banco.um(
      `SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ? AND column_name = ?`,
      [tabela, coluna],
    );
    return Boolean(linha);
  }
  const colunas = await banco.todos<{ name: string }>(`PRAGMA table_info(${tabela})`);
  return colunas.some((c) => c.name === coluna);
}

/** Cria uma organização para cada clínica antiga, com nome único. Devolve clinica_id → organizacao_id. */
async function organizacoesParaClinicasAntigas(tx: Banco): Promise<Map<string, string>> {
  const mapa = new Map<string, string>();
  const clinicas = await tx.todos<{ id: string; nome: string; created_at: string }>(`SELECT id, nome, created_at FROM clinicas ORDER BY created_at`);
  for (const clinica of clinicas) {
    let nome = clinica.nome;
    for (let n = 2; await tx.um(`SELECT id FROM organizacoes WHERE nome_chave = ?`, [chaveDoNome(nome)]); n++) {
      nome = `${clinica.nome} ${n}`;
    }
    const organizacaoId = crypto.randomUUID();
    await tx.executar(`INSERT INTO organizacoes (id, nome, nome_chave, created_at) VALUES (?, ?, ?, ?)`, [
      organizacaoId, nome, chaveDoNome(nome), clinica.created_at,
    ]);
    mapa.set(clinica.id, organizacaoId);
  }
  return mapa;
}

async function migrarParaOrganizacoes(banco: Banco): Promise<void> {
  // Banco criado já no formato novo: nada a fazer
  if (await colunaExiste(banco, 'clinicas', 'organizacao_id')) return;

  if (banco.tipo === 'postgres') {
    await banco.transacao(async (tx) => {
      await tx.script(`ALTER TABLE clinicas ADD COLUMN organizacao_id TEXT REFERENCES organizacoes(id);`);
      const mapa = await organizacoesParaClinicasAntigas(tx);
      for (const [clinicaId, organizacaoId] of mapa) {
        await tx.executar(`UPDATE clinicas SET organizacao_id = ? WHERE id = ?`, [organizacaoId, clinicaId]);
      }
      await tx.script(`
        UPDATE clinicas SET cnpj = NULL WHERE cnpj = '';
        ALTER TABLE clinicas ALTER COLUMN organizacao_id SET NOT NULL;
        ALTER TABLE clinicas ALTER COLUMN cnpj DROP NOT NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS clinicas_organizacao_id_key ON clinicas(organizacao_id);
      `);
    });
    return;
  }

  // SQLite não altera restrições de coluna: a tabela é reconstruída (procedimento oficial do SQLite).
  // As chaves estrangeiras ficam desligadas durante a troca e são conferidas no fim.
  await banco.script('PRAGMA foreign_keys = OFF');
  try {
    await banco.transacao(async (tx) => {
      const mapa = await organizacoesParaClinicasAntigas(tx);
      await tx.script(SQL_CLINICAS('clinicas_nova'));
      const antigas = await tx.todos(`SELECT id, nome, cnpj, created_at FROM clinicas`);
      for (const c of antigas) {
        await tx.executar(`INSERT INTO clinicas_nova (id, organizacao_id, nome, cnpj, created_at) VALUES (?, ?, ?, ?, ?)`, [
          c.id, mapa.get(c.id), c.nome, c.cnpj || null, c.created_at,
        ]);
      }
      await tx.script(`DROP TABLE clinicas; ALTER TABLE clinicas_nova RENAME TO clinicas;`);
      const quebradas = await tx.todos(`PRAGMA foreign_key_check`);
      if (quebradas.length > 0) throw new Error(`Migração 001: ${quebradas.length} referência(s) quebrada(s).`);
    });
  } finally {
    await banco.script('PRAGMA foreign_keys = ON');
  }
}

async function garantirColuna(banco: Banco, tabela: string, coluna: string, definicao: string): Promise<void> {
  if (banco.tipo === 'postgres') {
    await banco.script(`ALTER TABLE ${tabela} ADD COLUMN IF NOT EXISTS ${coluna} ${definicao};`);
    return;
  }
  if (!(await colunaExiste(banco, tabela, coluna))) {
    await banco.script(`ALTER TABLE ${tabela} ADD COLUMN ${coluna} ${definicao};`);
  }
}
