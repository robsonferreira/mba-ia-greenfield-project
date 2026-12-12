---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.11
target_file: test/videos-download-links.e2e-spec.ts
---

# POST /videos/:code/download-links — Plano de testes

## Application Overview

O download autorizado entrega como anexo o original imutável da versão. Uma cópia preparada para assistir tem chave própria e pode ter bytes diferentes.

## Test Scenarios

### 1. POST /videos/:code/download-links

**Setup:** Inicializar a aplicação Nest com as migrações aplicadas, guard JWT, pipes e filtros HTTP do backend. Usar Supertest e serviços do Compose de teste. Antes de preparar dados, conferir que `SELECT current_database()` retorna o `TEST_DB_NAME` descartável, com sufixo `_test`, usado em `DB_NAME` e `DB_DATABASE`. Isolar bucket e fila da execução. Preparar fixtures independentes por cenário e limpar apenas recursos de teste. Rodar em série e encerrar aplicação, conexões e clientes no teardown.

#### 1.1. baixar-o-original-nos-dois-modos-de-reproducao

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-12T00:32:14Z

**Setup:** Preparar dois vídeos prontos de A a partir de MP4s pequenos. Guardar os bytes, comprimento e SHA-256 do arquivo de entrada de cada um antes de subir as fixtures. No primeiro, usar o original para assistir. No segundo, gravar também a cópia preparada e confirmar que seu hash difere do original.

**Steps:**

1. Como A, fazer POST sem corpo à rota `download-links` de cada vídeo e GET na URL devolvida pelo MinIO.
   - expect: Cada POST retorna 200 com `url` e `expiresAt` futuro. Cada GET retorna 200 com `Content-Disposition: attachment` e nome de arquivo seguro.
2. Contar os bytes e calcular o SHA-256 ao ler os dois downloads. Como as fixtures são pequenas, comparar também o corpo completo com os bytes de entrada correspondentes.
   - expect: Em ambos os casos, tamanho, hash e conteúdo coincidem com o original enviado. No segundo caso o hash baixado difere do hash da cópia usada para assistir.

#### 1.2. renovar-para-o-mesmo-original

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-12T00:32:14Z

**Setup:** Preparar vídeo pronto que usa cópia para assistir, JWT válido de A, URL de download com TTL curto e hash do arquivo de entrada.

**Steps:**

1. Como A, pedir o link, deixar a autorização vencer e tentar um novo GET no MinIO.
   - expect: O POST retorna 200. O GET iniciado depois do vencimento é recusado.
2. Repetir o POST com o mesmo código e baixar pela URL renovada.
   - expect: 200 com autorização vigente. O GET retorna um anexo com o mesmo comprimento e SHA-256 do original.

#### 1.3. negar-acesso-ao-original-de-outro-canal

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-12T00:32:14Z

**Setup:** Preparar B e um vídeo pronto de A. Guardar o endereço do objeto sem assinatura para verificar a política do bucket.

**Steps:**

1. B pede download pelo código de A. A emite um link e o deixa vencer. B tenta a renovação chamando a mesma rota com seu próprio JWT.
   - expect: Os dois pedidos de B retornam 404 `VIDEO_NOT_FOUND` sem URL. A emissão por A retorna 200.
2. Pedir GET diretamente à chave do original sem assinatura nem credenciais de serviço.
   - expect: O MinIO recusa a leitura e nenhum byte do original é entregue.

## Cobertura complementar

O teste `src/videos/original-download.integration-spec.ts` cobre a seleção do objeto e a leitura incremental com MinIO real (critério 1). O SI-03.12 repete a comparação de tamanho e SHA-256 no fluxo completo e registra a recusa de emissão e renovação para a segunda conta. [Plano da Fase 03](../../docs/phases/phase-03-videos/phase-03-videos.md)
