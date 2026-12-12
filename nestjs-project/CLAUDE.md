# CLAUDE.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps   # all services must show status "running"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`.
- **Redis:** `docker compose exec redis redis-cli ping` — expect `PONG`.
- **MinIO:** `docker compose exec nestjs-api curl -fsS http://minio:9000/minio/health/live`.
- **Mailpit:** `docker compose exec nestjs-api curl -fsS -o /dev/null http://mailpit:8025/api/v1/info`.
- **Worker:** `docker compose ps video-worker` shows a healthy worker after it checks the scratch directory, FFmpeg/ffprobe, MinIO and Redis.

Only start the NestJS dev server (`npm run start:dev`) when the user **explicitly** asks to run the application — never as part of "start the environment".

## Development Environment

This project runs inside Docker. Start in `nestjs-project/` with local settings
based on [`.env.example`](.env.example). Always use the container for development.

```bash
# From nestjs-project/ on the first run
cp .env.example .env
docker compose up -d
docker compose exec db pg_isready -U streamtube
docker compose exec nestjs-api npm ci
docker compose exec nestjs-api npm run migration:run
docker compose exec nestjs-api npm run start:dev
```

Use the setup block with a fresh database. If an existing schema has tables but
an empty migration history, preserve it and use a separate database and Compose
project for the full video flow. The worker needs the video tables to recover
processing attempts.

Services:

- `nestjs-api` — container de desenvolvimento da API, porta `3000`. Inicie o servidor separadamente com `npm run start:dev`.
- `db` — PostgreSQL 17, porta `5432`, banco de desenvolvimento `streamtube`.
- `mailpit` — SMTP na porta `1025` e interface na porta `8025`.
- `minio`, `redis` e `video-worker` — veja [Vídeos](#vídeos).

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Check container logs
docker compose logs nestjs-api
docker compose logs db

# Tear down the entire environment
docker compose down
```

## Commands

**Strict rule:** every `npm`, `npx`, `node`, `tsc`, and test command runs **inside the container**, never on the host. Running on the host causes env-var divergence (`DB_HOST` resolves to `localhost` instead of the Compose service), uses a different Node version, and produces results that do not reflect what runs in CI/prod.

### Container-only commands (always prefix with `docker compose exec nestjs-api`)

```bash
npm run start:dev                        # Dev server with hot-reload
npm run build                            # Compile to dist/
npm run start:prod                       # Run compiled build

npm test -- --runInBand                  # Unit and integration tests (serial)
npm run test:watch                       # Unit tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e -- --runInBand           # End-to-end tests (serial)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting
```

### Host-only commands (Docker / connectivity probes)

```bash
docker compose ps
docker compose logs nestjs-api
docker compose exec db pg_isready -U streamtube
curl http://localhost:3000
```

### Test execution

Integration and e2e suites share a single test database. They **must** be run with `--runInBand`:

```bash
docker compose exec nestjs-api npm test -- --runInBand
docker compose exec nestjs-api npm run test:e2e -- --runInBand
```

Both Jest configurations load `test/setup-env.ts` after dotenv. It sets
`DB_NAME` (application/E2E) and `DB_DATABASE` (integration helper) to the same
disposable database: `TEST_DB_NAME`, default `streamtube_setup_test`. Custom names
must end with `_test`. The development `.env` is left unchanged.

Create the disposable database once. Run the creation command only if it is absent:

```bash
docker compose exec db createdb -U streamtube streamtube_setup_test
docker compose exec db psql -X -U streamtube -d streamtube_setup_test -Atc 'SELECT current_database()'
docker compose exec -e DB_NAME=streamtube_setup_test nestjs-api npm run migration:run
```

Use `streamtube_setup_test` for the complete backend suites. The video tests
check this exact name through their active connection. The E2E script requires
the explicit `--runInBand` flag.
Never repair development migration history by copying test history or resetting
the development schema.

Parallel execution causes FK violations, deadlocks, and cross-suite contamination because suites truncate or seed shared tables concurrently.

During active development, run only the tests related to the file being changed (`npm test -- path/to/file.spec.ts`). Before declaring a task done, run the full suite — see the global `CLAUDE.md` → "Definition of Done (Technical)".

Antes das suítes completas, suba as duas instâncias descartáveis de Redis usadas
pelos testes de interrupção. Os comandos abaixo presumem o nome padrão do
projeto Compose, `nestjs-project`.

```bash
docker run -d --name streamtube-si035-redis --network nestjs-project_default redis:7-alpine sh -c 'while true; do redis-server --save "" --appendonly no; sleep 8; done'
docker run -d --name streamtube-si036-redis --network nestjs-project_default -v streamtube-si036-redis-data:/data redis:7-alpine sh -c 'while true; do redis-server --dir /data --appendonly yes --appendfsync always; sleep 4; done'
```

Use um Mailpit de testes para preservar mensagens de outras sessões. As suítes
de autenticação e e-mail limpam as mensagens do Mailpit configurado. As suítes
de vídeo criam buckets e filas exclusivos e removem esses recursos ao terminar.
Depois das duas suítes, execute em série `docker compose exec nestjs-api npx tsc --noEmit`
e `docker compose exec nestjs-api npm run lint`. O lint aplica correções,
portanto revise o diff. Remova apenas os recursos descartáveis acima com
`docker rm -f streamtube-si035-redis streamtube-si036-redis` e
`docker volume rm streamtube-si036-redis-data`.

## Vídeos

O [VideosModule](src/videos/videos.module.ts) usa a autenticação existente e
vincula cada rascunho ao canal do dono. A
[migration de vídeos](src/database/migrations/1797071108785-CreateVideos.ts)
cria `videos`, `video_uploads`, `video_outbox` e
`video_processing_attempts`. O PostgreSQL garante a unicidade do código
público e a relação entre vídeo e canal. Uma aceitação registra a referência ao
original, o estado `processing` e o pedido na outbox em uma única transação.

As seis rotas exigem um token do dono. Gere [openapi.json](openapi.json) com
`docker compose exec nestjs-api npm run openapi:export` a partir de
`nestjs-project/`.

| Rota | Pedido e resposta |
| --- | --- |
| `POST /videos` | Recebe `Idempotency-Key`, `title` e `sizeBytes`. Retorna o rascunho, o endereço permanente e a sessão em `201`, ou o mesmo resultado em `200` ao repetir a chave e os dados. |
| `POST /videos/{code}/uploads/{uploadId}/parts` | Recebe os números das partes desejadas. Retorna em `200` as partes já recebidas com tamanho e ETag e os links temporários para as partes solicitadas que faltam ou precisam ser substituídas. |
| `POST /videos/{code}/uploads/{uploadId}/complete` | Recebe a lista ordenada de números e ETags. Retorna `202` ao aceitar ou `200` com o estado atual ao repetir a mesma lista aceita. |
| `GET /videos/{code}` | Retorna `200` com o estado `draft`, `processing`, `ready` ou `error`. Em `ready` inclui duração, metadados e rotas de acesso. Em `error` inclui o motivo. |
| `POST /videos/{code}/playback-links` | Sem corpo. Emite ou renova em `200` um par `url` e `expiresAt` para ler o arquivo escolhido pelo worker, inclusive com HTTP Range. |
| `POST /videos/{code}/download-links` | Sem corpo. Emite ou renova em `200` um par `url` e `expiresAt` para baixar o original como anexo com nome seguro. |

Uma chamada sem autenticação recebe `401`. Um código alheio ou inexistente
recebe `404 VIDEO_NOT_FOUND`. A emissão de links de leitura para vídeo ainda
indisponível recebe `409 VIDEO_NOT_READY`. O OpenAPI exportado descreve também
as demais falhas por rota, como sessão expirada (`410`), limite de bytes
(`413`) e armazenamento indisponível (`503`).

O cliente envia as partes diretamente ao bucket privado do MinIO e retoma o
envio usando o registro de partes do storage. O limite é de 10.000.000.000
bytes, com partes padrão de 16 MiB, sessão de 24 horas e links de 15 minutos por
padrão. API e worker conectam ao MinIO pelo serviço `minio`. Os links assinados
usam `VIDEO_S3_PUBLIC_ENDPOINT`, por padrão `http://localhost:9000`, e devem
ser usados como emitidos. Configure `VIDEO_CORS_ORIGIN` para a origem do
navegador. A leitura por trechos e o upload expõem `Content-Range` e `ETag`,
respectivamente. O original, a capa e a eventual cópia de reprodução são
identificados separadamente no PostgreSQL. Um link vigente pode ser usado por
quem o possuir.

O publicador do backend entrega o evento `video.process.v1` ao BullMQ no
Redis persistente e confirma o envio na outbox após o aceite da fila. O
[worker](src/videos/video-worker.ts) executa em um contêiner próprio, reserva
a tentativa no PostgreSQL e usa disco temporário, ffprobe e FFmpeg. Aceita
MP4 com H.264 e áudio AAC ou sem áudio. Grava a capa e, quando necessário,
uma cópia para reprodução. Só a tentativa responsável pode registrar
`ready` e suas referências. Falhas temporárias mantêm `processing` durante
as novas tentativas. Falhas definitivas ou tentativas esgotadas resultam em
`error`.

Consulte o [roteiro do SI-03.12](../docs/phases/phase-03-videos/progress.md)
para reproduzir a transferência de 10 GB, as interrupções, o primeiro quadro
no navegador e a comparação do SHA-256 do download.

## Long-running Processes

Commands that never exit (dev server, watch modes) must be run in background in the Bash tool — otherwise the agent blocks indefinitely waiting for the process to return.

This applies to: `start:dev`, `start:prod`, `test:watch`, and any other persistent process.

## Test Type Selection

Choose the suffix by what the test really does, not by where the code under test lives. The suffix is a contract that drives Jest config (`testRegex`, parallelism), CI steps, and reader expectations.

| Suffix                  | Purpose                                                              | DB / external I/O | Location                     |
|-------------------------|----------------------------------------------------------------------|-------------------|------------------------------|
| `*.spec.ts`             | **Unit** — pure logic, all collaborators mocked                      | Forbidden         | Next to the source file      |
| `*.integration-spec.ts` | **Integration** — exercises real DB, real repositories, real modules | Required          | Next to the source file      |
| `*.e2e-spec.ts`         | **End-to-end** — full HTTP cycle via `supertest`                     | Required          | `nestjs-project/test/`       |

A test that constructs a `TypeOrmModule.forRoot`, opens a connection, or hits the `db` service **must** be `*.integration-spec.ts`, never `*.spec.ts`. A test that boots the full Nest application and makes HTTP calls **must** be `*.e2e-spec.ts`.

Conventions for **how to write** each kind of test (mocking patterns, AAA structure, override strategies for global guards, etc.) live in `.claude/rules/nestjs-testing.md` and load when you edit a test file.

## Jest Configuration

These settings are required in `package.json` (jest config) and `test/jest-e2e.json` for the project's tests to work correctly:

- `setupFiles: ["dotenv/config"]` — without this, `.env` is not loaded inside the Jest process. `DB_HOST`, `JWT_SECRET`, etc. fall back to undefined or to the host's `localhost`, breaking container-to-container DNS.
- `testRegex: '.*\\.(spec|integration-spec)\\.ts$'` — covers both unit (`*.spec.ts`) and integration (`*.integration-spec.ts`) suffixes.

Do not add new test-file suffixes; if a new test type is needed, update the regex deliberately.

## Environment File Conventions

`.env` is parsed by both Docker Compose and `dotenv` — values containing shell-special characters (`<`, `>`, `|`, `&`, spaces) **must be quoted** or rewritten:

```dotenv
# Wrong — the unquoted angle brackets are shell redirection syntax and break parsing
MAIL_FROM=StreamTube <noreply@streamtube.local>

# Right — quote the value
MAIL_FROM="StreamTube <noreply@streamtube.local>"
```

Whenever possible, prefer storing only the bare address in `.env` and composing display names in code (e.g., in `mail.config.ts`) so the file stays shell-safe.

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`) registered in `AppModule`
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.
