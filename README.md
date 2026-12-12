# StreamTube — Plataforma de Compartilhamento de Vídeos

Projeto da disciplina **Desenvolvimento de Aplicações de IA** do MBA de Engenharia de Software com IA da [Full Cycle](https://fullcycle.com.br).

Este é um projeto greenfield desenvolvido para demonstrar como construir uma aplicação do zero utilizando IA de forma adequada no processo de desenvolvimento.

## Professor

<a href="https://github.com/argentinaluiz">
    <img src="https://avatars.githubusercontent.com/u/4926329?v=4?s=100" width="100px;" alt=""/>
    <br />
    <sub>
        <b>Luiz Carlos</b>
    </sub>
</a>

---

## Quadro Branco

- [Quadro Branco](./whiteboard.svg)

---

## 🎨 Design System (Figma)

- [FC Tube.fig](./FC%20Tube.fig) — arquivo-fonte do **design system** do projeto no Figma.
- [FC Tube sem padrão.fig](./FC%20Tube%20sem%20padr%C3%A3o.fig) — arquivo-fonte puro, sem tokens, cores, tipografia e espaçamento.

Contém os fundamentos visuais do StreamTube — tokens (cores, tipografia, espaçamento, raios), componentes e as telas da plataforma. É a referência de design para a implementação do frontend: os componentes em `next-frontend/components/ui` (shadcn) e os tokens em `next-frontend/app/globals.css` derivam deste arquivo. Abra-o no Figma (`Arquivo → Importar`) para consultar especificações e estados visuais.

---

## 📋 Pré-requisitos

- Docker e Docker Compose
- Node.js v25+ (para rodar os testes E2E do Playwright no host)
- npm

## Ferramenta de IA

Para usar o workflow no OpenAI Codex, abra `codex` na raiz deste repositório, confirme a confiança no projeto e inicie uma nova sessão após mudanças na configuração. As instruções estão em [AGENTS.md](./AGENTS.md). Use `/skills` para localizar as skills do projeto e `/mcp` para conferir os servidores.

No prompt, `$plan-pipeline` explica o fluxo. Para um escopo escolhido, a sequência é `$plan-context`, `$plan-validate`, `$plan-resolve` se houver pendências, nova validação e `$plan-build`. Use `$plan-test-specs` quando houver placeholders e `$implement` quando quiser executar o plano. As etapas aceitam o número da fase ou o slug conforme a skill.

A [configuração MCP](./.codex/config.toml) conecta o Postgres pelo Node.js/npx no host, usando a porta publicada pelo backend. Para outro banco, exporte `STREAMTUBE_DATABASE_URL` antes de abrir o Codex. O Context7 usa HTTPS e aceita uma chave opcional em `CONTEXT7_API_KEY`. Para etapas com Figma, conecte um MCP Figma compatível com as operações da skill. O exemplo local `figma_desktop` pode ser habilitado quando o servidor do aplicativo estiver ativo.

Com Python 3.11+ e o Codex CLI autenticado, rode `python3 scripts/test-codex-workflow.py` para conferir os vínculos da fundação, o registro dos MCPs e a resposta de `$plan-validate` a um contexto parcial em um repositório temporário.

## 🏗️ Arquitetura

O projeto é um monorepo baseado em containers Docker. Cada subprojeto sobe sua própria stack via `docker compose`.

- **Frontend** (Next.js 16, App Router + React Server Components) — interface da plataforma. Segue o **modelo BFF**: o navegador nunca chama a API NestJS diretamente; todo tráfego passa por Route Handlers same-origin em `app/api/**`, que fazem proxy server-side para a API.
- **API** (NestJS 11) — regras de negócio, autenticação (JWT + refresh token rotation), envio de e-mails e acesso ao banco.
- **Database** (PostgreSQL 17) — usuários, canais, tokens de autenticação e dados dos vídeos.
- **Email Service** (Mailpit) — captura os e-mails transacionais (confirmação de conta e recuperação de senha) em uma UI local.
- **Video Worker** (FFmpeg) — processamento de vídeos em segundo plano.
- **Object Storage** (S3/MinIO) — originais, capas e cópias de reprodução em um bucket privado.
- **Message Queue** (BullMQ/Redis) — recebe os pedidos de processamento registrados na outbox do PostgreSQL.

O diagrama de arquitetura completo (C4) está em `docs/diagrams/software-arch.mermaid`.

## 🚀 Como rodar

Os dois subprojetos têm stacks Docker **separadas**. Suba primeiro o backend, rode as migrations e depois o frontend.

### 1. Backend

A partir de um clone novo, use um projeto Docker Compose com banco vazio.
Se já houver um banco de desenvolvimento com tabelas e histórico de migrations
vazio, preserve-o e use outro projeto Compose com portas livres.

```bash
cd nestjs-project
cp .env.example .env
docker compose up -d
docker compose ps
docker compose exec db pg_isready -U streamtube
docker compose exec nestjs-api npm ci
docker compose exec nestjs-api npm run migration:run
docker compose exec -d nestjs-api npm run start:dev
```

Depois que o NestJS iniciar, `curl -fsS http://localhost:3000/` deve retornar
`Hello World!`. As conexões entre contêineres usam os nomes dos serviços.
Para o navegador, os links de vídeo usam o endereço publicado do MinIO.

| Serviço | URL ou porta padrão |
|---------|--------------------|
| API NestJS | http://localhost:3000 |
| PostgreSQL | `localhost:5432`, banco `streamtube` |
| Mailpit | http://localhost:8025 |
| MinIO | http://localhost:9000 |
| Redis e worker | Rede interna do Compose |
| Swagger | http://localhost:3000/api/docs com `SWAGGER_ENABLED=true` |

Veja os detalhes de configuração e teste no [guia do backend](nestjs-project/CLAUDE.md).

### 2. Frontend (Next.js)

```bash
cd next-frontend

# Garanta que o .env.local existe (veja .env.example)
# API_URL aponta para o backend; SESSION_PASSWORD protege a sessão (iron-session)

docker compose up -d
docker compose exec next-frontend npm install        # apenas na primeira vez
docker compose exec -d next-frontend npm run dev
```

A aplicação ficará disponível em **http://localhost:3001**.

> As stacks são separadas, então o frontend acessa o backend via `host.docker.internal:3000` (configurado em `next-frontend/.env.local` e no `extra_hosts` do compose).

## 🧪 Testes

### Backend (Jest)

Prepare o banco descartável e as instâncias Redis de teste seguindo o
[guia do backend](nestjs-project/CLAUDE.md#test-execution). Rode os dois comandos
em sequência.

```bash
cd nestjs-project
docker compose exec nestjs-api npm test -- --runInBand
docker compose exec nestjs-api npm run test:e2e -- --runInBand
```

Sufixos: `*.spec.ts` (unitário), `*.integration-spec.ts` (integração com banco real), `*.e2e-spec.ts` (end-to-end). Testes de integração/e2e rodam com `--runInBand`.

### Frontend (Vitest + Playwright)

```bash
cd next-frontend
docker compose exec next-frontend npm test            # unitários + integração (Vitest + MSW)
npx playwright test                                   # end-to-end (no host, com dev server em MSW_ENABLED=true)
```

Sufixos: `*.test.ts(x)` (unitário), `*.integration.test.ts(x)` (Route Handlers com MSW), `*.e2e-spec.ts` (Playwright). MSW intercepta as chamadas à API NestJS — os testes nunca batem no backend real.

## ✅ Funcionalidades implementadas

**Fase 01 — Configuração base** e **Fase 02 — Autenticação** estão concluídas (backend + frontend).

### Autenticação (Fase 02)

Fluxo completo de **cadastro → confirmação por e-mail → login → recuperação de senha**, com canal criado automaticamente para cada usuário (a partir do prefixo do e-mail).

Endpoints da API (`nestjs-project`):

| Método & Rota | Descrição |
|---------------|-----------|
| `POST /auth/register` | Cadastro de usuário (cria usuário + canal) |
| `GET /auth/confirm-email?token=` | Confirmação de conta via link do e-mail |
| `POST /auth/resend-confirmation` | Reenvio do e-mail de confirmação |
| `POST /auth/login` | Login (retorna access + refresh token) |
| `POST /auth/refresh` | Rotação de refresh token (com family + grace period) |
| `POST /auth/logout` | Revoga os refresh tokens da sessão |
| `POST /auth/forgot-password` | Solicita e-mail de recuperação de senha |
| `POST /auth/reset-password` | Redefine a senha via token |
| `GET /auth/me` | Dados do usuário autenticado (protegido por JWT) |

Telas e Route Handlers BFF (`next-frontend`):

- `/(auth)/signup`, `/(auth)/login`, `/(auth)/forgot-password` — formulários com React Hook Form + Zod e validação inline.
- `app/api/auth/{signup,login,logout,forgot-password}` — proxy same-origin para a API.

Segurança: senhas com **Argon2**, **JWT** com `JwtAuthGuard` global (opt-out via `@Public()`), **rotação de refresh token** com detecção de reuso, **rate limiting** (`ThrottlerGuard`) nos endpoints de auth, e sessão no navegador via **iron-session** (cookies HTTP-only).

### Upload e processamento de vídeos (Fase 03)

A API cria um rascunho no canal do dono. O cliente envia até 10 GB diretamente
ao MinIO e pode retomar pelas partes confirmadas. Após a aceitação, o worker
extrai os metadados e gera a capa. O dono consulta o estado pelo código permanente,
pede um link de reprodução por trechos e baixa o original. A interface de vídeos
e a publicação estão previstas para fases posteriores.

- [Decisões técnicas](docs/decisions/technical-decisions-phase-03-videos.md)
- [Plano da Fase 03](docs/phases/phase-03-videos/phase-03-videos.md)
- [Progresso, roteiro de 10 GB e evidências](docs/phases/phase-03-videos/progress.md)
- [Contrato OpenAPI](nestjs-project/openapi.json)

## 🛠️ Estrutura do Projeto

```
green-field-ia-project/
├── docs/
│   ├── project-plan.md                  # Planejamento geral do projeto
│   ├── phases/                          # Planos e implementação por fase
│   │   ├── phase-01-configuracao-base/
│   │   ├── phase-02-auth/               # Auth (backend)
│   │   ├── phase-02-auth-frontend/      # Auth (frontend)
│   │   └── phase-03-videos/             # Vídeos (backend), ensaio e evidências
│   └── diagrams/
│       └── software-arch.mermaid        # Diagrama de arquitetura (C4)
├── nestjs-project/                      # Backend API (NestJS 11)
│   ├── src/
│   │   ├── auth/                        # Cadastro, login, JWT, refresh, reset de senha
│   │   ├── users/                       # Entidade e serviço de usuários
│   │   ├── channels/                    # Canal 1:1 por usuário (nickname do e-mail)
│   │   ├── mail/                        # Envio de e-mails (templates Handlebars)
│   │   ├── common/                      # Filtros, pipes e exceptions de domínio
│   │   ├── config/                      # Configs namespaced (Joi)
│   │   ├── videos/                      # API de vídeos, fila e worker
│   │   └── database/                    # data-source, migrations e seeds
│   ├── test/                            # Testes E2E e roteiro em si-03.12/
│   ├── compose.yaml                     # API, PostgreSQL, Mailpit, MinIO, Redis e worker
│   ├── Dockerfile.dev
│   └── Dockerfile.worker
├── next-frontend/                       # Frontend (Next.js 16, App Router)
│   ├── app/                             # Rotas, layouts, páginas e Route Handlers BFF
│   ├── components/                      # Componentes de auth, UI (shadcn) e ícones
│   ├── lib/                             # env, api (openapi-fetch), auth/session
│   ├── mocks/                           # MSW (handlers + server)
│   ├── tests/                           # E2E (Playwright)
│   ├── compose.yaml                     # Docker Compose (dev server)
│   └── Dockerfile.dev
├── CLAUDE.md                            # Instruções para IA
├── FC Tube.fig                          # Design system do projeto (Figma)
├── whiteboard.svg                       # Quadro branco do projeto
└── README.md
```

## 📚 Fases do Projeto

| Fase | Descrição | Status |
|------|-----------|--------|
| **01** | Configuração Base do Projeto | ✅ Concluída |
| **02** | Cadastro, Login e Gerenciamento de Conta | ✅ Concluída |
| **03** | Upload e Processamento de Vídeos | ✅ Concluída (backend) |
| **04** | Gerenciamento de Vídeos e Canal | ⏳ Planejada |
| **05** | Página de Visualização do Vídeo | ⏳ Planejada |
| **06** | Interações Sociais (Likes, Comentários, Inscrições) | ⏳ Planejada |
| **07** | Página Inicial, Busca e Finalização | ⏳ Planejada |

Detalhes completos em `docs/project-plan.md`.

## 📖 Stack Tecnológica

| Camada | Tecnologia |
|--------|------------|
| Frontend | Next.js 16, React 19, TypeScript, Tailwind CSS 4, shadcn/ui, React Hook Form + Zod, iron-session, openapi-fetch |
| Backend | NestJS 11, TypeScript, TypeORM, JWT, Argon2, Mailer (Handlebars) |
| Banco de Dados | PostgreSQL 17 |
| E-mail (dev) | Mailpit |
| Vídeos | MinIO, AWS SDK v3, BullMQ, Redis, FFmpeg/ffprobe |
| Containerização | Docker, Docker Compose |
| Testes | Jest, Supertest (backend); Vitest, MSW, Playwright (frontend) |
| Qualidade | ESLint, Prettier |
</content>
