---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.3
target_file: test/videos-create.e2e-spec.ts
---

# POST /videos — Plano de testes

## Application Overview

O primeiro pedido reserva o endereço permanente e a sessão de envio no canal identificado pelo JWT. Estes cenários param antes do primeiro PUT de mídia.

## Test Scenarios

### 1. POST /videos

**Setup:** Inicializar a aplicação Nest com as migrações aplicadas, guard JWT, pipes e filtros HTTP do backend. Usar Supertest e serviços do Compose de teste. Antes de preparar dados, conferir que `SELECT current_database()` retorna o `TEST_DB_NAME` descartável, com sufixo `_test`, usado em `DB_NAME` e `DB_DATABASE`. Isolar bucket e fila da execução. Preparar fixtures independentes por cenário e limpar apenas recursos de teste. Rodar em série e encerrar aplicação, conexões e clientes no teardown.

#### 1.1. criar-no-canal-e-repetir-o-pedido

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-12T00:32:14Z

**Setup:** Preparar as contas A e B com canais distintos e uma chave de idempotência inédita K. Usar o JWT de A.

**Steps:**

1. Enviar `POST /videos` com `Idempotency-Key: K` e `{"title":"Aula","sizeBytes":8192}`.
   - expect: 201 com `state: "draft"`, `code`, `videoUrl`, `uploadId`, tamanho de parte e validade da sessão. Antes de qualquer PUT, ler o vídeo e a sessão no banco e conferir o vínculo com o canal de A.
2. Repetir o POST com os mesmos dados e K, depois repetir K alterando o título.
   - expect: O replay idêntico retorna 200 com o mesmo código, endereço e sessão. O pedido alterado retorna 409 `IDEMPOTENCY_CONFLICT`. Continua existindo um único rascunho e uma sessão para A/K.

#### 1.2. aceitar-o-limite-inclusivo

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-12T00:32:14Z

**Setup:** Usar o limite em bytes configurado no SI-03.1 (proposta de 10.000.000.000) e uma chave distinta por pedido. Somente o tamanho é declarado.

**Steps:**

1. Enviar `POST /videos` com título válido e `sizeBytes` igual ao limite. Repetir com outra chave e limite mais um byte.
   - expect: O primeiro recebe 201. O segundo recebe 413 `VIDEO_TOO_LARGE`, sem sessão, rascunho ou autorização para a segunda chave.

#### 1.3. preservar-os-dois-rascunhos-na-colisao

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-12T00:32:14Z

**Setup:** Preparar dois canais e chaves distintas. Injetar o gerador de código de teste para devolver C na primeira reserva de cada pedido e D no retry. Sincronizar as chamadas antes da disputa pela restrição real.

**Steps:**

1. Disparar simultaneamente os dois `POST /videos`, um por dono, com o mesmo título. Aguardar ambas as respostas.
   - expect: Duas respostas 201 com códigos distintos, C e D, e sessões distintas. Pelo ID da sessão de cada resposta, confirmar no banco que o respectivo vídeo está em `draft` no canal correto. O primeiro registro que reservou C continua com C.

#### 1.4. recusar-inicio-sem-sessao-autenticada

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-12T00:32:14Z

**Setup:** Reservar K para o cenário e omitir o JWT.

**Steps:**

1. Enviar `POST /videos` com K, título válido e 8192 bytes declarados.
   - expect: 401. A contagem de vídeos e sessões permanece igual à inicial.

#### 1.5. retomar-apos-falha-de-inicializacao-no-storage

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-12T00:32:14Z

**Setup:** Indisponibilizar o MinIO do projeto de testes para a inicialização multipart. Manter a API e o PostgreSQL acessíveis e restaurar a conectividade na limpeza.

**Steps:**

1. Enviar `POST /videos` como A, com K e corpo válido. Guardar o vídeo e a sessão já reservados no PostgreSQL.
   - expect: 503 `STORAGE_UNAVAILABLE`. O rascunho pertence a A e o cliente ainda não tem autorização para gravar partes.
2. Restabelecer o MinIO e repetir o POST com a mesma K e corpo.
   - expect: 200 com o código e `uploadId` reservados. A sessão possui um multipart utilizável e o banco conserva um único vídeo para A/K.

## Cobertura complementar

O teste de integração `src/videos/start-upload.integration-spec.ts` exercita a reserva concorrente e a restrição de unicidade no PostgreSQL (critério 2). O cenário 1.3 verifica também as duas respostas HTTP. [Plano da Fase 03](../../docs/phases/phase-03-videos/phase-03-videos.md)
