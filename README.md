# AgendaFlex

**Acesse o sistema:** https://agendaflex.ai.studio

Sistema web **multi-organização** de gestão de clínicas: cada organização tem a própria clínica,
equipe e dados — cadastro de **locais, profissionais, clientes e procedimentos**,
**agenda sem conflitos de horário**, controle do **atendimento**, **lista de espera**, confirmação
pelo **WhatsApp** (Cloud API da Meta, com modo simulado), **relatórios** e **auditoria** em conformidade com a **LGPD**.

## Funcionalidades

| Módulo | Rota | O que faz |
| --- | --- | --- |
| Visão geral | `/admin` | Indicadores do dia e do mês, agenda de hoje e lista de espera |
| Agenda | `/agenda` | Agenda por dia com filtros, novo agendamento, confirmação e cancelamento, encaixe da lista de espera |
| Atendimento | `/atendimento` | Conclusão, falta ou cancelamento, procedimentos extras e histórico do cliente |
| Relatórios | `/relatorios` | Ocupação diária, desfecho dos agendamentos, procedimentos mais procurados e log de auditoria |
| Locais | `/admin/locais` | Salas com horário de funcionamento, intervalo e dias da semana |
| Profissionais | `/admin/profissionais` | Profissionais, e-mail e procedimentos que cada um realiza |
| Horários (RF04) | `/admin/horarios` | Datas do mês (calendário) em que cada profissional atende em cada local e bloqueios (férias, congressos, folgas) |
| Clientes | `/admin/clientes` | Dados de contato e consentimento da LGPD |
| Procedimentos | `/admin/procedimentos` | Duração, valor e orientações ao cliente |
| Dados da organização | `/admin/organizacao` | Nome (único), nome e CNPJ da clínica |
| Equipe | `/admin/equipe` | Convites por e-mail, papel (dono, membro, profissional) e remoção de acesso |
| Minha agenda · Meu cadastro | `/minha-agenda`, `/meu-cadastro` | Telas do papel profissional |

### Organizações (multi-tenant)

- **Primeiro acesso:** quem entra com Google e não tem vínculo com nenhuma organização cria a sua,
  digitando um nome **único** (sem diferença de maiúsculas, acentos ou espaços). Ela nasce vazia,
  com uma clínica, e a pessoa é a **dona**.
- **Convites:** o dono convida pelo e-mail Google na tela **Equipe**. Quando o convidado entrar com
  esse e-mail, a organização já aparece para ele.
- **Várias organizações:** uma conta pode ser dona de uma e convidada em outras, e pode criar uma nova
  a qualquer momento (botão **Trocar**). Com mais de um vínculo, a lista aparece depois do login; a
  última escolhida é lembrada.
- **Isolamento:** toda chamada leva o cabeçalho `X-Organizacao-Id`; o servidor confere o vínculo e
  só enxerga os dados da clínica daquela organização. Um id de outra organização responde 404.
- **Profissional e equipe:** o profissional tem um e-mail (opcional, único na clínica). Quando é o
  mesmo e-mail de um membro da Equipe, os dois são a mesma pessoa: a Equipe mostra o nome do
  profissional e lista os profissionais com e-mail que ainda não têm acesso, para o dono convidar.
- **Papéis:**
  - **dono**: tudo, mais convidar, trocar papéis, remover e editar os dados da organização;
  - **membro**: usa o sistema todo (agenda, cadastros, relatórios, WhatsApp);
  - **profissional**: acesso restrito. Vê só os próprios atendimentos (**Minha agenda**), registra
    presença ou falta neles e edita o próprio cadastro (**Meu cadastro**: nome, CPF, registro e
    especialidade; e-mail, status e procedimentos ficam com a clínica). Exige um profissional
    cadastrado com o mesmo e-mail.

  A organização precisa ter ao menos um dono.

### Regras da agenda

- Um profissional não pode ter dois atendimentos ao mesmo tempo, e uma sala também não.
- O horário precisa estar dentro do expediente do local, fora do intervalo e em um dia de funcionamento.
- Só é possível agendar procedimentos vinculados ao profissional. Profissional sem vínculos atende todos.
- Com disponibilidade cadastrada, o profissional só pode ser agendado nos dias, horários e locais dela.
  Sem nenhuma disponibilidade, ele segue apenas o expediente do local.
- Um profissional não pode ter duas disponibilidades sobrepostas (estar em dois locais ao mesmo tempo).
- Nenhum horário é oferecido durante um bloqueio. Ao cadastrar um bloqueio, o sistema avisa quantos
  agendamentos já existem no período para a recepção remarcar.
- A tela de agendamento só mostra horários livres, de 30 em 30 minutos.
- Um procedimento extra soma valor e tempo ao atendimento, desde que não invada o próximo horário.
- Ao reativar um agendamento cancelado, o sistema confere se o horário continua livre.
- As verificações e a gravação acontecem na mesma transação, então dois usuários não conseguem
  reservar o mesmo horário ao mesmo tempo.

### LGPD e segurança

- Login com conta Google (Firebase Authentication). O servidor valida o token em todas as rotas `/api`.
- O acesso a cada organização depende do vínculo do e-mail (verificado pelo Google) com ela.
- O consentimento do cliente é registrado com data.
- Nada é apagado de verdade: registros arquivados recebem `deleted_at` e o histórico é preservado.
- Toda alteração gera um registro em `logs_auditoria` (usuário, ação, entidade e data).
- Os dados enviados são validados com Zod no servidor.

## Tecnologias

- **Front-end:** React 19, TypeScript, Vite, Tailwind CSS 4, Recharts, Lucide e Sonner
- **Back-end:** Node.js, Express, Zod e jose (validação dos tokens do Firebase)
- **Banco:** Supabase em produção (conexão PostgreSQL com `pg`) e SQLite no desenvolvimento (`better-sqlite3`)
- **Testes:** `node:test` + Supertest

## Estrutura

```text
server.ts                 inicialização (banco, API, Vite ou arquivos do build)
server/
  app.ts                  raiz de composição: liga repositórios, serviços e controladores
  dominio/                entidades e objetos de valor (Agendamento, Local, Profissional, Disponibilidade…)
  repositorios/           acesso a dados: todo o SQL, convertendo linhas em entidades
  servicos/               casos de uso (agendar, cadastros, horários, WhatsApp, relatórios, organizações e equipe)
  controladores/          rotas HTTP: validam a entrada e chamam os serviços
  config.ts               variáveis de ambiente
  auth.ts                 login Google, organização da requisição e limite do papel profissional
  organizacoes.ts         organizações: nome único, criação com clínica e dono, vínculos
  horarios.ts             cálculos de horário (expediente, intervalo, horários livres)
  validacao.ts            esquemas Zod
  banco/                  conexão SQLite/PostgreSQL, tabelas e dados de demonstração
  whatsapp/               cliente da WhatsApp Cloud API
src/
  paginas/                telas
  layout/                 menu lateral, cabeçalho e painel do WhatsApp
  ui/                     componentes visuais
  auth/  lib/             login, chamadas à API e formatação
tests/                    testes do domínio, das regras de horário, da API, do WhatsApp e das organizações
scripts/                  dados de demonstração e gerador da migração do Supabase
supabase/                 migração gerada (RLS + restrições) e webhook antigo do WhatsApp
```

Arquitetura, padrões de projeto e convenções: veja [docs/ARQUITETURA.md](docs/ARQUITETURA.md).

## Como rodar

Pré-requisitos: Node.js 22 ou superior.

```bash
npm install
cp .env.example .env      # no PowerShell: Copy-Item .env.example .env
npm run dev               # http://localhost:3000
```

Sem `SUPABASE_DB_URL`, o servidor usa o arquivo `agendaflex.db` (SQLite). Ao entrar pela primeira vez,
crie sua organização; para ter dados de exemplo nela, rode:

```bash
npm run demo -- "Nome da sua organização"
# ou, para criar a organização já com dados:
npm run demo -- "Clínica Exemplo" --dono seu.email@gmail.com
```

Os dados de demonstração só entram numa organização vazia. Bancos da versão anterior são migrados
sozinhos ao iniciar: a clínica existente vira a organização "Clínica Integrada AgendaFlex", e o
e-mail de `DONO_ORGANIZACAO_DEMO` vira o dono dela.
O login usa o projeto Firebase definido em `firebase-applet-config.json`. Para usar outro domínio,
adicione-o em **Firebase Console → Authentication → Settings → Authorized domains**.

| Variável | Uso |
| --- | --- |
| `SUPABASE_DB_URL` | String de conexão do Supabase. Vazia = SQLite local. Obrigatória em produção, pois o disco do Cloud Run é apagado a cada reinício. (`DATABASE_URL` também é aceita.) |
| `DONO_ORGANIZACAO_DEMO` | E-mail do dono da organização de demonstração da versão anterior (ligado ao iniciar, se ela não tiver dono). |

`ALLOWED_EMAILS` não é mais usada: qualquer conta Google entra e cria a própria organização, ou entra
na que a convidou. No Google AI Studio, configure as variáveis no painel **Secrets**.

### Usando o Supabase

1. Crie um projeto em [supabase.com](https://supabase.com).
2. Em **Project Settings → Database → Connection string**, copie a string do **Session pooler**
   e troque `[YOUR-PASSWORD]` pela senha do banco.
3. Coloque essa string em `SUPABASE_DB_URL` (no `.env` ou nos Secrets).
4. Inicie o servidor. Na primeira vez ele cria as tabelas e as proteções. Para dados de exemplo,
   use `npm run demo` com a mesma `SUPABASE_DB_URL`.

As tabelas ficam com Row Level Security ligada e sem políticas: a API REST pública do Supabase
(chave `anon`) não enxerga nenhum dado. Só o servidor (usuário `postgres`) e a Edge Function do
WhatsApp (`service_role`) acessam o banco.

Se preferir criar o banco antes, rode `npm run supabase:sql` e aplique
`supabase/migrations/001_agendaflex.sql` pelo SQL Editor ou com `supabase db push`.

As respostas reais do WhatsApp chegam pelo próprio servidor (veja a seção **WhatsApp**).
A função `supabase/functions/whatsapp-webhook` é a alternativa anterior, para provedores que enviam
`{ agendamento_id, resposta }`: publique com `supabase functions deploy whatsapp-webhook` e defina o
segredo `WHATSAPP_WEBHOOK_SECRET`.

## WhatsApp

A confirmação usa a **WhatsApp Cloud API** oficial da Meta. Sem as variáveis `WHATSAPP_*`, o sistema
fica no **modo simulado**: as mensagens só são registradas e o painel do WhatsApp faz o papel do cliente.

### Como funciona

1. Ao criar um agendamento, o cliente recebe o pedido de confirmação (template aprovado).
2. Ele responde **1** / **sim** / **confirmar** ou **2** / **não** / **cancelar** (botões de resposta rápida também valem).
3. A Meta chama o webhook `POST /api/whatsapp/webhook`. O sistema acha o agendamento pela mensagem
   respondida ou, se não houver, pelo próximo agendamento pendente daquele telefone.
   O número de WhatsApp é **um só para todas as organizações**: se o mesmo telefone for cliente em
   duas organizações e responder sem citar a mensagem, vale o próximo agendamento pendente entre elas.
4. Confirmar marca o agendamento como **Confirmado**. Cancelar cancela e libera o horário.
   O cliente recebe uma resposta automática e tudo vai para a auditoria.
5. O painel mostra se cada mensagem foi enviada, entregue, lida ou falhou. **Lembrar** reenvia o pedido.

### Configuração

1. Em [developers.facebook.com](https://developers.facebook.com/apps), crie um app do tipo **Business** e adicione o produto **WhatsApp**.
2. Em **WhatsApp → API Setup**, copie o **Phone number ID** e o **token**. O token temporário dura 24 h;
   para uso contínuo, gere um token permanente de **System User** no Meta Business Suite.
   Com o número de teste da Meta, só é possível enviar para até 5 números cadastrados nessa mesma tela.
3. Em **WhatsApp Manager → Modelos de mensagem**, crie um template da categoria **Utilidade**, idioma
   **Português (BR)**, com este corpo:

   ```text
   Olá, {{1}}! Seu horário de {{2}} ficou para {{3}} às {{4}}. Responda 1 para confirmar ou 2 para cancelar.
   ```

   ({{1}} nome, {{2}} procedimento, {{3}} data, {{4}} hora). Opcionalmente, adicione os botões de resposta
   rápida **Confirmar** e **Cancelar**. Aguarde a aprovação e informe o nome em `WHATSAPP_TEMPLATE`.
4. Em **WhatsApp → Configuration → Webhook**, informe a URL `https://SEU-DOMINIO/api/whatsapp/webhook`,
   o mesmo `WHATSAPP_VERIFY_TOKEN` do `.env`, e assine o campo **messages**.
   Rodando local, exponha a porta 3000 com um túnel HTTPS (ex.: `ngrok http 3000` ou `cloudflared tunnel --url http://localhost:3000`).
5. Copie o **App Secret** (App settings → Basic) para `WHATSAPP_APP_SECRET`. Sem ele, o webhook recusa todas as chamadas.

| Variável | Uso |
| --- | --- |
| `WHATSAPP_TOKEN` | Token de acesso da Graph API |
| `WHATSAPP_PHONE_NUMBER_ID` | Número remetente |
| `WHATSAPP_VERIFY_TOKEN` | Verificação do webhook (texto escolhido por você) |
| `WHATSAPP_APP_SECRET` | Valida a assinatura `X-Hub-Signature-256` das chamadas da Meta |
| `WHATSAPP_TEMPLATE` | Template do pedido de confirmação. Vazio = texto livre, que a Meta só entrega se o cliente escreveu nas últimas 24 h |
| `WHATSAPP_TEMPLATE_IDIOMA` | Padrão `pt_BR` |
| `WHATSAPP_API_VERSAO` | Padrão `v23.0` |

## Scripts

| Comando | Descrição |
| --- | --- |
| `npm run dev` | Servidor com Vite em modo desenvolvimento |
| `npm run build` | Gera o front-end em `dist/` |
| `npm start` | Servidor (com `NODE_ENV=production`, serve o `dist/`) |
| `npm test` | Testes das regras de horário e da API |
| `npm run test:supabase` | Testes da API, das organizações e dos horários num PostgreSQL/Supabase descartável (`TEST_SUPABASE_DB_URL`; as tabelas são apagadas) |
| `npm run demo -- "Nome" [--dono email]` | Dados de demonstração numa organização vazia (cria a organização com `--dono`) |
| `npm run supabase:sql` | Gera `supabase/migrations/001_agendaflex.sql` a partir do esquema do servidor |
| `npm run lint` | Verificação de tipos (TypeScript) |

## Autor

Desenvolvido por **[MoraisGui01](https://github.com/MoraisGui01)**.
