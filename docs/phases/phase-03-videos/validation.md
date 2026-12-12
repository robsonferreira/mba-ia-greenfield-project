---
kind: phase
name: phase-03-videos
status: clean
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/library-refs.md: "2026-12-11T21:14:35.126668277-03:00"
  docs/phases/phase-03-videos/context.md: "2026-12-11T21:15:11.373631300-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-11T21:14:35.125077623-03:00"
  docs/project-plan.md: "2026-12-09T10:23:09.227951714-03:00"
  desafio.md: "2026-12-09T14:29:12.322113274-03:00"
issues:
  - id: IC-1
    status: resolved
    summary: "Os campos Libraries omitem os pacotes escolhidos nas TD-03 e TD-09"
    resolved_by: [phase-03-videos/TD-03, phase-03-videos/TD-09]
  - id: IC-2
    status: resolved
    summary: "A atualização da documentação do backend ficou fora dos entregáveis"
    resolved_by: clarification
  - id: AMB-1
    status: resolved
    summary: "A falha da cópia de reprodução admite duas transições de estado"
    resolved_by: phase-03-videos/TD-08
---

# phase-03-videos — Validation

## Findings

**Veredito `clean`.** As nove capacidades estão cobertas pelas decisões TD-01 a TD-09. A revisão confirmou as resoluções de IC-1, IC-2 e AMB-1 e não identificou pendências abertas. [Capacidades da fase](../../project-plan.md#fase-03--upload-e-processamento-de-vídeos) · [Matriz de cobertura](context.md#capability-coverage) · [Escolhas aprovadas](../../decisions/technical-decisions-phase-03-videos.md#decisions-summary)

### Inconsistencies

_None._

### Ambiguities

_None._

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._

## Conferência do fluxo e do escopo

| Situação | Comportamento sustentado pelas decisões |
|---|---|
| Início do upload e queda da conexão | A API identifica o canal pelo usuário autenticado e confirma o rascunho e o código único antes de liberar o envio. Uma colisão leva a outra tentativa de código. O cliente retoma a sessão e envia direto ao MinIO só as partes que faltam. A API confere os tamanhos das partes selecionadas e do objeto montado. TD-01, TD-07 e TD-09. |
| Objeto completo no MinIO, API interrompida | A sessão permite reconhecer o objeto pela chave exclusiva e pelo tamanho esperado e retomar a aceitação. Até o commit do aceite e da outbox, o vídeo continua em rascunho. TD-01, TD-02 e TD-06. |
| Upload aceito, Redis fora do ar | O vídeo já está em `processing`. O pedido pendente está na outbox do PostgreSQL, na mesma transação que aceitou o upload. Quando o Redis voltar, o publicador retoma o envio e só marca o pedido como enviado após confirmação do BullMQ. Uma queda entre confirmação e marcação pode repetir a entrega. TD-02, TD-03 e TD-06. |
| Worker cai após gravar a capa | A capa isolada no MinIO não muda o estado. Antes do commit, o vídeo segue em `processing`. Só a tentativa responsável pela versão pode registrar, na mesma transação, o arquivo disponível para reprodução, a referência à capa válida, a duração, os metadados e o estado `ready`. Após o commit, uma entrega repetida preserva o resultado. A capa órfã só pode ser removida quando a tentativa perdeu o direito de concluir e a chave está sem referência. TD-02, TD-04, TD-05, TD-06 e TD-08. |
| Falha ao preparar a cópia para reprodução | Se o original aceito permitir começar a assistir antes da transferência completa, a tentativa responsável pode escolhê-lo para reprodução. Se a cópia for indispensável, o vídeo segue em `processing` durante as novas tentativas e passa a `error` em falha definitiva ou ao esgotá-las. TD-06 e TD-08. |
| Vídeo pronto, reprodução e download | Só o dono autenticado pode pedir ou renovar os links. O navegador lê trechos diretamente do MinIO e pode renovar pelo endereço permanente. A política aceita MP4/H.264 com AAC ou sem áudio. Uma limitação de um navegador mantém o vídeo aceito disponível. O download entrega sempre o original imutável, mesmo se a reprodução usar uma cópia. TD-05, TD-07, TD-08 e TD-09. |

**Herança e Docker.** O backend reutiliza o guard JWT próprio, o canal do usuário, as transações e migrations de PostgreSQL e o contrato OpenAPI. As referências a cookies, BFF e formulários estão na seção histórica de frontend. O índice atual contém sete TDs de backend e duas transversais que descrevem o contrato do futuro cliente. A edição e a publicação pertencem à Fase 04 e o player à Fase 05. Para a Fase 03, o Compose deverá subir MinIO, Redis persistente e o worker com ffprobe e FFmpeg junto ao backend. [Base existente e limites da fase](context.md#scope) · [Decisões herdadas](context.md#inherited-decisions-detail)

**Detalhamento já delegado ao plano.** O limite em bytes, tamanho das partes, prazos, reserva de disco, concorrência, intervalos e limites de novas tentativas, seleção do quadro, alfabeto do código e rota permanente estão identificados como parâmetros. O plano também detalhará a migration, o contrato da mensagem e a posse da tentativa. A possibilidade de oferecer reprocessamento explícito depois de erro foi reservada ao planejamento. [Parâmetros em aberto](context.md#parâmetros-que-o-planejamento-precisa-definir)

**Evidência que cabe à implementação.** A coerência documental precisa ser confirmada com PostgreSQL, MinIO, Redis e worker reais. Entre as provas estão interromper e retomar um upload, perder a conexão com a fila, repetir uma entrega depois de gravar a capa, verificar as respostas por faixa (`206` e `Content-Range`), exibir o primeiro quadro antes do fim da transferência quando o original for usado após falha da cópia, renovar o link e comparar o download byte a byte com o original nos dois caminhos de reprodução. Os testes de integração e e2e usarão o banco descartável em sequência. [Requisitos de teste](context.md#testing-requirements)

## Resolved Issues

- **IC-1** — Registrados os quatro pacotes em `Libraries` nas TD-03 e TD-09 e no índice e detalhes do contexto. A consulta específica ao adaptador confirmou a documentação de `@nestjs/bullmq@11.0.5`. As outras três versões seguem candidatas pelas razões registradas nas [referências](library-refs.md).
- **IC-2** — O fechamento da fase inclui conferir o módulo implementado e atualizar as instruções da raiz e de `nestjs-project/`, mantendo uma única descrição de endpoints, fila, worker e armazenamento.
- **AMB-1** — Se a cópia falhar, o original aceito pode ser usado quando começar a tocar antes do fim da transferência. O HTTP 206, isoladamente, só comprova a entrega parcial. Se a cópia for indispensável, sua disponibilidade condiciona `ready`. O contexto e os critérios de teste registram os dois caminhos, a confirmação atômica pela tentativa responsável e o download sempre do original.
