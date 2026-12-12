---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.9
target_file: test/videos-status.e2e-spec.ts
---

# GET /videos/:code — Plano de testes

## Application Overview

O endereço permanente expõe o estado persistido ao dono do canal. Consultar o vídeo deve ser uma operação de leitura em todos os estados.

## Test Scenarios

### 1. GET /videos/:code

**Setup:** Inicializar a aplicação Nest com as migrações aplicadas, guard JWT, pipes e filtros HTTP do backend. Usar Supertest e serviços do Compose de teste. Antes de preparar dados, conferir que `SELECT current_database()` retorna o `TEST_DB_NAME` descartável, com sufixo `_test`, usado em `DB_NAME` e `DB_DATABASE`. Isolar bucket e fila da execução. Preparar fixtures independentes por cenário e limpar apenas recursos de teste. Rodar em série e encerrar aplicação, conexões e clientes no teardown.

#### 1.1. consultar-rascunho-e-repetir-sem-efeitos

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-12T00:32:14Z

**Setup:** Criar um rascunho de A. Com publicador e worker de teste em repouso, capturar estado SQL, contagem de eventos da versão e de jobs da fila isolada.

**Steps:**

1. Com o JWT de A, fazer duas vezes GET no mesmo `/videos/{code}`.
   - expect: Ambas retornam 200 com o código, título e `state: "draft"`. Nenhum link assinado ou chave privada é exposto. Estado e contagens de eventos e jobs conservam os valores iniciais.

#### 1.2. consultar-quatro-estados-pelo-endereco-permanente

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-12T00:32:14Z

**Setup:** Preparar fixtures coerentes de A para cada estado, com duração e metadados conhecidos na pronta e erro `UNSUPPORTED_FORMAT` com explicação na que falhou. Preparar capa e objeto de reprodução da versão pronta.

**Steps:**

1. Como A, consultar o código de cada fixture com GET.
   - expect: Todas respondem 200. `draft` identifica o rascunho e `processing` o vídeo aceito. Em `ready`, conferir duração e metadados das fixtures e os caminhos da API para pedir playback e download. Em `error`, conferir o código da falha e mensagem legível. Nenhuma resposta contém URLs temporárias ou chaves do MinIO.
2. Alterar somente o título da fixture pronta no banco. Repetir GET pelo caminho guardado antes da alteração.
   - expect: 200 com o novo título, o mesmo código e o mesmo estado.

#### 1.3. consultar-com-outra-conta

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-12T00:32:14Z

**Setup:** Preparar um rascunho de A, um código inexistente e JWT válido de B.

**Steps:**

1. Com o JWT de B, fazer GET para o código de A e para o inexistente. Repetir a consulta ao código de A sem JWT.
   - expect: B recebe o mesmo 404 `VIDEO_NOT_FOUND` nos dois casos, sem título ou estado. O pedido sem JWT recebe 401.

## Cobertura complementar

O ciclo e a proteção de resultados contra entregas repetidas são exercitados no SI-03.8 por `src/videos/processing-state.spec.ts` e `src/videos/video-worker.integration-spec.ts`. Aqui, fixtures persistidas permitem verificar os quatro contratos sem depender da velocidade do worker. [Plano da Fase 03](../../docs/phases/phase-03-videos/phase-03-videos.md)
