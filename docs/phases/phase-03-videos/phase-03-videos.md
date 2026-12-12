---
kind: phase
name: phase-03-videos
affected_subprojects: [nestjs-project]
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/library-refs.md: "2026-12-11T21:14:35.126668277-03:00"
  docs/project-plan.md: "2026-12-09T10:23:09.227951714-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-11T21:14:35.125077623-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-09T10:23:09.226291770-03:00"
  docs/phases/phase-01-configuracao-base/context.md: "2026-12-09T10:23:09.227303607-03:00"
  docs/phases/phase-02-auth-frontend/context.md: "2026-12-09T10:23:09.227336785-03:00"
  docs/phases/phase-02-auth/context.md: "2026-12-09T10:23:09.227531561-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-09T10:23:09.175524356-03:00"
  nestjs-project/CLAUDE.md: "2026-12-09T15:07:01.665521761-03:00"
  desafio.md: "2026-12-09T14:29:12.322113274-03:00"
  docs/phases/phase-03-videos/context.md: "2026-12-11T21:15:11.373631300-03:00"
  docs/phases/phase-03-videos/validation.md: "2026-12-11T21:16:55.488866543-03:00"
---

# Fase 03 — Upload e Processamento de Vídeos

## Objective

Permitir ao dono de um canal enviar até 10 GB diretamente ao MinIO, retomar um envio interrompido e, depois do processamento em segundo plano, assistir por trechos ou baixar o original pelo endereço permanente do vídeo. A interface do player e a publicação ficam para as fases seguintes. [Contexto](context.md) · [Validação](validation.md) · [Decisões TD-01 a TD-09](../../decisions/technical-decisions-phase-03-videos.md) · [Referências das bibliotecas](library-refs.md)

## Step Implementations

### SI-03.1 — Preparar os serviços e confirmar as dependências

**Description:** Subir a infraestrutura local e comprovar que a API e o processo do worker conseguem usar os serviços escolhidos.

**Technical actions:**

1. Em `nestjs-project/compose.yaml`, manter `nestjs-api`, `db` e `mailpit`. Acrescentar `minio`, `redis` com volume e persistência AOF, e `video-worker` com bootstrap Nest independente da API, ffprobe, FFmpeg e volume temporário. Configurar inicialização idempotente do bucket privado, readiness e reconexão dos clientes.
2. Fixar a imagem pronta do MinIO em `ghcr.io/intikhab49/minio-from-source@sha256:1025a6dd8452e6fe8d3fdf16dbce7c18f8417acd22e5abd7376d8322aee5edab`. Usar os nomes dos serviços nas conexões internas. Configurar separadamente o endpoint assinado alcançável pelo navegador, preservando host e porta da assinatura. Configurar CORS para PUT e GET/Range e expor ETag e Content-Range.
3. Consultar Context7 para o adaptador `@nestjs/bullmq@11.0.5`, `bullmq@5.81.6`, `@aws-sdk/client-s3@3.1187.0` e `@aws-sdk/s3-request-presigner@3.1187.0`. As três últimas versões são candidatas. Conferir revisão exata, peers, engines e exports contra NestJS 11.1.16, Node 25.6.0 e TypeScript 5.9.3. Se o Context7 devolver outra revisão, registrar a lacuna e confrontar tag/manifesto do pacote instalado. Registrar versões, instalação reproduzível e lockfile após testes. [Referências](library-refs.md)
4. Usar configuração por domínio com `registerAs` e Joi. Separar banco, bucket/prefixo e fila de testes dos recursos de desenvolvimento. Exercitar um job de teste e um multipart com PUT assinado, listagem, conclusão, GET por faixa e escrita/leitura de imagem no MinIO. Completar a compatibilidade comportamental nos SIs 4–8 e 10–12. TD-03, TD-05 e TD-09.

**Tests:**

| Artifact | Layer | Test file |
|---|---|---|
| Configuração, clientes e bootstrap | Unitário de compilação e validação | `src/videos/video-infra.spec.ts` |
| MinIO e BullMQ | Integração real em namespace de teste | `src/videos/video-infra.integration-spec.ts` |

**Dependencies:** Nenhuma. Começar por este SI.

**Acceptance criteria:**

1. `docker compose up -d` e `docker compose ps` em `nestjs-project/` mostram os seis serviços previstos em execução. O PostgreSQL aceita conexões, o Redis responde, o bucket recusa GET anônimo e o worker informa as versões dos dois binários.
2. O adaptador entrega um job ao consumidor real. Um cliente externo ao Compose usa a URL assinada sem reescrever o host. Os pacotes e as revisões efetivamente exercitados ficam identificados no progresso.

---

### SI-03.2 — Criar o módulo de vídeos e a migration

**Description:** Persistir a relação de cada vídeo com seu canal e a informação necessária para retomar o upload e o processamento.

**Technical actions:**

1. Registrar `VideosModule` em `AppModule`, reutilizar o módulo de canais e o guard JWT. No worker, importar somente os providers de processamento e persistência necessários.
2. Criar entidades, índices, FKs e migration conforme Data Model. Usar repositórios e o manager da transação para as operações atômicas. Manter o código público separado do ID do vídeo. TD-02, TD-05, TD-06 e TD-07.
3. No banco descartável com dados de controle das fases anteriores, testar subida, reversão da nova migration e nova subida, sem tocar o histórico de desenvolvimento.

**Tests:**

| Artifact | Layer | Test file |
|---|---|---|
| VideosModule | Unitário de compilação | `src/videos/videos.module.spec.ts` |
| Schema e migrations | Integração PostgreSQL | `src/database/migrations.integration-spec.ts` e `src/videos/video-persistence.integration-spec.ts` |

**Dependencies:** SI-03.1.

**Acceptance criteria:**

1. Um canal pode ter dois vídeos com o mesmo título. O banco rejeita canal inexistente, repetição do código entre canais e segundo evento do mesmo tipo para a mesma versão.
2. Após reverter e reaplicar, a estrutura nova e seus índices são recriados e o canal e o usuário de controle continuam presentes.

---

### SI-03.3 — Criar o rascunho e reservar o endereço permanente

**Route:** POST /videos
**Test Specs:** see `nestjs-project/specs/videos-create.plan.md`

**Description:** Criar uma sessão identificável antes de permitir transferência de bytes.

**Technical actions:**

1. Implementar o DTO e o caso de uso de início do contrato `POST /videos`. Reservar vídeo, canal, chave do pedido e sessão juntos. Usar gerador aleatório substituível nos testes e tratar a violação da restrição específica de código.
2. Iniciar multipart em chave exclusiva somente após o commit do rascunho. Persistir o ID devolvido sob exclusão por sessão. Em falha, continuar pela mesma sessão. Recolher multiparts de inicializações interrompidas que ficaram sem associação. TD-01 e TD-07.

**Tests:**

| Artifact | Layer | Test file |
|---|---|---|
| Reserva e colisão | Integração com transações concorrentes no PostgreSQL | `src/videos/start-upload.integration-spec.ts` |

**Dependencies:** SI-03.2.

**Acceptance criteria:**

1. O dono recebe 201 e um código estável. Antes do primeiro PUT, o banco já contém o rascunho em seu canal. Um replay retorna o mesmo rascunho. Um pedido acima do limite recebe 413.
2. Com duas requisições simultâneas de canais distintos e o mesmo primeiro código forçado, ambas concluem. O PostgreSQL conserva dois rascunhos e dois códigos distintos.
3. Sem JWT a API devolve 401. Um erro de inicialização no storage pode ser retomado com a chave original.

---

### SI-03.4 — Autorizar partes e retomar o envio

**Route:** POST /videos/:code/uploads/:uploadId/parts
**Test Specs:** see `nestjs-project/specs/videos-upload-parts.plan.md`

**Description:** Devolver o inventário real e as autorizações do próximo lote sem transportar mídia na API.

**Technical actions:**

1. Implementar a consulta de sessão do dono, paginação de `ListParts` e assinatura de `UploadPart` para o número e multipart corretos. Tratar a última parte e a expiração conforme API Contracts. TD-01 e TD-09.
2. Em Docker, interromper após partes confirmadas, descartar o estado local do cliente e retomar do inventário. Forçar paginação com página pequena. Verificar por logs/contadores que os corpos de mídia trafegam entre cliente e MinIO.

**Tests:**

| Artifact | Layer | Test file |
|---|---|---|
| Assinatura e inventário | Integração com MinIO | `src/videos/upload-parts.integration-spec.ts` |

**Dependencies:** SI-03.3.

**Acceptance criteria:**

1. Uma interrupção mantém os ETags e tamanhos das partes válidas. Retomar a mesma sessão renova autorizações e reenvia apenas partes ausentes ou inválidas.
2. Uma sessão alheia retorna 404. Uma sessão vencida retorna 410. Um link de parte não concede acesso a outra parte ou chave.

---

### SI-03.5 — Concluir o multipart e aceitar o upload

**Route:** POST /videos/:code/uploads/:uploadId/complete
**Test Specs:** see `nestjs-project/specs/videos-upload-complete.plan.md`

**Description:** Transformar um objeto verificado em um único pedido de processamento durável.

**Technical actions:**

1. Reservar no PostgreSQL o manifesto imutável sob exclusão por sessão. Validar todas as páginas das partes e ETags do manifesto antes de `CompleteMultipartUpload`. Após a montagem, conferir `HeadObject` na chave exclusiva e no tamanho esperado. Se uma parte for sobrescrita ou a validação falhar antes da montagem, conferir que o multipart permanece aberto, desfazer a reserva do manifesto sob a mesma posse e permitir a correção. Se o resultado da montagem for incerto, manter a reserva até reconciliar.
2. Em uma transação condicional, aceitar a versão, salvar original e tamanho, gravar `processing` e inserir a outbox. Sem chamadas a Redis nesse caminho. TD-01, TD-02, TD-06 e TD-09.
3. Criar reconciliação de sessões em conclusão interrompida, inclusive sem novo pedido do cliente. Se a chave exclusiva já estiver completa e corresponder ao manifesto reservado e tamanho, retomar o commit. Se ainda houver multipart, retomar a conclusão protegida. Não descartar sessão em reconciliação por simples vencimento do prazo de upload.

**Tests:**

| Artifact | Layer | Test file |
|---|---|---|
| Aceite e reconciliação | Integração com PostgreSQL e MinIO | `src/videos/complete-upload.integration-spec.ts` |

**Dependencies:** SI-03.4.

**Acceptance criteria:**

1. O manifesto válido retorna 202. Duas conclusões equivalentes concorrentes resultam em um objeto aceito e uma linha na outbox. Soma excessiva ou divergente não inicia processamento.
2. Matar a API entre a conclusão no MinIO e o commit SQL mantém o rascunho. Reiniciar a API reconcilia o original existente e o vídeo chega a `processing` uma única vez.
3. Com Redis parado, o aceite retorna sucesso e a outbox persiste com `sent_at` vazio.

---

### SI-03.6 — Publicar a outbox no BullMQ

**Description:** Entregar ao Redis o pedido que já estava salvo quando o upload foi aceito.

**Technical actions:**

1. Executar o publicador como tarefa do backend, com reserva por prazo e espera entre tentativas. Usar o adaptador `@nestjs/bullmq` e `bullmq`, registrar a fila e publicar `video.process.v1` com identidade estável. Confirmar `sent_at` conforme Events/Messages. TD-02 e TD-03.
2. Exercitar publicadores concorrentes, reinício do Redis com o volume preservado e queda do publicador imediatamente após o aceite da fila. Registrar eventos por IDs, versão e tentativa, sem registrar URLs assinadas.

**Tests:**

| Artifact | Layer | Test file |
|---|---|---|
| Publicador | Unitário de erros e novas tentativas | `src/videos/outbox-publisher.spec.ts` |
| Publicação e confirmação | Integração PostgreSQL/BullMQ/Redis | `src/videos/outbox-publisher.integration-spec.ts` |

**Dependencies:** SI-03.5.

**Acceptance criteria:**

1. Ao restaurar o Redis com o consumidor pausado, o BullMQ recebe o pedido e a outbox passa a registrar o envio. Ao iniciar o consumidor, ele encontra o trabalho pendente.
2. Se o publicador cair entre publicar e marcar como enviado, outra execução conclui a entrega. A mesma identidade acompanha a repetição e nenhum pedido aceito se perde.

---

### SI-03.7 — Extrair os metadados e preparar os arquivos de cada tentativa

**Description:** Produzir capa e material de reprodução a partir de uma cópia local do original.

**Technical actions:**

1. Ler `GetObject` em blocos e gravar em diretório exclusivo da tentativa. Limitar concorrência conforme reserva de disco e aplicar limites de tempo aos subprocessos. Executar ffprobe para obter duração, dimensões, contêiner e codecs. Aceitar MP4/H.264 sem áudio ou com áudio AAC. Verificar o conteúdo independentemente do nome.
2. Extrair com FFmpeg um quadro decodificável e gravar a capa em chave exclusiva. Proposta de quadro: meio da duração, com primeiro quadro decodificável como alternativa para vídeos muito curtos. Preservar o original. Se necessário, remultiplexar em MP4 com índice no início, sob outra chave exclusiva. TD-04, TD-05 e TD-08.
3. Definir a prova que autoriza o uso do original após falha da cópia: abrir um fluxo limitado aos bytes iniciais, suspender o restante e exigir a decodificação efetiva de um quadro antes de alcançar o fim do objeto. Guardar com a tentativa o objeto testado, o total de bytes, o intervalo necessário e o resultado. Se inconclusivo, tratar a cópia como indispensável. Calibrar o orçamento de leitura com amostras pequenas e de 10 GB.
4. Fechar streams, arquivos e subprocessos e limpar o diretório em sucesso ou erro. Registrar disco insuficiente e I/O interrompido como recuperáveis. Identificar arquivo inválido por erro de análise do conteúdo. Reservar a limpeza pós-queda ao SI-03.8.

**Tests:**

| Artifact | Layer | Test file |
|---|---|---|
| Política de mídia e de recuperação | Unitário por ramo | `src/videos/media-policy.spec.ts` |
| Pipeline de mídia | Integração MinIO, ffprobe e FFmpeg reais | `src/videos/media-processing.integration-spec.ts` |

**Dependencies:** SI-03.2 (modelo e infraestrutura do worker).

**Acceptance criteria:**

1. Um MP4 de duração conhecida produz duração dentro da tolerância da amostra, codecs esperados e imagem decodificável. Arquivo corrompido ou com codec recusado produz motivo específico.
2. Com falha de remultiplexação, somente o original com quadro efetivamente decodificado por leitura parcial recebe resultado reproduzível. O original conserva o mesmo hash.
3. A interrupção da leitura ou a falta de espaço gera resultado recuperável e libera os recursos da tentativa. O consumo de memória observado no limite não cresce com o tamanho inteiro do arquivo.

---

### SI-03.8 — Consumir trabalhos e confirmar o resultado da versão

**Description:** Permitir novas tentativas mantendo uma única capa e um único resultado válidos por versão.

**Technical actions:**

1. No processo `video-worker`, implementar o consumidor `WorkerHost`, reservar a tentativa no PostgreSQL, renovar sua posse e usar o pipeline do SI-03.7. Tratar versão antiga, entrega concorrente e expiração da posse conforme Events/Messages. TD-02, TD-03 e TD-06.
2. Conferir disponibilidade de capa e arquivo escolhido. Em uma transação condicional por vídeo, versão, tentativa e posse vigente, salvar capa, playback, metadados, duração e `ready`. Se a cópia indispensável falhou, manter `processing` durante tentativas limitadas, com espera. Registrar `error` com motivo na falha definitiva ou esgotamento.
3. Reconciliar trabalhos interrompidos/terminais e recuperar posse vencida. Ao recolher temporários e objetos órfãos, invalidar primeiro a possibilidade de commit pela tentativa e consultar as referências válidas. Remover só suas chaves ou diretórios identificados. Não remover originais. TD-04, TD-05 e TD-08.

**Tests:**

| Artifact | Layer | Test file |
|---|---|---|
| Posse, estados e limpeza | Unitário de transições | `src/videos/processing-state.spec.ts` |
| Consumidor e falhas | Integração PostgreSQL, Redis, worker e MinIO | `src/videos/video-worker.integration-spec.ts` |

**Dependencies:** SI-03.6 e SI-03.7.

**Acceptance criteria:**

1. Matar o worker depois do PUT da capa e antes do commit deixa o vídeo em `processing`. Um substituto conclui e a entrega duplicada ou atrasada preserva chave, hash da capa, duração e metadados válidos.
2. A limpeza pós-queda recolhe os derivados abandonados e preserva arquivos em uso. Matar o worker depois do commit e antes da confirmação da fila mantém `ready` após a reentrega.
3. Com cópia indispensável, falha transitória mantém `processing`, sucesso posterior habilita `ready` e falha definitiva ou limite atingido produz `error`. Um trabalho interrompido no último retry também sai de `processing` com desfecho registrado.

---

### SI-03.9 — Consultar o vídeo pelo endereço permanente

**Route:** GET /videos/:code
**Test Specs:** see `nestjs-project/specs/videos-status.plan.md`

**Description:** Expor ao dono o estado e o resultado persistidos para cada etapa do ciclo.

**Technical actions:**

1. Resolver o código no escopo do dono do canal e projetar o DTO público conforme API Contracts. Garantir a ausência de chaves privadas e URLs temporárias no DTO. TD-05, TD-06 e TD-07.
2. Documentar em OpenAPI uma resposta por estado, inclusive a mensagem que explica o formato ou a falha final.

**Tests:**

Os cenários HTTP serão especificados no arquivo e2e desta rota. As linhas numeradas abaixo identificam os critérios cobertos.

**Dependencies:** SI-03.2 e SI-03.3.

**Acceptance criteria:**

1. O endereço do rascunho responde 200 para o dono e 404 para outro usuário. Consultas repetidas conservam o estado e a quantidade de jobs.
2. A mesma rota mostra os quatro estados persistidos, com motivo legível em `error`. Alterar o título em uma fixture preserva o código e a URL.

---

### SI-03.10 — Emitir e renovar o acesso para reprodução

**Route:** POST /videos/:code/playback-links
**Test Specs:** see `nestjs-project/specs/videos-playback-links.plan.md`

**Description:** Entregar ao dono acesso temporário ao objeto reproduzível de um vídeo pronto.

**Technical actions:**

1. Implementar o contrato de playback sobre o guard e a consulta de propriedade, condicionando a assinatura a `ready`. Assinar `playback_key` no endpoint alcançável pelo navegador. Permitir Range inicial e após salto. TD-05, TD-07, TD-08 e TD-09.
2. Usar um navegador de teste em Docker com H.264 habilitado, uma página mínima de teste e o arquivo servido pelo MinIO. Limitar a transferência e observar o quadro exibido e os bytes recebidos por objeto. Para o salto, conferir nova faixa e imagem exibida próxima à posição pedida. Executar com original progressivo e com a cópia preparada.

**Tests:**

| Artifact | Layer | Test file |
|---|---|---|
| Reprodução e busca | Integração com navegador de teste e MinIO | `src/videos/progressive-playback.integration-spec.ts` |

**Dependencies:** SI-03.8 e SI-03.9.

**Acceptance criteria:**

1. O dono obtém link para `playback_key`. A leitura inicial e o salto entregam 206 com `Content-Range` adequado e um quadro é exibido enquanto parte do vídeo ainda está por transferir.
2. O próximo GET com link vencido falha. O dono renova pelo endereço permanente e continua da posição guardada. Outro usuário recebe 404 tanto na primeira emissão quanto na renovação.
3. Vídeo ainda em processamento retorna 409. Uma limitação de um navegador específico preserva o estado pronto do arquivo aceito.

---

### SI-03.11 — Emitir e renovar o acesso para download

**Route:** POST /videos/:code/download-links
**Test Specs:** see `nestjs-project/specs/videos-download-links.plan.md`

**Description:** Disponibilizar para download exatamente o arquivo que o dono enviou.

**Technical actions:**

1. Implementar o contrato de download usando a consulta de propriedade e `original_key`. Assinar GET com disposição de anexo e nome seguro, inclusive quando `playback_key` aponta para outro objeto. TD-05, TD-08 e TD-09.
2. Comparar tamanho e SHA-256 do upload e do download por leitura incremental. Rodar com original usado para assistir e com versão remultiplexada de hash distinto.

**Tests:**

| Artifact | Layer | Test file |
|---|---|---|
| Seleção e integridade do arquivo | Integração real com MinIO | `src/videos/original-download.integration-spec.ts` |

**Dependencies:** SI-03.8 e SI-03.9.

**Acceptance criteria:**

1. Nos dois casos o dono baixa um anexo com o mesmo tamanho e hash do original. Após vencer o link, o dono consegue emitir outro para o mesmo arquivo.
2. Outro usuário não consegue emitir nem renovar o link mesmo conhecendo o código. O acesso direto à chave sem assinatura também falha.

---

### SI-03.12 — Demonstrar o ciclo completo no Docker

**Description:** Reunir evidências reproduzíveis das nove decisões em um ambiente isolado com os serviços reais.

**Technical actions:**

1. Preparar projeto Compose de teste separado, volumes descartáveis, portas livres, fila/bucket de teste e PostgreSQL apontado ao mesmo `TEST_DB_NAME` na API, no worker e nas suítes. Instrumentar pontos controlados de interrupção. Parar serviços somente nesse ambiente. Conservar logs e consultas com IDs correlacionáveis e sem credenciais.
2. Executar um upload no limite inclusivo com mídia MP4 válida e tamanho conhecido, gerada ou fornecida por fixture reproduzível. Simular queda após cerca de 7 GB. Registrar partes, ETags e bytes reenviados, medir memória e consultar o estado da API durante a transferência. Verificar limite + 1 na declaração e soma excessiva das partes reais antes da montagem.
3. Executar com Redis parado após o aceite, matar e reiniciar worker após a capa, repetir a entrega e causar colisão simultânea de códigos. Consultar estados no PostgreSQL e comparar objetos do MinIO. Registrar também o caso de mídia incompatível.
4. Injetar falha da cópia com original progressivo e com original que requer preparação. Repetir a prova de quadro exibido e salto do SI-03.10 com tráfego limitado, registrar o objeto e os bytes efetivamente recebidos antes do primeiro quadro. Usar também uma cópia preparada com sucesso para distinguir os objetos. Comparar hashes de download e repetir a emissão/renovação com uma segunda conta.

**Tests:**

| Artifact | Layer | Test file |
|---|---|---|
| Fluxo de sistema e limite real | Ensaio Docker reproduzível, com comandos e evidências por execução | `docs/phases/phase-03-videos/progress.md` |
| Rotas e efeitos externos | E2E Supertest, cenários das seis rotas marcadas no plano | `nestjs-project/test/*.e2e-spec.ts` |

**Dependencies:** SI-03.4 a SI-03.11.

**Acceptance criteria:**

1. Existe um roteiro repetível com comandos, amostras, tamanho, hashes, estados e resultados dos cenários de limite, retomada, colisão e recuperação. Outra requisição à API termina enquanto o arquivo grande está em trânsito.
2. Com queda após 7 GB, o MinIO conserva as partes confirmadas e o cliente transfere apenas o restante. O PostgreSQL liga o original aceito ao rascunho e registra um evento da versão.
3. O relatório identifica em qual instante o primeiro quadro foi exibido, a faixa do salto, o resultado dos retries quando a cópia era indispensável e a igualdade dos bytes do original baixado. As verificações incluem acessos negados ao segundo usuário.

---

### SI-03.13 — Fechar a fase e atualizar as instruções do projeto

**Description:** Conferir o backend implementado, registrar as evidências e verificar a qualidade de toda a entrega.

**Technical actions:**

1. Comparar rotas/DTOs com OpenAPI exportado por `npm run openapi:export`, migration aplicada, serviços e conexões reais. Atualizar a descrição técnica canônica em `nestjs-project/CLAUDE.md` com módulo, endpoints, fila, worker, storage, setup e testes. Referenciá-la no `CLAUDE.md` da raiz e conferir os encaminhamentos de ambos os `AGENTS.md`.
2. Executar no diretório `nestjs-project/` os comandos da seção Deliverables, um por vez. Verificar isolamento dos dados, saídas e códigos de retorno. Documentar falhas e sua origem, inclusive dívida prévia de lint, sem marcar a fase concluída enquanto houver falha.
3. Consolidar em `progress.md` cada SI, critérios comprovados, versões exercitadas, parâmetros efetivos, comandos e resultados. Conferir cobertura de TD-01 a TD-09 e os apontamentos para reproduzir os ensaios do SI-03.12.

**Tests:**

| Artifact | Layer | Test file |
|---|---|---|
| Backend completo | Suítes sequenciais, TypeScript e lint | Comandos em Deliverables |
| Instruções e progresso | Conferência contra o backend em execução | `CLAUDE.md`, `nestjs-project/CLAUDE.md` e `progress.md` |

**Dependencies:** SI-03.12.

**Acceptance criteria:**

1. Os endpoints e os procedimentos documentados correspondem ao OpenAPI e a uma subida real do Compose. A seção técnica de vídeos é encontrada a partir de qualquer uma das duas instruções do Codex.
2. Unitários e integração, depois e2e, TypeScript e lint terminam com código 0. O progresso registra resultados de todos os SIs e a conferência final.

---

## Technical Specifications

### Data Model

**Migration TypeORM do módulo de vídeos (SI-03.2).** Manter `synchronize: false`. Criar as relações abaixo em ordem de dependência. No banco descartável, aplicar sobre as migrations das Fases 01 e 02, reverter somente a nova migration e aplicá-la de novo. Conferir que o usuário e o canal de controle sobrevivem às três operações.

| Relação | Campos e restrições | Uso |
|---|---|---|
| `videos` | `id uuid PK`, `channel_id uuid FK → channels.id` com índice, `code varchar UNIQUE NOT NULL`, `title`, `version int`, `state`, datas de criação/atualização | Um canal tem vários vídeos. Títulos podem coincidir. Código público e ID interno têm funções distintas. Começa em `draft`. |
| Objetos e resultado em `videos` | `original_key` exclusiva e imutável por versão, `original_bytes bigint`, `cover_key`, `playback_key`, `duration_ms bigint`, `metadata jsonb`, `error_code`, `error_message` | O bucket é privado. A chave de reprodução aponta para o original ou para uma cópia disponível. A de download é sempre `original_key`. Metadados incluem contêiner, codecs e dimensões. |
| `video_uploads` | `id uuid PK`, FK vídeo, versão, canal, chave de idempotência do início e assinatura dos parâmetros, chave do original, `expected_bytes bigint`, ID multipart, fase interna, manifesto de conclusão, validade e datas | Unicidade por vídeo/versão e por canal/chave de idempotência. A sessão guarda os dados para reconciliar o objeto. O inventário de partes e seus tamanhos vem do MinIO. |
| `video_outbox` | `id uuid PK`, vídeo/versão, tipo, criação, próxima entrega, titular e prazo da reserva, `sent_at` opcional. Restrição única (vídeo, versão, tipo) e índice dos pendentes | Um pedido durável por versão aceita. A reserva permite concorrência entre publicadores e expira se um deles cair. |
| `video_processing_attempts` | ID da tentativa, vídeo/versão, número da tentativa, prazo de posse, situação, diretório e chaves dos derivados, datas | Cada aquisição recebe um identificador novo. O vídeo guarda a tentativa atual. Renovar, substituir ou concluir exige conferir a posse no PostgreSQL. Conservar o histórico necessário à limpeza. |

`draft → processing` exige confirmar a montagem e gravar a outbox na mesma transação do aceite. `processing` inclui espera e retries. `processing → ready` exige referência ao objeto reproduzível disponível, capa existente, duração e metadados, gravados juntos pela tentativa vigente. `processing → error` exige falha definitiva ou esgotamento da recuperação da versão. Nenhuma transição de uma entrega antiga pode modificar um resultado pronto. Manter estas invariantes em atualizações condicionais e restrições do banco para os campos obrigatórios por estado. [TD-01, TD-02, TD-05, TD-06 e TD-07](../../decisions/technical-decisions-phase-03-videos.md)

**Parâmetros propostos para revisão.** Para tornar os limites verificáveis, adotar inicialmente 10.000.000.000 bytes inclusivos, partes de 16 MiB (a última pode ser menor), sessão de 24 h, assinaturas de 15 min, código de 12 caracteres alfanuméricos aleatórios e cinco tentativas de reserva do código. Os nomes dos campos e os caminhos das rotas abaixo também são propostas deste plano. Confirmar no SI-03.1 os prazos, o tamanho das partes e os valores do código. Iniciar com um trabalho simultâneo por worker. Dimensionar no SI-03.7 o espaço para original, eventual segunda cópia, capa e margem de trabalho com um arquivo limite. Ajustar no SI-03.8 os prazos de posse e renovação, intervalos de limpeza, número e espera entre retries com base nas interrupções medidas. Proposta para esta fase: após erro definitivo, um novo upload cria outro rascunho.

### API Contracts

Rotas propostas para o backend. Todas as operações da API recebem `Authorization: Bearer <access-token>`. Usar DTOs validados, o filtro de erros existente e o OpenAPI do Nest para documentar entradas, respostas por status e exemplos. O cliente nunca escolhe o canal, o bucket ou a chave do objeto.

#### POST /videos (SI-03.3)

**Request headers:** além do JWT, `Idempotency-Key` gerada pelo cliente para este envio.  
**Request body:** `{title, sizeBytes}`, com título preenchido e quantidade inteira positiva dentro do limite.  
**Response 201:** `{code, videoUrl, state, uploadId, partSizeBytes, sessionExpiresAt}`. A URL permanente proposta é `/videos/{code}`. Antes de qualquer assinatura, confirmar rascunho, sessão e código no banco.  
**Repetição:** mesma chave e conteúdo retornam 200 com o mesmo vídeo e sessão. Chave com dados diferentes retorna 409. Pedidos distintos com colisão no código repetem só a reserva do código em nova transação ou savepoint.  
**Error responses:** 400, 401, 409, 413, 503.

#### POST /videos/:code/uploads/:uploadId/parts (SI-03.4)

**Request body:** `{partNumbers: [1, 2, …]}`, lote limitado de números válidos para o tamanho declarado. A operação serve ao primeiro lote e à retomada.  
**Response 200:** `{received: [{number, sizeBytes, etag}], pending: [{number, putUrl, expiresAt}], sessionExpiresAt}`. Consultar todas as páginas de partes no MinIO. Emitir URLs para as solicitadas ainda ausentes ou que precisem de substituição por tamanho incorreto. O cliente envia cada parte com PUT diretamente ao host assinado e conserva seu ETag.  
**Repetição:** a mesma sessão devolve o inventário atualizado e permite renovar autorizações vencidas enquanto o envio estiver aberto. Interromper assinaturas quando a conclusão reservar o manifesto.  
**Error responses:** 400, 401, 404, 409, 410, 503.

#### POST /videos/:code/uploads/:uploadId/complete (SI-03.5)

**Request body:** `{parts: [{number, etag}]}`, uma lista ordenada, completa e sem duplicatas.  
**Response 202:** `{code, state: "processing", videoUrl}` após o commit de aceite. Conferir no storage números, ETags, tamanhos e soma da seleção, montar exatamente o manifesto validado e verificar com HEAD a chave e o tamanho reais do objeto.  
**Repetição:** o mesmo manifesto já aceito retorna 200 com o estado atual. Durante a montagem retorna 409 com indicação para consultar o estado e repetir. Um manifesto diferente do já reservado retorna 409. Se a resposta do MinIO se perder, reconciliar o objeto antes de completar novamente.  
**Error responses:** 400, 401, 404, 409, 410, 413, 503. A ausência do Redis após o aceite preserva a resposta de sucesso.

#### GET /videos/:code (SI-03.9)

**Request body:** nenhum.  
**Response 200:** `{code, title, state, durationMs?, metadata?, error?}`. Em `error`, incluir código e mensagem compreensível. Em `ready`, incluir os endereços da API para obter os links de leitura.  
**Repetição:** consulta o estado persistido, sem enfileirar ou emitir credenciais. O endereço permanece válido se o título mudar ou uma assinatura vencer.  
**Error responses:** 401, 404.

#### POST /videos/:code/playback-links (SI-03.10)

**Request body:** nenhum.  
**Response 200:** `{url, expiresAt}` assinada para GET no objeto indicado por `playback_key`, com tipo `video/mp4`. O navegador faz GET Range diretamente ao MinIO. Ao pular para o meio, pede a faixa correspondente. Se a próxima leitura encontrar a assinatura vencida, o cliente retém a posição e solicita outro link pelo mesmo código.  
**Repetição:** revalida dono e estado em cada emissão ou renovação, sem alterar o vídeo.  
**Error responses:** 401, 404, 409, 503.

#### POST /videos/:code/download-links (SI-03.11)

**Request body:** nenhum.  
**Response 200:** `{url, expiresAt}` para GET do original com `Content-Disposition: attachment` e nome seguro. O MinIO transmite os bytes. A API conserva o endereço permanente.  
**Repetição:** revalida dono e estado e assina a mesma chave imutável.  
**Error responses:** 401, 404, 409, 503.

### Authorization Matrix

| Operação | Sem JWT | Dono autenticado | Outro usuário autenticado |
|---|---|---|---|
| Iniciar | 401 | Derivar `channels.user_id` de `request.user.sub` e criar no canal encontrado | Pode criar somente no próprio canal |
| Listar/autorizar partes e concluir | 401 | Exigir que código, sessão e versão correspondam ao mesmo vídeo do canal. Conferir fase da sessão | 404, inclusive ao trocar apenas o ID da sessão |
| Consultar estado | 401 | Buscar por código e dono do canal | 404 |
| Emitir ou renovar link para assistir | 401 | Buscar por código e dono, exigir `ready`, selecionar `playback_key` no servidor | 404 |
| Emitir ou renovar link para baixar | 401 | Mesmas verificações, escolher `original_key` | 404 |

O guard JWT existente identifica a pessoa. A consulta de propriedade precede a validação de estado e a assinatura. No MinIO a autorização é a assinatura da operação e da chave até seu vencimento. Quem receber um link assinado pode usá-lo durante esse prazo. O bucket recusa leitura anônima sem assinatura.

### Error Catalog

Erros de domínio na API usam `{statusCode, error, message}`. Falhas assíncronas são consultáveis pelo dono em GET com HTTP 200 e o estado que o PostgreSQL confirmou.

| Situação | Sinal observado pelo cliente | Recuperação |
|---|---|---|
| Corpo inválido, partes repetidas ou fora do intervalo | 400 `VALIDATION_ERROR` | Corrigir o pedido |
| Declaração ou soma real acima do limite | 413 `VIDEO_TOO_LARGE` | Corrigir o envio. Bloquear montagem quando a soma já excede o limite; bloquear aceite se o objeto final divergir |
| Manifesto incompleto, ETag ou tamanho divergente | 409 `UPLOAD_MISMATCH` | Enquanto aberta, consultar partes e substituir as incorretas. Se o objeto montado for divergente, invalidar a sessão e iniciar novo envio |
| Chave de idempotência reutilizada com dados diferentes, sessão em conclusão, vídeo ainda indisponível | 409 `IDEMPOTENCY_CONFLICT`, `UPLOAD_FINALIZING`, `VIDEO_NOT_READY` | Usar chave nova para outro envio, ou consultar estado e repetir conforme o caso |
| Sessão expirada / link vencido | 410 `UPLOAD_EXPIRED` na API / recusa do MinIO para a próxima requisição assinada | Iniciar nova sessão após expiração. Se apenas a autorização venceu, o dono pode renová-la enquanto os requisitos daquela operação valerem |
| Token ausente/inválido, vídeo ou sessão sem acesso | 401 pelo guard existente ou 404 `VIDEO_NOT_FOUND` | Entrar na conta dona. Resposta idêntica para recurso inexistente e alheio |
| MinIO indisponível, reserva de código esgotada | 503 `STORAGE_UNAVAILABLE` ou `VIDEO_CODE_UNAVAILABLE` | Repetir pela mesma chave ou sessão. Uma reserva de código malsucedida não libera o envio |
| Redis indisponível | Upload aceito permanece em `processing` | Publicador repete a partir da outbox |
| Disco cheio, interrupção, falha temporária de I/O ou da cópia indispensável | `processing` enquanto houver recuperação. Ao esgotar, `error / PROCESSING_FAILED` com mensagem | Liberar espaço, aplicar espera e retomar com nova tentativa; só a tentativa vigente pode registrar falha terminal |
| Arquivo corrompido ou fora de MP4/H.264 com AAC opcional | `error / INVALID_MEDIA` ou `UNSUPPORTED_FORMAT`, com explicação | Corrigir o arquivo e iniciar outro upload. Limitação específica do navegador mantém o vídeo válido pronto para download |

### Events/Messages

#### video.process.v1

| Origem e destino | Conteúdo e momento de confirmação |
|---|---|
| API → PostgreSQL | Ao aceitar o original, criar o evento na outbox com `eventId`, `videoId`, `version` e `type = video.process.v1`. Aceite, transição e inserção compartilham o mesmo commit. |
| Publicador → BullMQ em Redis | Reservar lotes vencidos ou livres sob bloqueio curto, publicar fora da transação SQL com `jobId = eventId` e esses mesmos dados. Marcar `sent_at` só após o aceite de BullMQ. Repetir após falha ou expiração da reserva. Uma queda entre a confirmação e a gravação SQL admite entrega duplicada. |
| BullMQ → worker | Ao receber, consultar a versão e as chaves no PostgreSQL. Adquirir a posse por prazo renovável e registrar o número da tentativa. Uma entrega de versão terminal ou obsoleta encerra sem trabalho. Uma entrega concorrente com posse ativa fica recuperável até haver conclusão ou expiração. |
| Worker → MinIO e PostgreSQL | Gravar derivados por tentativa. Ao concluir, conferir versão, estado e posse vigente e gravar todos os campos de resultado na mesma transação. Só depois confirmar o trabalho ao BullMQ. Se a gravação SQL falhar, repetir com segurança. |

A entrega à fila e o processamento concluído têm confirmações distintas. O publicador não depende da disponibilidade do Redis para aceitar o upload. O consumidor renova as travas durante a execução do FFmpeg. Se o consumidor morrer, a recuperação de trabalhos interrompidos no BullMQ e a expiração da posse SQL permitem assumir a versão. Prever reconciliação periódica de vídeos em `processing` com posse vencida e job ausente ou terminal, inclusive se o limite de trabalhos interrompidos do BullMQ for atingido antes de o worker gravar o desfecho. Reenviar com identidade de entrega recuperável ou assumir a posse e registrar esgotamento sob a mesma proteção. Cobrir em SI-03.6 e SI-03.8.


## Dependency Map

Começar pelo SI-03.1. Cada linha indica os pré-requisitos diretos. A extração de mídia pode avançar após o modelo. O consumo da fila precisa tanto da extração quanto do publicador.

| SI | Depende de | Resultado que libera o trabalho seguinte |
|---|---|---|
| SI-03.1 | — | Serviços acessíveis e clientes compatíveis com a stack |
| SI-03.2 | SI-03.1 | Schema e módulo aptos a persistir vídeos, sessões e pedidos |
| SI-03.3 | SI-03.2 | Rascunho, código e sessão recuperáveis |
| SI-03.4 | SI-03.3 | Partes autorizadas, enviadas e retomáveis |
| SI-03.5 | SI-03.4 | Objeto conferido e outbox durável |
| SI-03.6 | SI-03.5 | Pedido disponível no BullMQ |
| SI-03.7 | SI-03.2 | Metadados e derivados produzidos isoladamente |
| SI-03.8 | SI-03.6, SI-03.7 | Consumidor recuperável e resultado confirmado pela versão |
| SI-03.9 | SI-03.2, SI-03.3 | Consulta permanente do dono |
| SI-03.10 | SI-03.8, SI-03.9 | Reprodução e renovação autorizadas |
| SI-03.11 | SI-03.8, SI-03.9 | Download autorizado do original |
| SI-03.12 | SI-03.4 a SI-03.11 | Fluxo comprovado com interrupções e mídia real no limite |
| SI-03.13 | SI-03.12 | Documentação conferida, suíte e qualidade verificadas |

## Deliverables

| Entrega | SI responsável | Verificação |
|---|---|---|
| Compose com API, PostgreSQL, Mailpit, MinIO privado, Redis persistente e worker separado | SI-03.1, SI-03.8 | Primeira subida pelo Compose, imagem no digest aprovado, readiness, multipart e job consumido após reinício |
| Módulo de vídeos e tabela ligada ao canal | SI-03.2 | Teste de compilação do módulo, inspeção da FK, ciclo de migration em banco descartável |
| Rascunho com URL estável e upload direto retomável de até 10 GB | SI-03.3 a SI-03.5, SI-03.12 | Dois códigos distintos sob colisão, rascunho anterior ao PUT, partes reaproveitadas após 7 GB, tamanho final conferido |
| Aceite confiável, fila recuperável e quatro estados consultáveis | SI-03.5, SI-03.6, SI-03.8 e SI-03.9 | Interromper API, Redis e worker nas fronteiras descritas. Ler a outbox e as transições no PostgreSQL, incluindo erro definitivo |
| Duração, metadados, capa e objeto de reprodução da tentativa válida | SI-03.7 e SI-03.8 | ffprobe e FFmpeg reais, queda após a capa e repetição após o commit. Conferir referências, conteúdo e remoção de órfãos |
| Reprodução por trechos e download privativo do original | SI-03.10 a SI-03.12 | Quadro exibido antes da transferência total, salto, renovação, negativa para outro dono e comparação de tamanho e SHA-256 |
| Progresso por passo, documentação e qualidade do backend | Todos os SIs, fechamento em SI-03.13 | Evidência por SI, contratos OpenAPI conferidos, instruções usadas pelo Codex alinhadas e comandos abaixo com código 0 |

**Registro por SI.** Na implementação, trabalhar em `feature/*` derivada de `dev`. Criar o `progress.md` ao iniciar a execução. Após cada SI, registrar estado, dependências atendidas, critérios numerados, teste focal, comandos, resultado observado e pendências antes de avançar. Os seis SIs de controller levam a marca `Test Specs` para gerar suas especificações e2e com `$plan-test-specs 3` após a revisão deste plano. Os testes unitários e de integração permanecem nas tabelas de cada SI.

**Verificação final em `nestjs-project/`.** Antes dos testes, confirmar por consulta de leitura o banco descartável de integração/e2e, inclusive o destino usado pelo worker. Os comandos de teste compartilham esse banco e devem terminar um de cada vez. Registrar separadamente o código de saída de cada processo.

```sh
docker compose up -d
docker compose ps
docker compose exec nestjs-api npm test -- --runInBand
docker compose exec nestjs-api npm run test:e2e -- --runInBand
docker compose exec nestjs-api npx tsc --noEmit
docker compose exec nestjs-api npm run lint
```

O fechamento exige sucesso dos quatro últimos comandos, além das evidências com serviços reais. O script de lint do backend aplica correções. Conferir o diff na execução e repetir as verificações afetadas antes de registrar o resultado final.
