---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.5
target_file: test/videos-upload-complete.e2e-spec.ts
---

# POST /videos/:code/uploads/:uploadId/complete — Plano de testes

## Application Overview

A API compara o manifesto do cliente com as partes reais, monta o original e aceita a versão junto com seu pedido de processamento na outbox do PostgreSQL.

## Test Scenarios

### 1. POST /videos/:code/uploads/:uploadId/complete

**Setup:** Inicializar a aplicação Nest com as migrações aplicadas, guard JWT, pipes e filtros HTTP do backend. Usar Supertest e serviços do Compose de teste. Antes de preparar dados, conferir que `SELECT current_database()` retorna o `TEST_DB_NAME` descartável, com sufixo `_test`, usado em `DB_NAME` e `DB_DATABASE`. Isolar bucket e fila da execução. Preparar fixtures independentes por cenário e limpar apenas recursos de teste. Rodar em série e encerrar aplicação, conexões e clientes no teardown.

#### 1.1. aceitar-uma-vez-sob-concorrencia

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-12T00:32:14Z

**Setup:** Abrir sessão, enviar partes válidas ao MinIO e guardar bytes e ETags. Manter o consumidor pausado. Usar uma barreira de teste durante a montagem para tornar observável o pedido concorrente.

**Steps:**

1. Como dono, enviar dois POSTs à rota `complete` com o mesmo manifesto ordenado `{"parts":[{"number":1,"etag":"…"}]}` preenchido com os ETags reais. Fazer o segundo chegar enquanto o primeiro detém a reserva.
   - expect: O concorrente recebe 409 `UPLOAD_FINALIZING`. Liberada a barreira, o primeiro recebe 202 com código, URL permanente e `state: "processing"`.
2. Repetir após o aceite com o manifesto original e depois com manifesto diferente. Consultar o objeto com HEAD e contar no banco os eventos `video.process.v1` desse vídeo/versão.
   - expect: O replay válido retorna 200 com o mesmo código e estado atual. O divergente retorna 409. Há um original com o tamanho esperado, `original_bytes` correspondente e exatamente uma linha na outbox.

#### 1.2. recusar-manifesto-ou-soma-invalida

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-12T00:32:14Z

**Setup:** Preparar sessões independentes. Usar um manifesto incompleto, um ETag divergente e uma parte final com menos bytes que o declarado. Para exceder o limite real com fixture pequena, usar limite de teste reduzido, declarar esse limite e enviar um byte adicional ao MinIO.

**Steps:**

1. Enviar o POST `complete` em cada sessão, com números ordenados e os ETags efetivos salvo no caso que verifica o ETag inválido.
   - expect: Manifesto incompleto, ETag divergente e soma diferente abaixo do limite recebem 409 `UPLOAD_MISMATCH`. A soma real acima do limite recebe 413 `VIDEO_TOO_LARGE`.
2. Consultar PostgreSQL e MinIO antes de corrigir. Na sessão com ETag inválido, repetir o POST com o manifesto correto.
   - expect: Antes da correção, todas permanecem em `draft`, o multipart continua aberto, não há original montado nem evento. A correção retorna 202 e cria um único evento naquela versão.

#### 1.3. reconciliar-objeto-montado-apos-queda

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-12T00:32:14Z

**Setup:** Executar a API de teste em processo reiniciável e chamar sua porta HTTP com Supertest a partir de outro processo. Preparar um upload válido e uma barreira entre completar no MinIO e confirmar o aceite no PostgreSQL. Manter worker pausado.

**Steps:**

1. Chamar a rota `complete` e, na barreira, interromper o processo da API. Consultar HEAD e PostgreSQL antes de reiniciar.
   - expect: O pedido perde a conexão. O objeto está completo na chave da sessão e com tamanho esperado. O vídeo permanece em `draft` e a contagem de eventos da versão é zero.
2. Reiniciar a API com o mesmo banco e storage. Aguardar a reconciliação com prazo finito, sem repetir a conclusão. Depois repetir o POST original.
   - expect: A reconciliação chega a `processing` com uma única linha na outbox e o mesmo objeto. O replay recebe 200 e a contagem permanece um.

#### 1.4. aceitar-com-redis-indisponivel

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-12T00:32:14Z

**Setup:** Preparar upload válido com a API em execução. Interromper apenas o Redis do projeto Compose descartável antes da conclusão e mantê-lo indisponível durante as leituras do banco. Restaurar ao terminar.

**Steps:**

1. Enviar o POST `complete` como dono e repetir o mesmo pedido depois do primeiro commit.
   - expect: 202 no aceite e 200 no replay. O vídeo está em `processing`. Em uma leitura após cada resposta, a outbox contém o mesmo único pedido da versão, com `sent_at` nulo. O original continua acessível ao serviço no MinIO.

## Cobertura complementar

O teste `src/videos/complete-upload.integration-spec.ts` detalha as verificações de tamanho antes/depois da montagem e a reconciliação da sessão (critérios 1 e 2). A entrega posterior pelo publicador é verificada em `src/videos/outbox-publisher.integration-spec.ts` no SI-03.6. [Plano da Fase 03](../../docs/phases/phase-03-videos/phase-03-videos.md)
