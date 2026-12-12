---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.4
target_file: test/videos-upload-parts.e2e-spec.ts
---

# POST /videos/:code/uploads/:uploadId/parts — Plano de testes

## Application Overview

O cliente recupera do MinIO o inventário da sessão através da API e envia os corpos das partes diretamente às URLs assinadas.

## Test Scenarios

### 1. POST /videos/:code/uploads/:uploadId/parts

**Setup:** Inicializar a aplicação Nest com as migrações aplicadas, guard JWT, pipes e filtros HTTP do backend. Usar Supertest e serviços do Compose de teste. Antes de preparar dados, conferir que `SELECT current_database()` retorna o `TEST_DB_NAME` descartável, com sufixo `_test`, usado em `DB_NAME` e `DB_DATABASE`. Isolar bucket e fila da execução. Preparar fixtures independentes por cenário e limpar apenas recursos de teste. Rodar em série e encerrar aplicação, conexões e clientes no teardown.

#### 1.1. retomar-com-o-inventario-do-minio

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-12T00:32:14Z

**Setup:** Abrir sessão de A para duas partes de tamanho configurado P e uma última de 1024 bytes. Usar `ListParts` com página de uma parte no ambiente de teste, TTL curto das assinaturas e sessão válida por mais tempo.

**Steps:**

1. Pedir à rota `parts` os números `[1,2,3]`. Fazer PUT de 1 e 2 nas URLs do MinIO e guardar os ETags no observador do teste. Interromper o cliente e descartar seu inventário local.
   - expect: 200 com três autorizações no primeiro pedido. O observador do MinIO registra dois PUTs aceitos, com P bytes cada.
2. Após vencer a assinatura de 3, tentar o PUT com a URL antiga. Com a mesma sessão, repetir o POST para `[1,2,3]`.
   - expect: O MinIO recusa a URL vencida. A API retorna 200 com 1 e 2 em `received`, com números, ETags e tamanhos iguais ao `ListParts` real. Só 3 aparece em `pending`, com autorização vigente.
3. Enviar a última parte com o link renovado e consultar novamente a rota.
   - expect: Três partes confirmadas, `pending` vazio e tamanho de 1024 na última. Os registros dos PUTs aceitos desde a retomada contêm só 3. Os ETags de 1 e 2 seguem iguais.

#### 1.2. autorizar-novamente-parte-com-tamanho-incorreto

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-12T00:32:14Z

**Setup:** Abrir sessão para duas partes. No MinIO, usar a assinatura da última parte para enviar um corpo menor que o declarado para ela. Enviar a primeira com o tamanho correto.

**Steps:**

1. Chamar a rota `parts` com `[1,2]`, corrigir somente a segunda pelo PUT assinado e consultar novamente.
   - expect: A primeira consulta autoriza a substituição de 2. A seguinte informa ambas com os tamanhos esperados e nenhum PUT pendente. O ETag de 1 é preservado.

#### 1.3. conferir-dono-validade-e-escopo-da-assinatura

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-12T00:32:14Z

**Setup:** Preparar sessão aberta de A, outra expirada no banco de testes e uma sessão de B. Usar uma chave de objeto de controle no bucket de testes.

**Steps:**

1. Como B, pedir `[1]` para o código/sessão de A. Como A, combinar seu código com a sessão de B e, em outro pedido, consultar sua sessão expirada.
   - expect: Nos dois casos de propriedade a API retorna 404 sem links. Na sessão expirada de A, retorna 410 `UPLOAD_EXPIRED`.
2. Como A, pedir `[1]` na sessão válida. Com a URL assinada para a parte 1, fazer um PUT mudando somente o número para 2 e outro mudando somente a chave de destino.
   - expect: O MinIO recusa ambos. Conferir no storage que nenhuma parte foi registrada nos destinos alterados. O PUT no destino originalmente assinado funciona.

## Cobertura complementar

O teste `src/videos/upload-parts.integration-spec.ts` cobre paginação, inventário e assinatura contra MinIO (critérios 1 e 2). No SI-03.12, repetir a interrupção após cerca de 7 GB com o arquivo de 10 GB e registrar os bytes reenviados. [Plano da Fase 03](../../docs/phases/phase-03-videos/phase-03-videos.md)
