# AgendaFlex: arquitetura, organização e padrões de projeto

Este documento descreve como o AgendaFlex está organizado, como uma requisição atravessa o sistema
e quais padrões de projeto aparecem no código. Para instalar e rodar, veja o [README](../README.md).

## Sumário

1. [Visão geral](#1-visão-geral)
2. [Organização das pastas](#2-organização-das-pastas)
3. [Back-end](#3-back-end)
4. [Front-end](#4-front-end)
5. [Banco de dados](#5-banco-de-dados)
6. [Padrões de projeto identificados](#6-padrões-de-projeto-identificados)
7. [Testes](#7-testes)
8. [Convenções de código](#8-convenções-de-código)
9. [Pontos de atenção](#9-pontos-de-atenção)

---

## 1. Visão geral

O AgendaFlex é uma aplicação **monolítica full-stack em TypeScript**: um único processo Node.js
(`server.ts`) serve a API REST (Express) e o front-end React (pelo Vite em desenvolvimento ou pelos
arquivos de `dist/` em produção).

O banco é escolhido pela variável `SUPABASE_DB_URL`: vazia, usa **SQLite** local; preenchida, usa o
**Supabase** pela conexão PostgreSQL direta. O mesmo esquema e as mesmas consultas servem aos dois.

```mermaid
flowchart LR
  subgraph Navegador
    UI[React SPA<br/>src/]
    FB[Firebase Auth<br/>login Google]
  end
  subgraph "Processo Node (server.ts)"
    MW[Express<br/>exigirLogin]
    R[Rotas<br/>server/rotas]
    D[Regras de domínio<br/>agenda.ts · horarios.ts]
    B[Interface Banco<br/>banco/conexao.ts]
  end
  SQLITE[(SQLite<br/>agendaflex.db)]
  PG[(Supabase<br/>SUPABASE_DB_URL)]
  WH[Edge Function<br/>whatsapp-webhook]
  ZAP[Provedor WhatsApp]
  GOOGLE[Chaves públicas<br/>do Google JWKS]

  UI -- "ID Token" --> FB
  UI -- "fetch /api + Bearer token" --> MW
  MW -- "valida assinatura" --> GOOGLE
  MW --> R --> D --> B
  R --> B
  B -- desenvolvimento --> SQLITE
  B -- produção --> PG
  ZAP -- "resposta 1 / 2" --> WH --> PG
```

| Camada | Tecnologia | Onde |
| --- | --- | --- |
| Interface | React 19, Tailwind 4, Recharts, Lucide, Sonner | `src/` |
| Autenticação | Firebase Authentication (Google) + `jose` no servidor | `src/lib/firebase.ts`, `server/auth.ts` |
| API | Express 4 + Zod | `server/` |
| Persistência | SQLite (`better-sqlite3`) no desenvolvimento, Supabase (`pg`) em produção | `server/banco/` |
| Integração WhatsApp | Supabase Edge Function (Deno) | `supabase/functions/` |

---

## 2. Organização das pastas

```text
AgendaFlex/
├── server.ts                    Ponto de entrada: abre o banco, cria o esquema, popula, sobe a API e o front
├── server/                      BACK-END
│   ├── app.ts                   Composição da API (middlewares + roteadores)
│   ├── config.ts                Leitura centralizada das variáveis de ambiente
│   ├── auth.ts                  Middleware de login (token Firebase) e identificação do operador
│   ├── http.ts                  ErroHttp, invólucro de rotas async, validação Zod, tratador de erros
│   ├── validacao.ts             Esquemas Zod de toda entrada da API
│   ├── horarios.ts              Regras de horário PURAS (sem banco): expediente, intervalo, slots livres
│   ├── agenda.ts                Regras de agenda que consultam o banco: recursos ativos, choques
│   ├── auditoria.ts             Gravação do log de auditoria (LGPD)
│   ├── banco/
│   │   ├── conexao.ts           Interface Banco + adaptadores SQLite e Supabase (PostgreSQL) + transações
│   │   ├── esquema.ts           Esquema único (CREATE TABLE IF NOT EXISTS) + proteções do Supabase
│   │   └── semente.ts           Dados de demonstração quando o banco está vazio
│   └── rotas/                   Um roteador Express por módulo funcional
│       ├── cadastros.ts         CRUD genérico de locais, profissionais, clientes, procedimentos
│       ├── agendamentos.ts      Disponibilidade, agendar, mudar status, procedimentos extras
│       ├── listaEspera.ts       Lista de espera
│       ├── whatsapp.ts          Simulação das confirmações por WhatsApp
│       ├── relatorios.ts        Indicadores e log de auditoria
│       └── sessao.ts            /auth/me e auditoria de login/logoff
├── src/                         FRONT-END
│   ├── main.tsx                 Montagem do React
│   ├── App.tsx                  Provedores + tabela de páginas por caminho
│   ├── navegacao.tsx            Roteador próprio sobre a History API
│   ├── tipos.ts                 Tipos dos dados devolvidos pela API
│   ├── auth/Autenticacao.tsx    Contexto de autenticação (estado do login)
│   ├── lib/                     Infraestrutura do front
│   │   ├── api.ts               Cliente HTTP (token, renovação, erros)
│   │   ├── firebase.ts          Inicialização do Firebase e login com Google
│   │   ├── useDados.ts          Hook genérico de carregamento assíncrono
│   │   └── formato.ts           Formatação de datas, moeda, máscaras
│   ├── layout/                  Moldura da aplicação (menu, cabeçalho, painel do WhatsApp)
│   ├── ui/                      Componentes visuais reutilizáveis (Botao, Modal, Selo…)
│   └── paginas/                 Telas (uma por rota) e cadastros/ (tela genérica + formulários)
├── scripts/
│   └── gerar-migracao-supabase.ts   Gera a migração do Supabase a partir de esquema.ts
├── tests/                       node:test + Supertest (SQLite e, opcionalmente, PostgreSQL)
└── supabase/
    ├── migrations/001_agendaflex.sql    GERADO: tabelas + EXCLUDE + RLS
    └── functions/whatsapp-webhook/      Recebe as respostas reais do WhatsApp
```

**Critério de organização:**

- No **back-end**, a divisão é por **responsabilidade técnica** (infra HTTP, validação, domínio, banco)
  e, dentro de `rotas/`, por **módulo funcional**.
- No **front-end**, a divisão é por **papel do código**: `paginas/` (telas), `layout/` (moldura),
  `ui/` (componentes sem regra de negócio), `lib/` (infraestrutura) e `auth/` (estado global).
- Os nomes de arquivos, funções e variáveis estão em **português**, seguindo o vocabulário do domínio
  (clínica, agendamento, profissional, procedimento).

---

## 3. Back-end

### 3.1 Inicialização (`server.ts`)

```text
abrirBanco(SUPABASE_DB_URL) → SQLite se não houver URL, Supabase se houver
criarEsquema(banco)        → cria tabelas que faltam (+ EXCLUDE e RLS no Supabase)
popularSeVazio(banco)      → insere dados de demonstração na primeira execução
criarApi(banco)            → app Express com todas as rotas
PRODUCAO ? express.static(dist) : vite.middlewares
app.listen(3000)
SIGTERM / SIGINT           → fecha o servidor e a conexão com o banco
```

### 3.2 Caminho de uma requisição

```mermaid
sequenceDiagram
  participant F as Front (api.ts)
  participant A as exigirLogin (auth.ts)
  participant R as Rota (rotas/*.ts)
  participant V as validar (http.ts + Zod)
  participant T as banco.transacao
  participant D as agenda.ts / horarios.ts
  participant L as auditar
  participant E as tratadorDeErros

  F->>A: POST /api/agendamentos (Bearer token)
  A->>A: jwtVerify + ALLOWED_EMAILS
  A->>R: req.usuario preenchido
  R->>V: valida o corpo
  R->>T: abre transação (fila + lock)
  T->>D: carregarRecursos, garantirExpediente, garantirSemChoque
  T->>T: INSERT agendamento + mensagem WhatsApp
  T->>L: INSERT logs_auditoria
  T-->>R: COMMIT
  R-->>F: 201 JSON
  Note over R,E: Qualquer ErroHttp lançado vira<br/>{ error } com o status certo
```

### 3.3 Responsabilidades dos módulos

| Módulo | Responsabilidade | Depende de |
| --- | --- | --- |
| `config.ts` | Única fonte de variáveis de ambiente e constantes (`PORTA`, `CLINICA_ID`) | `dotenv` |
| `http.ts` | Infraestrutura HTTP: `ErroHttp`, `rota()`, `validar()`, `tratadorDeErros` | Express, Zod |
| `auth.ts` | Autenticação e identificação do operador para a auditoria | `jose`, `config` |
| `validacao.ts` | Contratos de entrada (esquemas Zod) | `horarios` |
| `horarios.ts` | Cálculo puro de horários; não conhece banco nem HTTP | — |
| `agenda.ts` | Regras de agenda que precisam do banco; lança `ErroHttp` | `banco`, `horarios`, `http` |
| `auditoria.ts` | Registro de quem fez o quê | `banco` |
| `banco/*` | Acesso a dados independente do SGBD | `better-sqlite3`, `pg` |
| `rotas/*` | Orquestração: valida, abre transação, chama regras, grava, audita | todos acima |

As dependências seguem uma direção só: **rotas → domínio → banco**. `horarios.ts` está no centro e
não depende de nada, por isso é o arquivo mais fácil de testar.

### 3.4 API REST

Todas as rotas abaixo exigem `Authorization: Bearer <ID Token do Firebase>`, exceto `/api/health`.

| Método | Rota | Descrição |
| --- | --- | --- |
| GET | `/api/health` | Situação do servidor (pública) |
| GET | `/api/auth/me` | Confirma que a conta tem acesso |
| POST | `/api/auth/audit` | Registra `LOGIN_GOOGLE` / `LOGOFF_GOOGLE` |
| GET · POST | `/api/{locais,profissionais,clientes,procedimentos}` | Lista (com `search` e `status`, filtrados no banco) e cria |
| PUT · DELETE | `/api/{cadastro}/:id` | Edita parcialmente / arquiva (exclusão lógica) |
| GET | `/api/disponibilidade` | Horários livres para profissional + local + procedimento + data |
| GET · POST | `/api/agendamentos` | Lista com filtros / cria agendamento |
| PATCH | `/api/agendamentos/:id/status` | `agendado`, `realizado`, `falta`, `cancelado` |
| POST | `/api/agendamentos/:id/extras` | Procedimento extra (soma valor e duração) |
| GET · POST | `/api/lista-espera` | Lista / inscreve |
| PATCH | `/api/lista-espera/:id/status` | `aguardando`, `atendido`, `cancelado` |
| GET | `/api/whatsapp/mensagens` | Últimas 30 mensagens |
| POST | `/api/whatsapp/simular` | Simula a resposta do cliente |
| GET | `/api/relatorios?from&to` | Indicadores do período |
| GET | `/api/logs-auditoria?limit` | Últimos registros de auditoria (máx. 200) |

Erros sempre têm o formato `{ "error": "mensagem" }`, com status 400 (dados inválidos),
401/403 (login), 404 (não encontrado), 409 (conflito de horário) ou 500. A recusa da restrição
`EXCLUDE` do Supabase (código `23P01`) também vira 409.

### 3.5 Ciclo de vida de um agendamento

```mermaid
stateDiagram-v2
  [*] --> agendado: POST /agendamentos
  agendado --> realizado: atendimento concluído
  agendado --> falta: cliente não veio
  agendado --> cancelado: recepção ou WhatsApp "2"
  cancelado --> agendado: reativação (só se o horário seguir livre)
  realizado --> agendado
  falta --> agendado
```

Em paralelo, `whatsapp_status` vai de `Aguardando Confirmação` para `Confirmado` ou `Cancelado`.

---

## 4. Front-end

### 4.1 Composição da aplicação

```text
<App>
  <ProvedorAutenticacao>        estado do login (Firebase + /api/auth/me)
    <ProvedorNavegacao>         caminho atual + função ir()
      <Conteudo>
        verificando? → spinner
        sem usuário? → <LoginPagina>
        senão        → <Estrutura> (menu + cabeçalho)  →  PAGINAS[caminho]
    <Toaster>                   notificações (sonner)
```

### 4.2 Camadas do front

| Pasta | Papel | Exemplo |
| --- | --- | --- |
| `paginas/` | Telas: buscam dados, guardam estado da tela, chamam a API | `Agenda.tsx`, `NovoAgendamento.tsx` |
| `paginas/cadastros/` | Uma tela genérica + configuração de cada cadastro | `ListaCadastro.tsx`, `index.tsx` |
| `layout/` | Moldura comum a todas as telas | `Estrutura.tsx`, `PainelWhatsapp.tsx` |
| `ui/` | Componentes visuais sem regra de negócio | `Botao`, `Modal`, `Campo`, `Selo`, `Indicador` |
| `lib/` | Infraestrutura: HTTP, Firebase, hooks e formatação | `api.ts`, `useDados.ts` |
| `auth/` | Contexto global de autenticação | `Autenticacao.tsx` |
| `tipos.ts` | Contrato de tipos espelhando as respostas da API | `Agendamento`, `Cliente` |

### 4.3 Fluxo de dados numa tela

1. A página chama `useDados(() => api.get('/api/...'), [filtros])`.
2. `api.ts` busca o ID Token no Firebase, chama o servidor e, se receber 401, renova o token e tenta mais uma vez.
3. Erros viram `ErroApi`, que o hook expõe como `erro`; a tela mostra `<Erro aoTentar={recarregar} />`.
4. Após uma ação (salvar, cancelar), a página chama `recarregar()` e mostra um `toast`.

---

## 5. Banco de dados

### 5.1 Modelo

```mermaid
erDiagram
  clinicas ||--o{ locais : possui
  clinicas ||--o{ profissionais : possui
  clinicas ||--o{ clientes : possui
  clinicas ||--o{ procedimentos : possui
  clinicas ||--o{ logs_auditoria : registra
  clientes ||--o{ agendamentos : marca
  profissionais ||--o{ agendamentos : atende
  locais ||--o{ agendamentos : sedia
  procedimentos ||--o{ agendamentos : "é realizado em"
  agendamentos ||--o{ atendimento_procedimentos_extras : recebe
  agendamentos ||--o{ whatsapp_mensagens : gera
  clientes ||--o{ lista_espera : aguarda
```

### 5.2 Decisões de modelagem

- **Datas como texto ISO** (`2026-11-26T14:30:00`) nos dois bancos, para que comparação e
  `substr(data, 1, 10)` funcionem igual no SQLite e no PostgreSQL.
- **Campos JSON em texto**: `locais.horario_func` e `profissionais.procedimentos_vinculados`.
- **Exclusão lógica**: `deleted_at` + `status = 'inativo'`; nada é apagado.
- **Multi-clínica preparada, instância única**: toda tabela tem `clinica_id`, mas o servidor usa a
  constante `CLINICA_ID` (uma clínica por instalação).
- **Busca nos cadastros feita no banco**: `LOWER(campo) LIKE ?`, com `%` e `_` do usuário tratados
  como texto. No SQLite, `lower()` é substituída pela versão do JavaScript para converter letras
  acentuadas igual ao PostgreSQL. Índices `(clinica_id, created_at DESC)` atendem a listagem.
- **Restrições no banco** (`CHECK`) duplicam as validações do Zod para estados e valores.
- **Migração idempotente**: `CREATE TABLE IF NOT EXISTS` em toda inicialização.

### 5.3 SQLite e Supabase

| | SQLite (desenvolvimento) | Supabase (produção) |
| --- | --- | --- |
| Quando | `SUPABASE_DB_URL` vazia | `SUPABASE_DB_URL` preenchida |
| Driver | `better-sqlite3` | `pg`, pela string de conexão do *Session pooler* |
| Tabelas e colunas | `sqlTabelas('sqlite')` | `sqlTabelas('postgres')` (só muda `REAL` → `DOUBLE PRECISION`) |
| Parâmetros | `?` | `?` traduzido para `$1, $2…` |
| Trava de escrita | `BEGIN IMMEDIATE` + fila no processo | `pg_advisory_xact_lock` + fila no processo |
| Horários sobrepostos | Só a aplicação impede | Aplicação **e** restrição `EXCLUDE USING gist` |
| API REST pública | Não existe | Fechada: RLS ligada e sem políticas |
| SSL | — | Ligado; o `sslmode` da URL é ignorado em favor da opção do driver |

**Por que a conexão direta e não o `supabase-js`?** O cliente REST do Supabase não abre transações.
As regras de agenda precisam verificar o choque de horário e gravar na mesma transação travada; isso
só é possível pela conexão PostgreSQL.

**Esquema único.** `server/banco/esquema.ts` é a única fonte do esquema. O servidor cria as tabelas
sozinho ao iniciar, e `npm run supabase:sql` gera `supabase/migrations/001_agendaflex.sql` com o mesmo
conteúdo, para quem prefere aplicar pelo SQL Editor ou pela Supabase CLI.

**Proteções extras no Supabase** (`sqlExtrasSupabase()`):

- `btree_gist` no schema `extensions` e a função `agendaflex_faixa(inicio, fim)`, que transforma as
  datas em texto ISO num `tsrange`;
- `agendamentos_sem_choque_profissional` e `agendamentos_sem_choque_local`: restrições `EXCLUDE` que
  recusam sobreposição de agendamentos ativos (não cancelados e não arquivados);
- RLS ligada em todas as tabelas, sem políticas: os papéis `anon` e `authenticated` da API REST
  não veem nada. O servidor conecta como `postgres` (dono das tabelas) e a Edge Function usa a
  `service_role`, que ignoram a RLS.

**Edge Function `whatsapp-webhook`.** Usa as mesmas tabelas que o servidor. Valida o segredo
`WHATSAPP_WEBHOOK_SECRET` (sem segredo configurado, recusa tudo), aplica a mesma regra de status da
rota `/api/whatsapp/simular` e devolve 409 quando a restrição `EXCLUDE` impede reativar um horário
já ocupado.

---

## 6. Padrões de projeto identificados

### 6.1 Arquiteturais

| Padrão | Onde | Como aparece |
| --- | --- | --- |
| **Arquitetura em camadas** | `server/` | Rotas (apresentação) → `agenda.ts`/`horarios.ts` (domínio) → `banco/` (dados). |
| **Monólito modular** | `server.ts` | Um processo serve API e SPA; módulos separados por roteador. |
| **Núcleo funcional, casca imperativa** | `horarios.ts`, `montarRelatorio` | Regras puras, sem banco nem HTTP; as rotas fazem a E/S e chamam essas funções. |
| **Transaction Script** (Fowler) | `rotas/agendamentos.ts`, `whatsapp.ts` | Cada caso de uso é um procedimento que valida, consulta, grava e audita dentro de uma transação. |
| **Validação na fronteira** | `validacao.ts` + `validar()` | Toda entrada passa por um esquema Zod antes de chegar à regra de negócio. |

### 6.2 Criacionais

| Padrão | Onde | Como aparece |
| --- | --- | --- |
| **Factory Method / Simple Factory** | `abrirBanco(url)` | Decide entre `abrirSqlite` e `abrirPostgres` (Supabase) e devolve sempre a interface `Banco`. |
| **Funções fábrica de erro** | `http.ts` | `naoEncontrado()`, `requisicaoInvalida()`, `conflito()` criam `ErroHttp` com o status certo. |
| **Factory de roteadores** | `rotas/*.ts` | `rotasX(banco)` cria e devolve um `Router` já ligado ao banco. |
| **Singleton de módulo** | `lib/firebase.ts`, `CHAVES_GOOGLE` | Uma instância do Firebase e um cache de chaves por processo/aba. |

### 6.3 Estruturais

| Padrão | Onde | Como aparece |
| --- | --- | --- |
| **Adapter** | `banco/conexao.ts` | `better-sqlite3` (síncrono, `?`) e `pg` (assíncrono, `$1`) adaptados à mesma interface; `paraParametrosPostgres` traduz os parâmetros. |
| **Decorator / Wrapper** | `rota(fn)` em `http.ts` | Envolve o handler async e encaminha a rejeição para `next()` (o Express 4 não faz isso sozinho). |
| **Facade** | `src/lib/api.ts` | `api.get/post/put/patch/delete` escondem token, cabeçalhos, renovação em 401 e conversão de erro. |
| **Data Mapper** | `deLinha` / `paraBanco` em `cadastros.ts` | Converte linhas (JSON em texto, 0/1, números) para o formato da API e vice-versa. |
| **Composite / Composição de componentes** | `ui/`, `layout/Estrutura` | Telas montadas por composição (`children`, props de renderização). |

### 6.4 Comportamentais

| Padrão | Onde | Como aparece |
| --- | --- | --- |
| **Chain of Responsibility** | Middlewares Express | `express.json` → `exigirLogin` → roteadores → 404 → `tratadorDeErros`. |
| **Strategy** | `criarApi(banco, autenticacao)` | A estratégia de autenticação é trocável; os testes injetam um usuário fixo. |
| **Unit of Work** | `banco.transacao(fn)` | Agrupa todas as escritas e a auditoria; `COMMIT` ou `ROLLBACK` juntos. |
| **Template Method / CRUD genérico orientado a configuração** | `CADASTROS` + `registrar()` | O fluxo (listar, criar, editar, arquivar) é fixo; cada cadastro só informa tabela, colunas, esquema e sigla. |
| **Observer** | `onAuthStateChanged`, `popstate`, Context API | O app reage a mudanças de login e de URL; consumidores do contexto re-renderizam. |
| **Guard / asserção de domínio** | `garantirSemChoque`, `garantirExpediente` | Lançam 409 e interrompem a transação quando uma regra é violada. |
| **Retry** | `chamar()` em `api.ts` | Em 401, renova o token e repete a requisição uma vez. |
| **Máquina de estados** | status do agendamento / WhatsApp | Estados fechados por `enum` no Zod e `CHECK` no banco; reativação exige horário livre. |

### 6.5 Concorrência e integridade

| Padrão | Onde | Como aparece |
| --- | --- | --- |
| **Fila / mutex com Promises** | `criarFila()` | Encadeia as transações de escrita do processo, uma de cada vez. |
| **Bloqueio pessimista** | `BEGIN IMMEDIATE` (SQLite), `pg_advisory_xact_lock(4242)` (PostgreSQL) | Impede que duas instâncias reservem o mesmo horário ao mesmo tempo. |
| **Verificar e gravar na mesma transação** | rotas de agendamento e de lista de espera | A checagem de choque e o `INSERT` ficam na mesma transação travada. |
| **Restrição de exclusão** | `EXCLUDE USING gist` (Supabase) | O banco recusa sobreposição mesmo se a gravação vier de fora do servidor; o erro `23P01` vira 409. |

### 6.6 Segurança e conformidade (LGPD)

| Padrão | Onde | Como aparece |
| --- | --- | --- |
| **Soft Delete** | `DELETE /api/{cadastro}/:id` | Marca `deleted_at`; consultas filtram `deleted_at IS NULL`. |
| **Audit Log** | `auditoria.ts` | Toda escrita grava usuário, ação, entidade e detalhes, na mesma transação. |
| **Lista de permissão** | `ALLOWED_EMAILS` | Só e-mails verificados da lista entram. |
| **Tokens sem estado (JWT/JWKS)** | `auth.ts` | O servidor valida a assinatura com as chaves públicas do Google; não guarda sessão. |
| **Consultas parametrizadas** | todo o acesso a dados | Valores sempre por `?`; nomes de tabela vêm só da configuração interna. |
| **Row Level Security (negar tudo)** | `sqlExtrasSupabase()` | A API REST pública do Supabase não enxerga nenhuma tabela. |

### 6.7 Padrões do React

| Padrão | Onde | Como aparece |
| --- | --- | --- |
| **Provider (Context API)** | `ProvedorAutenticacao`, `ProvedorNavegacao` | Estado global sem bibliotecas externas; hooks `useAutenticacao`, `useNavegacao` lançam erro fora do provedor. |
| **Custom Hooks** | `useDados`, `useFormulario` | Encapsulam carregamento (com cancelamento) e estado de formulário. |
| **Componente genérico + render props** | `ListaCadastro<T>` | Recebe `colunas` (funções `valor(item)`) e `formulario(props)`; uma tela serve quatro cadastros. |
| **Roteamento por tabela** | `PAGINAS` em `App.tsx` | Mapa caminho → componente, sem React Router. |
| **Tabelas de mapeamento** | `ui/status.tsx`, `MENU` | Status → texto/cor e itens de menu definidos como dados. |
| **Container / Presentational** | `paginas/` vs `ui/` | Páginas tratam dados; `ui/` só desenha. |
| **Renderização condicional como guarda** | `Conteudo` | Sem login, a única tela possível é `LoginPagina`. |

---

## 7. Testes

| Arquivo | Tipo | O que cobre |
| --- | --- | --- |
| `tests/horarios.test.ts` | Unitário | Conversão de horas, sobreposição, expediente, intervalo e slots livres. |
| `tests/api.test.ts` | Integração | CRUD de cadastro, validação, disponibilidade e choque de horário, expediente e vínculo profissional–procedimento, procedimento extra, cancelamento pelo WhatsApp, lista de espera, busca e filtro de cadastros, relatório e auditoria, conversão de parâmetros para o PostgreSQL. |

Os testes de API usam `abrirBancoMemoria()` (SQLite `:memory:`) e trocam o middleware de login por
um que preenche `req.usuario`. Essa troca só é possível porque `criarApi` recebe a autenticação
como parâmetro (injeção de dependência).

Com `TEST_SUPABASE_DB_URL`, o mesmo arquivo roda contra um PostgreSQL e ativa dois testes a mais:
a restrição `EXCLUDE` recusando sobreposição e a RLS ligada em todas as tabelas. **As tabelas do
AgendaFlex nesse banco são apagadas antes dos testes**, então use um banco descartável:

```bash
npm test                 # SQLite em memória
npm run lint             # tsc --noEmit

docker run -d --rm --name pg-teste -e POSTGRES_PASSWORD=teste -p 55432:5432 postgres:17-alpine
TEST_SUPABASE_DB_URL='postgresql://postgres:teste@localhost:55432/postgres' npm run test:supabase
docker rm -f pg-teste
```

---

## 8. Convenções de código

- **Idioma**: identificadores, mensagens e comentários em português.
- **Nomes de funções**: verbos no infinitivo (`carregarRecursos`, `garantirSemChoque`, `formatarMoeda`).
  O prefixo `garantir*` indica uma função que lança erro quando a regra falha.
- **Componentes React**: `PascalCase` com sufixo `Pagina` para telas (`AgendaPagina`).
- **Provedores e hooks**: `Provedor*` e `use*`.
- **Ações de auditoria**: `MAIUSCULAS_COM_SUBLINHADO` no formato `ACAO_ENTIDADE`
  (`CRIACAO_LOCAL`, `STATUS_AGENDAMENTO_CANCELADO`).
- **Erros**: o servidor lança `ErroHttp`; nunca responde erro manualmente dentro da rota.
- **Alias**: `@/` aponta para `src/` (configurado em `vite.config.ts` e `tsconfig.json`).
- **Mensagens de erro**: escritas para o usuário final, pois aparecem direto nos `toast`s.

---

## 9. Pontos de atenção

Observações encontradas durante a análise do código, úteis para a evolução do projeto:

1. **Fila por processo**: `criarFila()` serializa escritas só dentro de um processo; entre instâncias,
   a proteção vem do `pg_advisory_xact_lock` e das restrições `EXCLUDE` do Supabase. Com SQLite, use uma instância só.
2. **`CLINICA_ID` fixo**: para atender várias clínicas, seria preciso uma tabela usuário → clínica,
   filtrar por ela nas rotas e tirar a constante.
3. **Pooler do Supabase**: prefira o *Session pooler* (porta 5432). O *Transaction pooler* (porta 6543)
   deve funcionar, porque a trava é por transação e o `pg` não usa comandos preparados com nome,
   mas não foi testado.
