---
kind: phase
name: phase-03-videos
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
---

# phase-03-videos — Context

## Scope

**Phase name:** Upload e Processamento de Vídeos

**Capabilities** (texto do plano do projeto):

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** A publicação, a visibilidade pública ou por link e a edição pertencem à Fase 04. A página de visualização e o player pertencem à Fase 05.

**Deliverables:** Upload retomável de até 10 GB direto ao armazenamento, processamento automático, geração de capa, endereços únicos, reprodução por trechos e download do original. No fechamento, conferir o backend implementado e atualizar as instruções usadas pelo Codex na raiz e em `nestjs-project/` para descrever módulo de vídeos, endpoints, fila, worker e armazenamento. Manter a descrição técnica do módulo em `nestjs-project/CLAUDE.md` e referenciá-la na raiz. Conferir os encaminhamentos dos dois `AGENTS.md` aos respectivos `CLAUDE.md`, preservando uma única descrição.

**Affected subprojects:** `nestjs-project/` reúne API, persistência, fila, worker e armazenamento local no Docker Compose.

**Deferred subprojects:** `next-frontend/`. O contrato permite ao futuro cliente iniciar e retomar o envio, pedir acesso ao vídeo e renovar um link vencido.

**Sequencing notes:** A Fase 03 depende da configuração da Fase 01 e da identidade do usuário e de seu canal na Fase 02.

**Neighbors (for boundary detection only):**

- **Phase 02:** autenticação, usuários e criação do canal no cadastro. O dono autenticado é a origem do vínculo entre canal e rascunho.
- **Phase 04:** gerenciamento de vídeos e canal, edição e publicação. Um vídeo pronto na Fase 03 ainda é privado.

### Base existente e entrega da fase

O backend NestJS usa o guard JWT próprio para identificar o usuário, e cada usuário tem um canal. O módulo de vídeos aproveitará essa identidade para localizar o canal e verificar a propriedade antes de liberar uploads e leituras. DTOs, `ValidationPipe`, filtro de exceções de domínio e contrato OpenAPI já fazem parte do backend. TypeORM e PostgreSQL 17 fornecem entidades, repositórios, transações e migrations. O Compose atual reúne API, PostgreSQL e Mailpit. MinIO, Redis persistente e um processo de worker separado com ffprobe e FFmpeg são os serviços previstos para a Fase 03.

A nova migration deverá relacionar vídeo e canal e persistir título, identificador interno, código permanente, estado, referências aos objetos, duração e metadados. A API cria o rascunho e libera o envio em partes diretamente ao MinIO. Após conferir o objeto, registra a aceitação e o pedido de processamento juntos no PostgreSQL. A fila leva esse pedido ao worker. O dono do canal poderá usar o endereço permanente para assistir por trechos e baixar exatamente o original, mesmo quando a reprodução usar uma cópia preparada. As políticas aprovadas e os limites entre API, fila, worker e armazenamento estão nas nove decisões abaixo.

### Parâmetros que o planejamento precisa definir

- Qual é o limite de 10 GB em bytes? Qual será o tamanho das partes e por quanto tempo a sessão e as autorizações de envio e leitura poderão ser usadas?
- Quanto disco reservar por trabalho? Quantos trabalhos podem rodar simultaneamente? Quais serão os limites, intervalos e tempos máximos de recuperação, a limpeza de temporários e os parâmetros do quadro de capa?
- Como representar a sessão, a versão, a outbox e a posse de cada tentativa no banco e na mensagem da fila? Como distinguir falhas transitórias de definitivas e explicar o erro ao dono? Haverá reprocessamento explícito após erro?
- Qual será o caminho da rota permanente, o comprimento e o alfabeto do código e o limite de tentativas em colisões?
- A documentação do subpacote confirma `@nestjs/bullmq@11.0.5`. Para `bullmq@5.81.6`, `@aws-sdk/client-s3@3.1187.0` e `@aws-sdk/s3-request-presigner@3.1187.0`, falta verificar a documentação das revisões exatas e exercitar a combinação no ambiente do projeto. As três versões seguem candidatas. O digest do servidor MinIO já está fixado na TD-05. [Compatibilidade e fontes](library-refs.md)

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | phase | Cross-layer | Protocolo de upload retomável sem transportar os bytes pela API | decided | A | — |
| phase-03-videos/TD-02 | phase | Backend | Confirmação do upload e entrega confiável à fila | decided | A | — |
| phase-03-videos/TD-03 | phase | Backend | Tecnologia de fila e recuperação de trabalhos | decided | A | @nestjs/bullmq, bullmq |
|     └─ Last revision: 2026-12-11 — A TD identifica o adaptador do NestJS e a biblioteca da fila para a consulta de compatibilidade. | | | | | | |
| phase-03-videos/TD-04 | phase | Backend | Leitura do arquivo pelo worker e processamento FFmpeg | decided | A | — |
| phase-03-videos/TD-05 | phase | Backend | Organização de vídeos e capas no MinIO | decided | A | — |
| phase-03-videos/TD-06 | phase | Backend | Ciclo de estados e repetição segura | decided | A | — |
| phase-03-videos/TD-07 | phase | Backend | Endereço permanente e prevenção de colisões | decided | A | — |
| phase-03-videos/TD-08 | phase | Cross-layer | Streaming por trechos e download | decided | A | — |
|     └─ Last revision: 2026-12-11 — A escolha do arquivo de reprodução e a transação que confirma o resultado passam a cobrir a falha na preparação da cópia. O download preserva o original. | | | | | | |
| phase-03-videos/TD-09 | phase | Backend | SDK para o contrato S3 compatível | decided | A | @aws-sdk/client-s3, @aws-sdk/s3-request-presigner |
|     └─ Last revision: 2026-12-11 — A TD identifica os pacotes responsáveis pelas operações S3 e pelas autorizações temporárias. | | | | | | |

_Source files:_

- phase-03-videos — [Decisões técnicas da Fase 03](../../decisions/technical-decisions-phase-03-videos.md) (`scope_type: phase`, `related_phases: [3]`).

## Capability Coverage

| Capability (from project-plan.md) | Covered by |
|-----------------------------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-05, phase-03-videos/TD-09 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-03 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-01 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-01, phase-03-videos/TD-06 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-02, phase-03-videos/TD-04, phase-03-videos/TD-06 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-04 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-07 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-08 |
| Download do vídeo pelo usuário | phase-03-videos/TD-08 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** A API identifica o canal do usuário autenticado e confirma o rascunho antes de autorizar as partes. O cliente envia as partes diretamente ao MinIO e retoma a mesma sessão, com novas autorizações enquanto ela for válida. Só reenvia partes que faltam. Antes de montar o objeto, a API confere a soma dos tamanhos reais das partes selecionadas contra o tamanho esperado e o limite do upload. Depois confere o tamanho do objeto completo e segue a TD-02. Assim, a API controla o envio sem receber os 10 GB.
**Libraries:** —

### phase-03-videos/TD-02

**Recommendation:** Depois de conferir o objeto no MinIO, a API aceita o upload, marca o vídeo como processando e registra um único pedido para aquela versão na mesma transação do PostgreSQL. Essa lista de pedidos é a outbox. O publicador retoma entregas pendentes e só as marca como enviadas após confirmação do BullMQ. Se a API cair após a montagem do objeto, reconcilia a sessão pela chave exclusiva e pelo tamanho esperado. Cada tentativa do worker grava sua própria capa. Só a tentativa ainda responsável pela versão pode registrar a referência, os metadados e o estado, preservando resultados válidos em entregas repetidas ou atrasadas.
**Libraries:** —

### phase-03-videos/TD-03

**Recommendation:** Usar BullMQ com Redis persistente no Compose e a integração `@nestjs/bullmq` no backend. A API registra o pedido na outbox e o publicador o entrega à fila. Se o worker perder a trava após uma queda, o trabalho pode ser retomado. Falhas temporárias admitem novas tentativas limitadas, com espera. Uma falha definitiva ou o esgotamento das tentativas leva o vídeo a erro, respeitando a proteção por versão da TD-02. A equipe assume a operação do Redis para ter esse mecanismo integrado ao NestJS.
**Libraries:** @nestjs/bullmq, bullmq

**Revisions:**

- 2026-12-11 — A TD identifica o adaptador do NestJS e a biblioteca da fila para a consulta de compatibilidade.

### phase-03-videos/TD-04

**Recommendation:** O worker copia o original inteiro do MinIO em blocos para um diretório exclusivo da tentativa. Assim ffprobe pode buscar a duração, os codecs e os metadados em qualquer posição do arquivo, e FFmpeg pode extrair um quadro para a capa com memória limitada. Cada tentativa limpa seu diretório ao terminar. Após uma queda, a coleta remove só diretórios abandonados. A capa é gravada em chave própria e o resultado é confirmado conforme a TD-02. O custo é transferir o arquivo inteiro e reservar espaço por trabalho.
**Libraries:** —

### phase-03-videos/TD-05

**Recommendation:** Manter um bucket privado e chaves distintas por canal, vídeo e versão do upload. Isso simplifica a configuração e mantém os originais identificáveis mesmo com títulos iguais. O PostgreSQL liga cada vídeo ao canal, ao original imutável e à capa válida. Cada tentativa grava sua própria capa. A limpeza só remove a imagem depois que a tentativa perdeu o direito de registrar seu resultado e o banco confirmou que a chave está sem referência. A API verifica a permissão antes de emitir acesso temporário. Para fornecer o MinIO local, o Compose usará a imagem pronta `ghcr.io/intikhab49/minio-from-source@sha256:1025a6dd8452e6fe8d3fdf16dbce7c18f8417acd22e5abd7376d8322aee5edab`.
**Libraries:** —

### phase-03-videos/TD-06

**Recommendation:** Manter quatro estados no PostgreSQL. O rascunho (`draft`) existe até a aceitação do upload. A transação de aceitação e outbox inicia `processing`, que cobre espera pelo Redis ou pelo worker, execução e novas tentativas. Com os artefatos necessários gravados no MinIO, somente a tentativa responsável pela versão pode salvar referência à capa, duração, metadados e `ready` na mesma transação. Ela registra `error` em falha definitiva ou após esgotar as tentativas. Uma entrega atrasada preserva o resultado pronto. A publicação tem ciclo próprio.
**Libraries:** —

### phase-03-videos/TD-07

**Recommendation:** Gerar um código curto aleatório separado do ID interno ao criar o rascunho. Uma restrição `UNIQUE` no PostgreSQL reserva o código entre todos os canais. Se dois pedidos sortearem o mesmo código, a API tenta outro para o segundo pedido e preserva o primeiro vídeo. O upload só é autorizado depois da confirmação do rascunho e do código. O endereço permanece válido após mudança de título ou expiração do link do MinIO. A permissão de acesso é verificada separadamente.
**Libraries:** —

### phase-03-videos/TD-08

**Recommendation:** Para um vídeo pronto, somente o dono autenticado do canal pode pedir ou renovar um link de reprodução ou download. Quem receber o link pode usá-lo até expirar. O navegador lê por HTTP Range diretamente do MinIO, inclusive ao saltar para outro ponto. Se o link expirar, usa o endereço permanente para obter outro e continuar da mesma posição. O worker aceita MP4 com vídeo H.264 e áudio AAC quando houver áudio. Pode preparar uma cópia com o índice no início para assistir. Se a preparação da cópia falhar, o original aceito pode ser escolhido para assistir se a reprodução realmente começar antes da transferência completa. Um HTTP 206 demonstra apenas a entrega de bytes. Se a cópia for indispensável, o vídeo permanece em `processing` durante as novas tentativas e vai a `error` na falha definitiva ou ao esgotá-las. Somente a tentativa responsável pode confirmar `ready`, na mesma transação que registra a referência ao arquivo reproduzível disponível, a capa válida, a duração e os metadados da versão. Formato incompatível leva a erro com explicação. Se a limitação for do navegador, o vídeo aceito continua pronto e disponível para download. O download entrega sempre o original, byte a byte. Essa política atende à reprodução progressiva sem ocupar a API com o tráfego de mídia.
**Libraries:** —

**Revisions:**

- 2026-12-11 — A escolha do arquivo de reprodução e a transação que confirma o resultado passam a cobrir a falha na preparação da cópia. O download preserva o original.

### phase-03-videos/TD-09

**Recommendation:** Usar o AWS SDK para JavaScript v3 na API e no worker. A API pagina `ListParts` para conferir os números e tamanhos das partes já recebidas e autorizar apenas o que falta. Na finalização, valida as partes antes da montagem e confere o objeto completo. O worker usa o mesmo SDK para ler o original com `GetObject` e gravar a capa com `PutObject`. A API assina os acessos temporários da TD-08. O controle explícito da retomada pelo backend motivou a escolha.
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

**Revisions:**

- 2026-12-11 — A TD identifica os pacotes responsáveis pelas operações S3 e pelas autorizações temporárias.

## Inherited Decisions Detail

Os registros das Fases 01 e 02 dão contexto à base já instalada. Os registros do frontend descrevem convenções herdadas do produto. O documento adicional selecionado para os contratos desta fase é o de [OpenAPI do backend](../../decisions/technical-decisions-openapi-docs-nestjs.md).

### phase-01-configuracao-base/TD-01

**Recommendation:** O pacote oficial `@nestjs/config` integra configuração ao NestJS 11. Uma fábrica `registerAs()` funciona tanto como token de injeção no Nest quanto como função importável pela CLI do TypeORM.
**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Joi se integra ao `validationSchema` de `@nestjs/config` e converte valores de ambiente, inclusive strings numéricas. As variáveis são validadas na inicialização e os DTOs em cada requisição.
**Libraries:** `joi@^17.x`

### phase-01-configuracao-base/TD-03

**Recommendation:** Agrupar configuração por domínio com `registerAs()` dá a cada módulo uma fronteira e um tipo de injeção. A base define `database.config.ts` e `app.config.ts`.
**Libraries:** —

### phase-01-configuracao-base/TD-04

**Recommendation:** Compartilhar a fábrica entre aplicação e CLI evita repetir parâmetros. O `data-source.ts` carrega o ambiente antes de invocar a fábrica.
**Libraries:** `dotenv` (transitiva de `@nestjs/config`)

### phase-02-auth/TD-01

**Recommendation:** Usar Argon2id para senhas. A fundação admite a compilação da dependência nativa no Docker.
**Libraries:** `argon2@^0.41.x`

### phase-02-auth/TD-02

**Recommendation:** A recomendação original favorecia o modelo de plugins do Passport para um eventual login social. **Escolha implementada:** guards próprios com `@nestjs/jwt`. A autenticação de vídeos herda esse guard.
**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-03

**Recommendation:** Rotacionar o refresh token e persistir o estado no PostgreSQL permite identificar reutilização. O custo é uma gravação durante a renovação.
**Libraries:** —

### phase-02-auth/TD-04

**Recommendation:** Usar tokens opacos e revogáveis no banco para confirmação de conta e recuperação de senha. Uma nova solicitação pode invalidar o token anterior.
**Libraries:** —

### phase-02-auth/TD-05

**Recommendation:** Integrar SMTP ao Nest com `@nestjs-modules/mailer` e templates Handlebars. O ambiente local recebe as mensagens no Mailpit.
**Libraries:** `@nestjs-modules/mailer@^2.x`, `handlebars@^4.x`

### phase-02-auth/TD-06

**Recommendation:** Validar DTOs com `class-validator` e `class-transformer`, aproveitando a integração com o NestJS e os decoradores usados na base.
**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Usar filtro de exceções de domínio com códigos legíveis por máquina no envelope `{ statusCode, error, message }`.
**Libraries:** —

### phase-02-auth/TD-08

**Recommendation:** Usar `@nestjs/throttler` com integração ao sistema de guards e exceções por rota. A decisão da fase de autenticação usa armazenamento em memória para uma instância.
**Libraries:** `@nestjs/throttler@^6.x`

### phase-02-auth/TD-09

**Recommendation:** A recomendação original favorecia tokens opacos pela consulta obrigatória ao banco. **Escolha implementada:** JWT também para refresh, reutilizando a infraestrutura de assinatura e verificação.
**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-10

**Recommendation:** Gerar o identificador do canal com os caracteres `[a-z0-9_]` e usar `user_<random>` quando o prefixo do e-mail resultar vazio.
**Libraries:** —

### phase-02-auth-frontend/TD-01

**Recommendation:** Manter a sessão por cookie no BFF. O backend é a autoridade de autenticação e os Route Handlers intermedeiam chamadas à API. O helper de sessão usa as primitivas do Next.js.
**Libraries:** —

### phase-02-auth-frontend/TD-02

**Recommendation:** Proteger o conteúdo da sessão com `iron-session` em um cookie `httpOnly` criptografado. Um cookie simplifica o logout e permite ao servidor ler metadados mínimos do usuário.
**Libraries:** iron-session

### phase-02-auth-frontend/TD-03

**Recommendation:** Coordenar a renovação de sessão no servidor para que requisições concorrentes compartilhem uma única renovação. Esse comportamento também atende à renderização no servidor.
**Libraries:** —

### phase-02-auth-frontend/TD-04

**Recommendation:** Usar React Hook Form com schemas Zod e os componentes de formulário do projeto. Isso mantém a validação do formulário independente do transporte escolhido.
**Libraries:** react-hook-form, @hookform/resolvers

### phase-02-auth-frontend/TD-05

**Recommendation:** Concentrar mutações em Route Handlers sob `app/api/**`, em linha com o BFF e os testes de integração que já exercitam esses handlers.
**Libraries:** —

### phase-02-auth-frontend/TD-06

**Recommendation:** Ler a sessão na renderização do servidor e hidratar o provider com o estado inicial. Atualizar a rota após mutações da sessão evita um pedido adicional ao BFF na primeira renderização.
**Libraries:** —

### phase-02-auth-frontend/TD-07

**Recommendation:** O componente de servidor recebe o token de confirmação ou de recuperação. O formulário da nova senha é cliente. A confirmação idempotente protege o fluxo de acessos antecipados pelo cliente de e-mail.
**Libraries:** —

### openapi-docs-nestjs/TD-01

**Recommendation:** é a única opção que preserva as decisões anteriores (`class-validator` em TD-06 de phase-02-auth) sem re-platform; o CLI plugin com `classValidatorShim: true` aproveita os decoradores `class-validator` existentes para inferir schemas, mantendo o boilerplate baixo. Nestia tem mérito técnico real mas o custo de migração do stack de validação inviabiliza-a sem uma decisão upstream de supersede de TD-06. Manual authoring é descartado.
**Libraries:** @nestjs/swagger

**Revisions:**

- 2026-05-12 — Esclarece que o CLI plugin (`classValidatorShim: true`) cobre apenas inferência de schemas de DTOs a partir de `class-validator`; documentação de operações, respostas tipadas por status code, contratos de erro (alinhados ao envelope de phase-02-auth/TD-07) e exemplos exigem decoradores explícitos (`@ApiOperation`, `@ApiResponse`, `@ApiBody`, `@ApiParam`, `@ApiQuery`, `@ApiExtraModels`). _Rationale:_ openapi.json gerado pelo bootstrap atual está genérico — sem detalhes de parâmetros, schemas de retorno por status, nem contratos de erro — porque a base instalada se apoiou só na introspecção automática. Esta revisão fixa que enriquecimento via decoradores explícitos faz parte da Option A escolhida, não é trabalho fora do escopo do TD.

### openapi-docs-nestjs/TD-02

**Recommendation:** o custo marginal sobre Option A é apenas um npm script (~15 linhas) e o benefício é uma fundação correta para futura integração FE (codegen offline) sem perder a UI interativa que dev/QA usam. Option B sozinho pune a experiência de desenvolvimento em dev/local; Option A sozinho compromete o pipeline de codegen futuro. Combinar é dominante.
**Libraries:** —

### openapi-docs-nestjs/TD-03

**Recommendation:** alinha com a postura defensiva já estabelecida em phase 02 e não compromete consumidores legítimos (o `openapi.json` commitado em TD-02 cumpre o papel de "spec consultável fora da UI"). Re-abrir como Option A ou C é trivial no futuro se um caso de uso de API pública aparecer.
**Libraries:** —

## Inherited Conventions

- Organizar a configuração por domínio em fábricas `registerAs()` sob `src/config/`. _(from phase 01)_
- Validar o ambiente via Joi em `src/config/env.validation.ts` na inicialização. _(from phase 01)_
- Injetar configuração com `ConfigType` e `@Inject(config.KEY)`. A CLI pode invocar a mesma fábrica. _(from phase 01)_
- Carregar `dotenv/config` antes de invocar `databaseConfig` no `data-source.ts`. _(from phase 01)_
- Compartilhar a fábrica `databaseConfig` entre aplicação e CLI do TypeORM. _(from phase 01)_
- Usar `TypeOrmModule.forRootAsync` com `autoLoadEntities: true` e `synchronize: false`. _(from phase 01)_

## Inherited Deferred Capabilities

Os registros abaixo descrevem os adiamentos na fase de origem. A entrega atual é o backend de vídeos.

| Capability | Status | Origin phase | Rationale |
|-----------|--------|--------------|-----------|
| Telas de frontend | deferred | phase-01-configuracao-base | A fundação situou a interface em uma fase posterior. |
| Telas de cadastro, login, confirmação de conta e recuperação de senha | deferred | phase-02-auth | O escopo de autenticação do backend encaminhou as telas ao frontend. |
| Confirmação de conta via e-mail com link de ativação | deferred | phase-02-auth-frontend | A tela de destino ficou para uma fase posterior. |
| Logout | deferred | phase-02-auth-frontend | A rota do BFF foi contemplada. O botão depende da interface autenticada. |
| Recuperação de senha (destination screen / set-new-password) | deferred | phase-02-auth-frontend | O envio do e-mail foi contemplado. A tela de redefinição foi adiada. |
| Telas de cadastro, login, confirmação de conta e recuperação de senha | deferred | phase-02-auth-frontend | A cobertura completa depende das telas de confirmação e redefinição de senha. |

## Non-UI / Deferred Capabilities

_None._

## Testing Requirements

### nestjs-project

O backend usa Jest para unitários (`*.spec.ts`) e integração (`*.integration-spec.ts`), e Supertest para e2e HTTP (`*.e2e-spec.ts`). Integração e e2e compartilham um PostgreSQL de testes descartável e rodam em sequência, dentro do serviço `nestjs-api`. O setup de Jest alinha `DB_NAME` (aplicação/e2e) e `DB_DATABASE` (helper de integração) a `TEST_DB_NAME`, por padrão `streamtube_setup_test`. Os serviços usam o nome do Compose nas conexões internas. [Comandos e isolamento do banco de testes](../../../nestjs-project/CLAUDE.md)

| Artifact type | Required layers |
|---------------|-----------------|
| Entidade | Integração com PostgreSQL real para restrições, valores padrão e campos de seleção restrita quando aplicáveis. |
| Serviço com decisões de negócio e persistência | Unitários para os ramos de decisão e integração para o contrato com o banco. Serviço que apenas persiste dados exige integração. |
| Serviço que configura uma biblioteca | Unitário com a biblioteca real e configuração de teste. |
| Serviço com efeito externo | Integração com o serviço de captura ou armazenamento local. Para os vídeos, exercitar MinIO e BullMQ/Redis reais. |
| Módulo com imports configurados | Unitário de compilação. |
| Controller e DTO | E2E pelo endpoint, incluindo a validação efetiva do DTO. |
| Guard ou estratégia de autenticação | E2E pelo guard. Acrescentar unitários se houver lógica interna complexa. |
| Pipe, interceptor, filtro de exceções e middleware | Pipe com unitário. Interceptor com unitário e/ou e2e. Filtro com ambos. Middleware com e2e. |

**Comportamentos a comprovar no Docker**

- Enviar até o limite sem ocupar a API com os bytes. Interromper um upload, renovar a autorização e reutilizar as partes confirmadas. Verificar tamanho antes e depois da montagem e reconciliar um objeto completo após queda da API.
- Interromper o Redis depois do aceite no PostgreSQL e comprovar a entrega posterior. Interromper o worker e repetir a entrega. Conferir que uma tentativa atrasada preserva a capa, os metadados e o estado válidos e que a limpeza preserva tentativas ativas.
- Verificar as transições no PostgreSQL, o vínculo ao canal, duração, metadados, extração da capa e tratamento de um original corrompido ou de formato incompatível. Provocar colisão na geração do código e conferir que ambos os rascunhos persistem com endereços distintos.
- Solicitar um trecho no início e outro no meio do arquivo e conferir `206` e `Content-Range`. Renovar um link vencido usando o endereço permanente. Verificar que outro usuário não pode emitir nem renovar links e que o download corresponde byte a byte ao original quando há cópia para reprodução.
- Forçar falha na preparação da cópia. Com um original aceito e progressivo, comprovar que o primeiro quadro é decodificado e exibido antes de transferir o arquivo inteiro. Conferir no banco que a tentativa responsável gravou juntos o objeto para reprodução, a capa válida, a duração, os metadados e `ready`. Quando a cópia for indispensável, conferir `processing` durante as tentativas, `ready` somente com a cópia disponível e `error` em falha definitiva ou após esgotar as tentativas. Repetir a verificação byte a byte do download nos dois caminhos de sucesso.

No contêiner, executar `npm test -- --runInBand` e, depois que terminar, `npm run test:e2e -- --runInBand`. A conclusão da implementação também exige TypeScript sem erros e lint aprovado. Essas verificações são critérios para o trabalho futuro.

### next-frontend

As telas de vídeo e os testes do player acompanham a fase de interface. A Fase 03 verifica o contrato HTTP e a entrega dos bytes pelos serviços do backend.
