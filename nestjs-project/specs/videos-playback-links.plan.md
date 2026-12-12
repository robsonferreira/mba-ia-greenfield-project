---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.10
target_file: test/videos-playback-links.e2e-spec.ts
---

# POST /videos/:code/playback-links — Plano de testes

## Application Overview

O dono recebe um link de curta duração para o objeto escolhido na conclusão do processamento. O cenário 1.1 mede a entrega por HTTP Range diretamente no MinIO.

## Test Scenarios

### 1. POST /videos/:code/playback-links

**Setup:** Inicializar a aplicação Nest com as migrações aplicadas, guard JWT, pipes e filtros HTTP do backend. Usar Supertest e serviços do Compose de teste. Antes de preparar dados, conferir que `SELECT current_database()` retorna o `TEST_DB_NAME` descartável, com sufixo `_test`, usado em `DB_NAME` e `DB_DATABASE`. Isolar bucket e fila da execução. Preparar fixtures independentes por cenário e limpar apenas recursos de teste. Rodar em série e encerrar aplicação, conexões e clientes no teardown.

#### 1.1. ler-faixas-inicial-e-intermediaria

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-12T00:32:14Z

**Setup:** Preparar dois vídeos prontos de A, um que usa o original e outro que usa cópia MP4 de bytes distintos. Para cada objeto de reprodução, guardar a fixture de referência com N bytes, N maior que 8192.

**Steps:**

1. Como A, enviar POST sem corpo para `playback-links` de cada vídeo. Com a URL devolvida, fazer GET direto ao MinIO com `Range: bytes=0-1023`.
   - expect: A API retorna 200 com `url` e `expiresAt` futuro. O MinIO responde 206, `video/mp4`, `Content-Range: bytes 0-1023/N` e os primeiros 1024 bytes da fixture escolhida para assistir.
2. Para M igual à metade inteira de N, pedir na mesma URL `bytes=M-(M+1023)`, substituindo pelos offsets numéricos.
   - expect: 206 com os extremos pedidos e N no `Content-Range`. O corpo tem 1024 bytes iguais à faixa intermediária de `playback_key`. A exibição do quadro correspondente é verificada no navegador conforme a cobertura complementar abaixo.

#### 1.2. renovar-e-continuar-da-faixa-guardada

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-12T00:32:14Z

**Setup:** Preparar vídeo pronto, JWT de A válido por todo o cenário e TTL curto para a URL. Guardar um offset intermediário e os bytes esperados a partir dele.

**Steps:**

1. Como A, obter o link pela rota. Depois de `expiresAt`, abrir nova requisição GET Range para a faixa guardada usando a URL vencida.
   - expect: O MinIO recusa a nova leitura e não entrega a faixa.
2. Repetir o POST no mesmo código como A e usar a nova autorização para a mesma faixa.
   - expect: 200 com validade futura. O GET responde 206 e entrega os bytes no offset guardado, mantendo o código e o estado `ready`.

#### 1.3. recusar-emissao-e-renovacao-por-outra-conta

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-12T00:32:14Z

**Setup:** Preparar vídeo pronto de A. B conhece o código e possui JWT da própria conta.

**Steps:**

1. Como B, pedir um link com POST. Como A, obter um link e deixar vencer. B repete o POST nesse mesmo endereço permanente.
   - expect: Os dois pedidos de B recebem 404 `VIDEO_NOT_FOUND` e nenhum link. O pedido intermediário de A recebe 200.

#### 1.4. distinguir-processamento-de-limitacao-do-cliente

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-12T00:32:14Z

**Setup:** Preparar um vídeo de A em `processing` e outro `ready` com MP4 aceito. Para o último, representar um cliente que reconhece localmente sua falta de suporte a H.264 e escolhe o download.

**Steps:**

1. Como A, pedir um playback para cada código.
   - expect: Para `processing`, a API responde 409 `VIDEO_NOT_READY` sem URL. Para `ready`, responde 200 com link.
2. No cliente sem suporte, desistir da reprodução. Consultar novamente `GET /videos/{code}` do vídeo pronto.
   - expect: 200, `state: "ready"` e caminho da API para download. A escolha local do cliente preserva o estado confirmado. A integridade dos bytes baixados é exercitada no SI-03.11.

## Cobertura complementar

A parte visual do critério 1 e a retomada da posição temporal do critério 2 são verificadas em `src/videos/progressive-playback.integration-spec.ts` (SI-03.10), com navegador H.264, tráfego limitado e quadro exibido perto da posição do salto. No SI-03.12, ação 4 e critério 3, registrar em `progress.md` objeto, posição, instante do primeiro quadro exibido e bytes recebidos até esse instante, menores que o tamanho total. Repetir com original progressivo após falha da cópia e com cópia preparada. Se a cópia for indispensável, verificar `processing` durante as tentativas e o desfecho definido pelo worker. Esse ensaio inclui o upload de 10 GB interrompido após cerca de 7 GB. [Plano da Fase 03](../../docs/phases/phase-03-videos/phase-03-videos.md)
