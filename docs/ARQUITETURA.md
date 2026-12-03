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

O sistema é **multi-tenant**: o tenant é a **organização**. Cada organização tem uma clínica (a chave
de todos os dados) e uma equipe de e-mails. Veja a [seção 3.6](#36-multi-tenant-organizações).

```mermaid
flowchart LR
  subgraph Navegador
    UI[React SPA<br/>src/]
    FB[Firebase Auth<br/>login Google]
  end
  subgraph "Processo Node (server.ts)"
    MW[Express<br/>exigirLogin<br/>exigirOrganizacao<br/>limitarProfissional]
    R[Controladores<br/>server/controladores]
    S[Serviços<br/>server/servicos]
    D[Domínio<br/>server/dominio]
    RP[Repositórios<br/>server/repositorios]
    B[Interface Banco<br/>banco/conexao.ts]
  end
  SQLITE[(SQLite<br/>agendaflex.db)]
  PG[(Supabase<br/>SUPABASE_DB_URL)]
  WH[Webhook público<br/>/api/whatsapp/webhook]
  ZAP[WhatsApp Cloud API<br/>Meta]
  GOOGLE[Chaves públicas<br/>do Google JWKS]

  UI -- "ID Token" --> FB
  UI -- "fetch /api + Bearer token<br/>+ X-Organizacao-Id" --> MW
  MW -- "valida assinatura" --> GOOGLE
  MW --> R --> S --> D
  S --> RP --> B
  B -- desenvolvimento --> SQLITE
  B -- produção --> PG
  ZAP -- "resposta 1 / 2<br/>(assinada)" --> WH --> D
  R -- "pedido de confirmação" --> ZAP
```

| Camada | Tecnologia | Onde |
| --- | --- | --- |
| Interface | React 19, Tailwind 4, Recharts, Lucide, Sonner | `src/` |
| Autenticação | Firebase Authentication (Google) + `jose` no servidor | `src/lib/firebase.ts`, `server/auth.ts` |
| API | Express 4 + Zod | `server/` |
| Persistência | SQLite (`better-sqlite3`) no desenvolvimento, Supabase (`pg`) em produção | `server/banco/` |
| Integração WhatsApp | WhatsApp Cloud API (Meta), com modo simulado | `server/whatsapp/`, `server/servicos/WhatsappServico.ts` |

---

## 2. Organização das pastas

```text
AgendaFlex/
├── server.ts                    Ponto de entrada: abre o banco, cria o esquema, popula, sobe a API e o front
├── server/                      BACK-END
│   ├── app.ts                   Raiz de composição: instancia repositórios, serviços e controladores
│   ├── config.ts                Leitura centralizada das variáveis de ambiente
│   ├── auth.ts                  Login (token Firebase), organização da requisição, limite do papel profissional, operador
│   ├── http.ts                  Invólucro de rotas async, validação Zod, tratador central de erros
│   ├── validacao.ts             Esquemas Zod de toda entrada da API
│   ├── horarios.ts              Cálculos de horário PUROS (minutos, sobreposição, grade de slots)
│   ├── organizacoes.ts          Tenant: nome único, criação com clínica e dono, vínculos da equipe (usado também pelos scripts)
│   ├── dominio/                 ENTIDADES e OBJETOS DE VALOR (regras de negócio, sem banco nem HTTP)
│   │   ├── Entidade.ts          Classe base abstrata (identidade por id)
│   │   ├── erros.ts             Hierarquia de erros: ErroAplicacao → NaoEncontrado, RequisicaoInvalida, Proibido, Conflito…
│   │   ├── Faixa.ts             FaixaHorario (objeto de valor)
│   │   ├── cadastros.ts         Cadastro (abstrata) → Local, Profissional, Cliente, Procedimento; HorarioFuncionamento
│   │   ├── Agendamento.ts       Agendamento (máquina de estados) e ExtraAtendimento
│   │   ├── horarios.ts          Disponibilidade, Bloqueio e AgendaDoProfissional (RF04)
│   │   ├── PedidoEspera.ts      Pedido da lista de espera
│   │   ├── MensagemConfirmacao.ts  Textos e interpretação das respostas do WhatsApp
│   │   ├── Relatorio.ts         RelatorioDeOcupacao (indicadores)
│   │   └── Relogio.ts           Hora atual no fuso da clínica
│   ├── repositorios/            ACESSO A DADOS: o único lugar com SQL (sempre filtrado pela clínica da organização)
│   │   ├── Repositorio.ts       Classe base abstrata (banco + clínica)
│   │   ├── cadastros.ts         CadastroRepositorio<T> (genérico) → Local/Profissional/Cliente/ProcedimentoRepositorio
│   │   ├── AgendamentoRepositorio.ts
│   │   ├── horarios.ts          DisponibilidadeRepositorio, BloqueioRepositorio
│   │   ├── organizacoes.ts      OrganizacaoRepositorio, EquipeRepositorio
│   │   ├── outros.ts            ListaEspera, MensagemWhatsapp e Auditoria
│   │   └── Repositorios.ts      Unidade de trabalho: todos os repositórios de uma conexão/transação e clínica
│   ├── servicos/                CASOS DE USO: orquestram domínio + repositórios + auditoria
│   │   ├── Contexto.ts          Contexto da requisição (organização, clínica, papel, profissional, usuário)
│   │   ├── CadastroServico.ts   CRUD genérico com auditoria; ClienteServico.ts herda e acrescenta a LGPD
│   │   ├── AgendaServico.ts     Recursos ativos, agenda do profissional, choque, horários livres
│   │   ├── AgendamentoServico.ts  Agendar, mudar status (com as restrições do papel profissional), procedimentos extras
│   │   ├── HorariosServico.ts   DisponibilidadeServico e BloqueioServico (RF04)
│   │   ├── OrganizacaoServico.ts  Conta, Organizacao, Equipe e Perfil (cadastro do próprio profissional)
│   │   ├── WhatsappServico.ts   Confirmação, lembretes, simulação e webhook da Meta
│   │   └── outros.ts            ListaEspera, Relatorio e Sessao
│   ├── controladores/           CAMADA HTTP: traduzem requisição ↔ caso de uso
│   │   ├── Controlador.ts       Classe base abstrata (registrar rotas, validar, montar o Contexto)
│   │   ├── CadastroControlador.ts  Genérico, uma instância por cadastro
│   │   ├── AgendamentoControlador.ts, HorariosControlador.ts
│   │   ├── OrganizacaoControlador.ts  Conta (/auth/me, criar organização), Organizacao, Equipe e Perfil
│   │   └── outros.ts            ListaEspera, Relatorio, Sessao, Whatsapp e WebhookWhatsapp
│   ├── whatsapp/cliente.ts      Interface ClienteWhatsapp + ClienteWhatsappCloud (Graph API da Meta)
│   └── banco/
│       ├── conexao.ts           Interface Banco + adaptadores SQLite e Supabase (PostgreSQL) + transações
│       ├── esquema.ts           Esquema único (CREATE TABLE IF NOT EXISTS), migrações + proteções do Supabase
│       └── semente.ts           Dados de demonstração para uma organização vazia (ids novos a cada carga)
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
│   ├── demonstracao.ts              npm run demo: dados de exemplo numa organização vazia
│   └── gerar-migracao-supabase.ts   Gera a migração do Supabase a partir de esquema.ts
├── tests/                       node:test + Supertest (SQLite e, opcionalmente, PostgreSQL)
└── supabase/
    ├── migrations/001_agendaflex.sql    GERADO: tabelas + EXCLUDE + RLS
    └── functions/whatsapp-webhook/      Webhook antigo (provedor genérico); o atual fica no servidor
```

**Critério de organização:**

- No **back-end**, a divisão é por **camada orientada a objetos** (domínio, repositórios, serviços,
  controladores) e, dentro de cada camada, por **módulo funcional**.
- No **front-end**, a divisão é por **papel do código**: `paginas/` (telas), `layout/` (moldura),
  `ui/` (componentes sem regra de negócio), `lib/` (infraestrutura) e `auth/` (estado global).
- Os nomes de arquivos, funções e variáveis estão em **português**, seguindo o vocabulário do domínio
  (clínica, agendamento, profissional, procedimento).

---

## 3. Back-end

### 3.1 Inicialização (`server.ts`)

```text
abrirBanco(SUPABASE_DB_URL) → SQLite se não houver URL, Supabase se houver
criarEsquema(banco)        → cria tabelas que faltam, aplica migrações pendentes (+ EXCLUDE e RLS no Supabase)
garantirDonoDemonstracao   → liga DONO_ORGANIZACAO_DEMO à organização da versão anterior, se ela não tiver dono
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
  participant O as exigirOrganizacao (auth.ts)
  participant C as AgendamentoControlador
  participant S as AgendamentoServico
  participant AG as AgendaServico
  participant D as Agendamento (entidade)
  participant R as Repositorios da clínica (transação)
  participant W as WhatsappServico
  participant E as tratadorDeErros

  F->>A: POST /api/agendamentos (Bearer token + X-Organizacao-Id)
  A->>A: jwtVerify
  A->>O: req.usuario preenchido
  O->>O: vínculo ativo do e-mail com a organização?
  O->>C: req.organizacao = { id, papel, clinicaId, profissionalId }
  C->>C: validar(novoAgendamentoSchema)
  C->>S: agendar(contexto, dados)
  S->>R: repos.daClinica(clinicaId).transacao(r => ...) (fila + lock)
  S->>AG: carregarRecursos(r) → Local, Profissional, Procedimento, Cliente
  S->>D: Agendamento.agendar(...) (calcula o fim e confere o expediente)
  S->>AG: agendaDoProfissional(r).garantirAtende(faixa) e garantirSemChoque(r)
  S->>R: agendamentos.inserir(ag) + auditoria.registrar(...)
  R-->>S: COMMIT
  S->>W: enviarPedidoConfirmacao(clinicaId, id)
  S-->>C: { ok, id, ..., whatsapp }
  C-->>F: 201 JSON
  Note over C,E: Qualquer ErroAplicacao lançado (domínio ou serviço)<br/>vira { error } com o status certo
```

### 3.3 Camadas orientadas a objetos

O back-end é organizado em quatro camadas de classes. Cada camada só conhece a de baixo:

| Camada | Pasta | Responsabilidade | Não pode |
| --- | --- | --- | --- |
| **Controladores** | `controladores/` | Ler e validar a requisição, chamar o serviço, devolver JSON | Ter regra de negócio ou SQL |
| **Serviços** | `servicos/` | Casos de uso: abrir transação, buscar entidades, aplicar regras, gravar e auditar | Conhecer Express (`req`/`res`) |
| **Domínio** | `dominio/` | Entidades e objetos de valor com o estado e as regras do negócio | Acessar banco ou HTTP |
| **Repositórios** | `repositorios/` | SQL: converter linhas ↔ entidades | Decidir regra de negócio |

```text
controladores  ──►  servicos  ──►  dominio
                       │
                       └──────►  repositorios  ──►  banco (interface Banco)
```

O `app.ts` é a **raiz de composição**: cria um `Repositorios`, os serviços e os controladores e
injeta as dependências pelo construtor. Por isso os testes trocam o login e o cliente do WhatsApp
sem mudar nenhuma classe.

#### Diagrama de classes (principais)

```mermaid
classDiagram
  class Entidade {
    <<abstract>>
    +id: string
    +novoId()$ string
    +igual(outra) boolean
  }
  class Cadastro {
    <<abstract>>
    +nome: string
    +status: StatusCadastro
    +ativo: boolean
  }
  class Local {
    +horario: HorarioFuncionamento
    +garantirExpediente(data, faixa)
    +avisoParaDisponibilidade(datas, faixa)
  }
  class Profissional {
    +procedimentosVinculados: string[]
    +atende(procedimento) boolean
  }
  class Cliente
  class Procedimento {
    +duracaoMin: number
    +valor: number
  }
  class Agendamento {
    -status: StatusAgendamento
    -whatsappStatus: EstadoWhatsapp
    -valorTotal: number
    +agendar(...)$ Agendamento
    +alterarStatus(novo) Transicao
    +responderPeloWhatsapp(estado) Transicao
    +adicionarExtra(...) ExtraAtendimento
  }
  class Disponibilidade {
    +atendeEm(localId, data) boolean
    +garantirSemConflitoCom(outras)
  }
  class Bloqueio {
    +recorteNoDia(data) BloqueioNoDia
  }
  class AgendaDoProfissional {
    +janelas: FaixaHorario[]
    +garantirAtende(faixa)
    +motivoSemHorarios() string
  }
  class FaixaHorario {
    <<value object>>
    +sobrepoe(outra) boolean
    +contidaEm(outra) boolean
  }
  Entidade <|-- Cadastro
  Cadastro <|-- Local
  Cadastro <|-- Profissional
  Cadastro <|-- Cliente
  Cadastro <|-- Procedimento
  Entidade <|-- Agendamento
  Entidade <|-- Disponibilidade
  Entidade <|-- Bloqueio
  Entidade <|-- PedidoEspera
  Agendamento *-- ExtraAtendimento
  AgendaDoProfissional o-- Disponibilidade
  AgendaDoProfissional o-- Bloqueio
  Local *-- HorarioFuncionamento

  class Repositorio {
    <<abstract>>
    #banco: Banco
    #clinicaId: string
  }
  class CadastroRepositorio~T~ {
    <<abstract>>
    #paraEntidade(linha)* T
    +listar(filtro)
    +buscarAtivo(id) T
    +inserir() / atualizar() / arquivar()
  }
  Repositorio <|-- CadastroRepositorio
  CadastroRepositorio <|-- LocalRepositorio
  CadastroRepositorio <|-- ProfissionalRepositorio
  CadastroRepositorio <|-- ClienteRepositorio
  CadastroRepositorio <|-- ProcedimentoRepositorio
  Repositorio <|-- AgendamentoRepositorio
  Repositorio <|-- DisponibilidadeRepositorio
  Repositorio <|-- BloqueioRepositorio
  class Repositorios {
    <<unit of work>>
    +daClinica(clinicaId) Repositorios
    +transacao(fn)
  }
  Repositorios *-- LocalRepositorio
  Repositorios *-- AgendamentoRepositorio

  class CadastroServico~T~ {
    #adicionaisAoCriar()
    #adicionaisAoEditar()
    +criar() / atualizar() / arquivar()
  }
  CadastroServico <|-- ClienteServico
  AgendamentoServico --> AgendaServico
  AgendamentoServico --> WhatsappServico
  WhatsappServico --> ClienteWhatsapp

  class ClienteWhatsapp {
    <<interface>>
    +enviarTemplate()
    +enviarTexto()
  }
  ClienteWhatsapp <|.. ClienteWhatsappCloud

  class Controlador {
    <<abstract>>
    #registrar(router)*
    +criarRouter() Router
  }
  Controlador <|-- CadastroControlador
  Controlador <|-- AgendamentoControlador
  Controlador <|-- HorariosControlador
  Controlador <|-- WhatsappControlador

  class ErroAplicacao {
    +status: number
  }
  ErroAplicacao <|-- NaoEncontradoErro
  ErroAplicacao <|-- RequisicaoInvalidaErro
  ErroAplicacao <|-- ProibidoErro
  ErroAplicacao <|-- ConflitoErro
  ConflitoErro <|-- HorarioIndisponivelErro
```

#### Como os pilares da orientação a objetos aparecem

| Pilar | Onde | Exemplo |
| --- | --- | --- |
| **Encapsulamento** | `Agendamento` | `status`, `valorTotal`, `fim` são privados; só mudam por `alterarStatus`, `responderPeloWhatsapp` e `adicionarExtra`, que aplicam as regras. |
| **Herança** | `Cadastro`, `CadastroRepositorio`, `CadastroServico`, `Controlador`, `ErroAplicacao` | `ClienteServico extends CadastroServico` reaproveita o CRUD e só acrescenta a LGPD. |
| **Polimorfismo** | `paraEntidade`, ganchos do `CadastroServico`, `ClienteWhatsapp` | Cada repositório monta sua entidade; o tratador de erros trata qualquer `ErroAplicacao` pelo `status`; os testes usam um `ClienteWhatsapp` falso. |
| **Abstração** | classes `abstract` e a interface `Banco` | Os serviços falam com `Repositorios` sem saber se o banco é SQLite ou PostgreSQL. |

`horarios.ts` continua como um módulo de funções puras de cálculo (minutos, sobreposição, grade de
horários); as classes do domínio (`FaixaHorario`, `HorarioFuncionamento`) o usam internamente.

### 3.4 API REST

Públicas: `/api/health` e o webhook da Meta. As demais exigem `Authorization: Bearer <ID Token do
Firebase>`; as marcadas com **org** exigem também `X-Organizacao-Id` de uma organização em que a
conta tem vínculo ativo (sem cabeçalho → 400; sem vínculo → 403 com `codigo: SEM_ACESSO_ORGANIZACAO`).

| Método | Rota | Descrição |
| --- | --- | --- |
| GET | `/api/health` | Situação do servidor (pública) |
| GET · POST | `/api/whatsapp/webhook` | Verificação e eventos da Meta (pública, assinada) |
| GET | `/api/auth/me` | Conta + organizações em que é dona ou membro |
| POST | `/api/organizacoes` | Cria organização (nome único), clínica e vínculo de dono |
| GET · PUT | `/api/organizacao` | **org** Dados da organização e da clínica; `PUT` só dono |
| GET · POST | `/api/equipe` | **org** Lista a equipe / convida por e-mail (só dono) |
| PATCH | `/api/equipe/:id/papel` | **org** Troca o papel (só dono; mantém ao menos um dono; profissional exige cadastro com o e-mail) |
| DELETE | `/api/equipe/:id` | **org** Remove o acesso (só dono; mantém ao menos um dono) |
| GET · PUT | `/api/meu-perfil` | **org** Cadastro do próprio profissional (sem e-mail, status e procedimentos) |
| POST | `/api/auth/audit` | **org** Registra `LOGIN_GOOGLE` / `LOGOFF_GOOGLE` |
| GET · POST | `/api/{locais,profissionais,clientes,procedimentos}` | Lista (com `search` e `status`, filtrados no banco) e cria |
| PUT · DELETE | `/api/{cadastro}/:id` | Edita parcialmente / arquiva (exclusão lógica) |
| GET | `/api/disponibilidade` | Horários livres para profissional + local + procedimento + data |
| GET · POST | `/api/agendamentos` | Lista com filtros / cria agendamento |
| PATCH | `/api/agendamentos/:id/status` | `agendado`, `realizado`, `falta`, `cancelado` |
| POST | `/api/agendamentos/:id/extras` | Procedimento extra (soma valor e duração) |
| GET · POST | `/api/disponibilidades` | Disponibilidade semanal do profissional por local (RF04) |
| PUT · DELETE | `/api/disponibilidades/:id` | Edita, ativa/inativa / arquiva |
| GET · POST | `/api/bloqueios` | Bloqueios de período (`periodo=todos` inclui os passados); devolve `agendamentos_afetados` |
| PUT · DELETE | `/api/bloqueios/:id` | Edita / arquiva |
| GET · POST | `/api/lista-espera` | Lista / inscreve |
| PATCH | `/api/lista-espera/:id/status` | `aguardando`, `atendido`, `cancelado` |
| GET | `/api/whatsapp/status` | Modo real ou simulado |
| GET | `/api/whatsapp/mensagens` | Últimas 30 mensagens da organização |
| POST | `/api/whatsapp/lembrete/:id` | Reenvia o pedido de confirmação |
| POST | `/api/whatsapp/simular` | Registra a resposta do cliente (manual ou simulada) |
| GET | `/api/relatorios?from&to` | Indicadores do período |
| GET | `/api/logs-auditoria?limit` | Últimos registros de auditoria (máx. 200) |

As rotas de cadastros, agenda, lista de espera, WhatsApp (painel) e relatórios são todas **org**.

Erros sempre têm o formato `{ "error": "mensagem" }` (com `codigo` quando o front precisa reagir), com status 400 (dados inválidos),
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

### 3.6 Multi-tenant (organizações)

```mermaid
erDiagram
  organizacoes ||--|| clinicas : "tem uma"
  organizacoes ||--o{ organizacao_usuarios : "equipe (e-mail + papel)"
  clinicas ||--o{ dados_da_clinica : "clinica_id (locais, clientes, agenda...)"
```

- **Tenant = organização.** A tabela `organizacoes` guarda o nome e a `nome_chave` única (minúsculas,
  sem acentos, espaços normalizados). Cada organização tem **exatamente uma** clínica
  (`clinicas.organizacao_id` é `UNIQUE`), criada junto com ela.
- **Os dados continuam com `clinica_id`.** Como a relação é 1:1, filtrar pela clínica da organização
  isola tudo sem reescrever as tabelas. Quem decide o acesso é sempre a organização.
- **Acesso por e-mail.** `organizacao_usuarios` liga e-mail (verificado pelo Google) e papel (`dono` ou
  `membro`). O convite é o próprio vínculo: não há aceite. A remoção é lógica (`removido_em`), e
  reconvidar reativa a linha.
- **Resolução por requisição.** `exigirOrganizacao` lê `X-Organizacao-Id`, confere o vínculo e preenche
  `req.organizacao.clinicaId`. O controlador monta o `Contexto` (organização, clínica, papel,
  profissional e usuário) e o entrega ao serviço, que pega os repositórios presos à clínica com
  `repos.daClinica(ctx.clinicaId)`. Todo SQL dos repositórios filtra por essa clínica, inclusive os
  `UPDATE`s, então um id de outra organização se comporta como inexistente (404). Um repositório criado
  sem clínica recusa as consultas da clínica (falha fechada).
- **Profissional = membro pelo e-mail.** `profissionais.email` (opcional, único entre os não
  arquivados da clínica) é o mesmo e-mail de `organizacao_usuarios`. `GET /api/equipe` devolve
  `profissional_id` e `profissional_nome` de cada membro; a tela Equipe oferece convidar os
  profissionais que ainda não têm acesso. O convite continua sendo ato do dono: cadastrar um
  profissional não dá acesso ao sistema.
- **Papel profissional (acesso restrito).** `organizacao_usuarios.papel` aceita `dono`, `membro` e
  `profissional`. `exigirOrganizacao` preenche `req.organizacao.profissionalId` (profissional não
  arquivado com o e-mail da conta). Logo depois, `limitarProfissional` aplica uma **lista fechada**
  de rotas para esse papel (`/auth/audit`, `GET /organizacao`, `GET·PUT /meu-perfil`,
  `GET /agendamentos`, `PATCH /agendamentos/:id/status`); qualquer outra, inclusive rota nova, dá
  403. As rotas liberadas ainda restringem os dados: a listagem força `profissional_id`, e a troca
  de status só aceita `realizado`/`falta` em atendimentos do próprio profissional e não cancelados.
  `PUT /meu-perfil` recusa e-mail, status e procedimentos. Sem cadastro ligado, as rotas respondem
  404 (falha fechada: o acesso não é ampliado).
- **Disponibilidade e bloqueios (RF04).** As tabelas `disponibilidades` e `bloqueios` têm
  `clinica_id` como as demais; as rotas filtram pela clínica da organização e conferem que
  profissional e local são dela. `AgendaServico.agendaDoProfissional` (com os repositórios da clínica)
  alimenta os horários livres e `AgendaDoProfissional.garantirAtende` barra o agendamento fora da
  janela ou bloqueado. O papel profissional não acessa essas rotas.
- **WhatsApp.** O webhook da Meta não tem login nem organização: ele acha o agendamento pela mensagem
  citada ou pelo telefone, em todas as organizações (`Repositorios` sem clínica, só nessas consultas
  globais), e daí em diante usa `daClinica(clinica_id)` do próprio agendamento. O
  número de WhatsApp é um só para todas as organizações (limitação conhecida, seção 9).
- **Organização nova começa vazia.** `npm run demo` popula uma organização com dados de exemplo
  (ids gerados a cada carga, para não colidir entre organizações).

---

## 4. Front-end

### 4.1 Composição da aplicação

```text
<App>
  <ProvedorAutenticacao>        login (Firebase) + organizações (/api/auth/me) + organização escolhida
    <ProvedorNavegacao>         caminho atual + função ir()
      <Conteudo>
        verificando?       → spinner
        sem usuário?       → <LoginPagina>
        sem organização?   → <EscolhaDeOrganizacao> (cria a primeira ou escolhe entre várias)
        senão              → <Estrutura> (menu + organização + Trocar) → PAGINAS[caminho] (key = organização)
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
- **Multi-tenant por organização**: toda tabela de dados tem `clinica_id`, e cada organização tem uma
  clínica. O servidor nunca usa uma clínica fixa: ela vem de `req.organizacao` (seção 3.6).
- **Busca nos cadastros feita no banco**: `LOWER(campo) LIKE ?`, com `%` e `_` do usuário tratados
  como texto. No SQLite, `lower()` é substituída pela versão do JavaScript para converter letras
  acentuadas igual ao PostgreSQL. Índices `(clinica_id, created_at DESC)` atendem a listagem.
- **Restrições no banco** (`CHECK`) duplicam as validações do Zod para estados e valores.
- **Migrações**: `CREATE TABLE IF NOT EXISTS` em toda inicialização cria o formato atual; a tabela
  `migracoes` registra os ajustes já aplicados em bancos antigos (`000_whatsapp_cloud_api`,
  `001_organizacoes`, `002_email_profissionais`, `003_papel_profissional`). Índices de colunas criadas por migração ficam na
  migração (e em `sqlExtrasSupabase`), nunca em `sqlTabelas`, que roda antes dela. No SQLite, a 001 reconstrói `clinicas` pelo procedimento oficial (o SQLite não
  altera restrições de coluna); no PostgreSQL, usa `ALTER TABLE`.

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
  não veem nada. O servidor conecta como `postgres` (dono das tabelas), que ignora a RLS.

**Edge Function `supabase/functions/whatsapp-webhook`.** É o webhook antigo, para provedores que
enviam `{ agendamento_id, resposta }`. O caminho atual é o webhook da Meta no próprio servidor. Ela
grava a auditoria com o `clinica_id` do agendamento, então continua compatível com o multi-tenant.

---

## 6. Padrões de projeto identificados

### 6.1 Arquiteturais

| Padrão | Onde | Como aparece |
| --- | --- | --- |
| **Arquitetura em camadas** | `server/` | Controladores → serviços → domínio, com repositórios isolando o banco. |
| **Domain Model** (Fowler) | `dominio/` | Entidades com estado e comportamento (`Agendamento`, `Local`, `Disponibilidade`…), sem banco nem HTTP. |
| **Service Layer** (Fowler) | `servicos/` | Cada caso de uso é um método de serviço que abre a transação, usa as entidades, grava e audita. |
| **Repository + Data Mapper** | `repositorios/` | Repositórios convertem linhas ↔ entidades e concentram todo o SQL. |
| **Injeção de dependência / raiz de composição** | `app.ts` | Todas as classes recebem as dependências no construtor; `criarApi` monta o grafo de objetos. |
| **Monólito modular** | `server.ts` | Um processo serve API e SPA. |
| **Validação na fronteira** | `validacao.ts` + `Controlador.validar()` | Toda entrada passa por um esquema Zod antes de chegar ao serviço. |

### 6.2 Criacionais

| Padrão | Onde | Como aparece |
| --- | --- | --- |
| **Factory Method / Simple Factory** | `abrirBanco(url)` | Decide entre `abrirSqlite` e `abrirPostgres` (Supabase) e devolve sempre a interface `Banco`. |
| **Métodos fábrica estáticos** | `Agendamento.agendar`, `Disponibilidade.nova`, `Bloqueio.novo`, `PedidoEspera.inscrever` | Criam a entidade já válida (fim calculado, expediente conferido, id gerado). |
| **Hierarquia de erros** | `dominio/erros.ts` | `NaoEncontradoErro`, `RequisicaoInvalidaErro`, `ProibidoErro`, `ConflitoErro`, `HorarioIndisponivelErro` herdam de `ErroAplicacao` e carregam o status HTTP. |
| **Factory de roteadores** | `Controlador.criarRouter()` | Cada controlador monta e devolve o próprio `Router`. |
| **Singleton de módulo** | `lib/firebase.ts`, `CHAVES_GOOGLE` | Uma instância do Firebase e um cache de chaves por processo/aba. |

### 6.3 Estruturais

| Padrão | Onde | Como aparece |
| --- | --- | --- |
| **Adapter** | `banco/conexao.ts` | `better-sqlite3` (síncrono, `?`) e `pg` (assíncrono, `$1`) adaptados à mesma interface; `paraParametrosPostgres` traduz os parâmetros. |
| **Decorator / Wrapper** | `rota(fn)` em `http.ts` | Envolve o handler async e encaminha a rejeição para `next()` (o Express 4 não faz isso sozinho). |
| **Facade** | `src/lib/api.ts` | `api.get/post/put/patch/delete` escondem token, cabeçalhos, renovação em 401 e conversão de erro. |
| **Data Mapper** | `paraEntidade` / `paraApi` / `paraBanco` nos repositórios | Converte linhas (JSON em texto, 0/1, números) em entidades, no formato da API e vice-versa. |
| **Value Object** | `FaixaHorario`, `HorarioFuncionamento` | Objetos imutáveis comparados pelo valor, com as operações de horário. |
| **Composite / Composição de componentes** | `ui/`, `layout/Estrutura` | Telas montadas por composição (`children`, props de renderização). |

### 6.4 Comportamentais

| Padrão | Onde | Como aparece |
| --- | --- | --- |
| **Chain of Responsibility** | Middlewares Express | `express.json` → `exigirLogin` → rotas da conta → `exigirOrganizacao` → `limitarProfissional` → controladores → 404 → `tratadorDeErros`. |
| **Strategy** | `criarApi(banco, autenticacao, whatsapp)` | Autenticação e cliente do WhatsApp (`ClienteWhatsapp`) são trocáveis; os testes injetam versões falsas. |
| **Unit of Work** | `Repositorios.transacao(fn)` | Entrega ao serviço repositórios ligados à mesma transação e clínica; escritas e auditoria têm `COMMIT` ou `ROLLBACK` juntos. |
| **Template Method** | `CadastroServico` (ganchos `adicionaisAoCriar/Editar`, `acaoArquivar`), `CadastroRepositorio.paraEntidade`, `Controlador.registrar` | A classe base fixa o fluxo; as subclasses preenchem só o que muda. |
| **Generics** | `CadastroRepositorio<T>`, `CadastroServico<T>`, `CadastroControlador<T>` | Uma implementação atende os quatro cadastros com tipagem própria. |
| **Observer** | `onAuthStateChanged`, `popstate`, Context API | O app reage a mudanças de login e de URL; consumidores do contexto re-renderizam. |
| **Guard / asserção de domínio** | `Local.garantirExpediente`, `AgendaDoProfissional.garantirAtende`, `AgendaServico.garantirSemChoque` | Lançam 409 e interrompem a transação quando uma regra é violada. |
| **Retry** | `chamar()` em `api.ts` | Em 401, renova o token e repete a requisição uma vez. |
| **Máquina de estados** | `Agendamento` | Transições feitas por métodos da entidade, que devolvem `Transicao`; reativação exige horário livre. Estados também fechados por `enum` no Zod e `CHECK` no banco. |

### 6.5 Concorrência e integridade

| Padrão | Onde | Como aparece |
| --- | --- | --- |
| **Fila / mutex com Promises** | `criarFila()` | Encadeia as transações de escrita do processo, uma de cada vez. |
| **Bloqueio pessimista** | `BEGIN IMMEDIATE` (SQLite), `pg_advisory_xact_lock(4242)` (PostgreSQL) | Impede que duas instâncias reservem o mesmo horário ao mesmo tempo. |
| **Verificar e gravar na mesma transação** | `AgendamentoServico`, `ListaEsperaServico` | A checagem de choque e o `INSERT` ficam na mesma transação travada. |
| **Restrição de exclusão** | `EXCLUDE USING gist` (Supabase) | O banco recusa sobreposição mesmo se a gravação vier de fora do servidor; o erro `23P01` vira 409. |

### 6.6 Segurança e conformidade (LGPD)

| Padrão | Onde | Como aparece |
| --- | --- | --- |
| **Soft Delete** | `DELETE /api/{cadastro}/:id` | Marca `deleted_at`; consultas filtram `deleted_at IS NULL`. |
| **Audit Log** | `AuditoriaRepositorio` | Toda escrita grava usuário, ação, entidade e detalhes, na mesma transação. |
| **Isolamento por tenant** | `exigirOrganizacao` + `Repositorios.daClinica` | Cada requisição só enxerga a clínica da organização escolhida; id alheio dá 404. |
| **Controle de acesso por papel** | `ProibidoErro` nos serviços de organização, `limitarProfissional` | Convidar, trocar papel, remover e editar a organização só para o dono; o profissional só passa pela lista fechada de rotas. |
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
| `tests/dominio.test.ts` | Unitário | Classes do domínio sem banco: ciclo de vida do `Agendamento`, extras, vínculo do `Profissional`, conflito de `Disponibilidade`, `AgendaDoProfissional`, hierarquia de erros e `RelatorioDeOcupacao`. |
| `tests/organizacoes.test.ts` | Integração | Migração de banco antigo, primeiro acesso, nome único, convites e papéis, papel profissional, troca entre organizações e **isolamento** (listas, leitura e escrita por id, uso de cadastros alheios). |
| `tests/disponibilidade.test.ts` | Integração | RF04: disponibilidades, bloqueios e seus efeitos na agenda; isolamento entre organizações. |
| `tests/whatsapp.test.ts` | Integração | WhatsApp Cloud API com cliente falso: envio, webhook, assinatura, entregas e lembrete. |
| `tests/api.test.ts` | Integração | CRUD de cadastro, validação, disponibilidade e choque de horário, expediente e vínculo profissional–procedimento, procedimento extra, cancelamento pelo WhatsApp, lista de espera, busca e filtro de cadastros, relatório e auditoria, conversão de parâmetros para o PostgreSQL. |

Os testes de API usam `tests/apoio.ts`: SQLite `:memory:`, uma organização "Clínica de Teste" com
dados de demonstração e um middleware de login que lê o e-mail do cabeçalho `X-Teste-Email` (para
simular várias contas). Essa troca só é possível porque `criarApi` recebe a autenticação como
parâmetro (injeção de dependência).

Com `TEST_SUPABASE_DB_URL`, `api.test.ts`, `organizacoes.test.ts` e `disponibilidade.test.ts` rodam contra um PostgreSQL (um
arquivo de cada vez) e `api.test.ts` ativa dois testes a mais:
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
- **Classes**: `PascalCase`, com sufixo da camada (`AgendamentoRepositorio`, `AgendamentoServico`,
  `AgendamentoControlador`); entidades sem sufixo (`Agendamento`). Um arquivo por classe principal.
- **Métodos**: verbos no infinitivo (`carregarRecursos`, `garantirSemChoque`, `formatarMoeda`).
  O prefixo `garantir*` indica um método que lança erro quando a regra falha.
- **Componentes React**: `PascalCase` com sufixo `Pagina` para telas (`AgendaPagina`).
- **Provedores e hooks**: `Provedor*` e `use*`.
- **Ações de auditoria**: `MAIUSCULAS_COM_SUBLINHADO` no formato `ACAO_ENTIDADE`
  (`CRIACAO_LOCAL`, `STATUS_AGENDAMENTO_CANCELADO`).
- **Erros**: o servidor lança subclasses de `ErroAplicacao`; nunca responde erro manualmente no controlador.
- **Alias**: `@/` aponta para `src/` (configurado em `vite.config.ts` e `tsconfig.json`).
- **Mensagens de erro**: escritas para o usuário final, pois aparecem direto nos `toast`s.

---

## 9. Pontos de atenção

Observações encontradas durante a análise do código, úteis para a evolução do projeto:

1. **Fila por processo**: `criarFila()` serializa escritas só dentro de um processo; entre instâncias,
   a proteção vem do `pg_advisory_xact_lock` e das restrições `EXCLUDE` do Supabase. Com SQLite, use uma instância só.
2. **Um número de WhatsApp para todas as organizações**: as variáveis `WHATSAPP_*` são globais. Se
   o mesmo telefone for cliente em duas organizações e responder sem citar a mensagem, vale o próximo
   agendamento pendente entre todas. Um número por organização exigiria guardar as credenciais da
   Meta por organização.
3. **Pooler do Supabase**: prefira o *Session pooler* (porta 5432). O *Transaction pooler* (porta 6543)
   deve funcionar, porque a trava é por transação e o `pg` não usa comandos preparados com nome,
   mas não foi testado.
