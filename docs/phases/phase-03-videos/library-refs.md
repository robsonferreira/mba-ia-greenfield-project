---
libs:
  "@nestjs/bullmq":
    version: "11.0.5"
    version_status: "confirmada na documentação do pacote"
    context7_id: "/nestjs/bull"
    fetched_at: "2026-12-11T21:13:42-03:00"
  "bullmq":
    version: "5.81.6"
    version_status: "candidata"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-12-11T21:13:42-03:00"
  "@aws-sdk/client-s3":
    version: "3.1187.0"
    version_status: "candidata"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-11T21:13:42-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "3.1187.0"
    version_status: "candidata"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-11T21:13:42-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-11T21:14:35.125077623-03:00"
---

# Referências de bibliotecas da Fase 03

A base do backend usa NestJS common/core 11.1.16 e TypeScript 5.9.3 no lockfile, com Node 25.6.0 na imagem de desenvolvimento. Os campos `version` identificam as versões consultadas. O campo `version_status` distingue a documentação da versão exata das candidatas para as quais o Context7 devolveu outra revisão. A instalação e os testes de integração com Redis e MinIO pertencem à implementação. [Lockfile do backend](../../../nestjs-project/package-lock.json) · [Imagem do Node](../../../nestjs-project/Dockerfile.dev)

### @nestjs/bullmq

**TD-03.** A consulta ao Context7 retornou o README de `packages/bullmq` no monorepo NestJS. O exemplo instala explicitamente `@nestjs/bullmq` e `bullmq`. Embora a tag consultada tenha o nome `@nestjs/bull@11.0.5`, o manifesto **do subpacote nessa revisão** identifica `@nestjs/bullmq@11.0.5`. Seus peers aceitam NestJS 10 ou 11 e BullMQ 3 a 6. NestJS 11.1.16 e a candidata BullMQ 5.81.6 estão nessas faixas. O adaptador não declara um mínimo próprio de Node. A integração registra a fila com `BullModule` e usa um consumidor `WorkerHost` no worker. [README consultado no Context7](https://github.com/nestjs/bull/blob/@nestjs/bull@11.0.5/packages/bullmq/README.md) · [Manifesto do subpacote](https://github.com/nestjs/bull/blob/@nestjs/bull@11.0.5/packages/bullmq/package.json) · [Pacote publicado](https://registry.npmjs.org/@nestjs/bullmq/11.0.5) · [Filas no NestJS](https://docs.nestjs.com/techniques/queues)

A pesquisa também levantou o par 12.0.2/6.7.13. O adaptador 12.0.2 declara ESM e inclui NestJS 11 e BullMQ 6 nos peers. BullMQ 6.7.13 declara Node ≥14.18. Esses dados descrevem a alternativa. O par de referência acima usa as séries 11 e 5. [Manifesto do adaptador 12](https://registry.npmjs.org/@nestjs/bullmq/12.0.2) · [Manifesto do BullMQ 6](https://registry.npmjs.org/bullmq/6.7.13)

### bullmq

**TD-03.** Para a consulta de 5.81.6, o Context7 retornou documentação de **5.81.5**. Ela descreve tentativas com espera e recuperação de um trabalho quando o consumidor perde a trava. A outbox só confirma o envio após o aceite da fila, e uma repetição continua protegida pela versão e pela tentativa no PostgreSQL. O manifesto de 5.81.6 declara Node ≥12.22.0, atendido pelo Node 25.6.0. **5.81.6 segue candidata** até conferir essas APIs na revisão exata e exercitar a integração do adaptador com Redis, inclusive a interrupção do worker. [Tentativas na revisão consultada](https://github.com/taskforcesh/bullmq/blob/v5.81.5/docs/gitbook/guide/retrying-failing-jobs.md) · [Perda da trava](https://github.com/taskforcesh/bullmq/blob/v5.81.5/docs/gitbook/guide/workers/cancelling-jobs.md) · [Manifesto 5.81.6](https://registry.npmjs.org/bullmq/5.81.6)

### @aws-sdk/client-s3

**TD-09.** O Context7 informou que a versão 3.1187.0 não está indexada e devolveu a documentação corrente de `main`. Ela mostra como configurar um endpoint próprio e `forcePathStyle`. A API precisa listar as partes com paginação, conferir seus tamanhos, completar o upload e consultar o tamanho final. O worker precisa ler o original e gravar a capa. O manifesto de 3.1187.0 exige Node ≥20 e não declara peer NestJS. **3.1187.0 segue candidata** até conferir a API da revisão exata e validar a retomada multipart e as operações de objeto com o MinIO do Compose. [Fonte consultada no Context7](https://github.com/aws/aws-sdk-js-v3/blob/main/clients/client-s3/test/unit/S3.spec.ts) · [Contrato ListParts](https://docs.aws.amazon.com/AmazonS3/latest/API/API_ListParts.html) · [Manifesto 3.1187.0](https://registry.npmjs.org/@aws-sdk/client-s3/3.1187.0)

### @aws-sdk/s3-request-presigner

**TD-09 e acesso definido na TD-08.** Para 3.1187.0, o Context7 também devolveu `main`. O README mostra `getSignedUrl` com o cliente S3, um comando e `expiresIn`. A API deve autorizar as partes do upload e emitir links temporários distintos conforme o objeto e a finalidade da leitura. O manifesto de 3.1187.0 exige Node ≥20 e não declara peer NestJS. **3.1187.0 segue candidata** até conferir a revisão exata e testar, com o cliente S3 escolhido e o MinIO, assinatura por parte, leituras Range, expiração, renovação e download do original. [README consultado no Context7](https://github.com/aws/aws-sdk-js-v3/blob/main/packages/s3-request-presigner/README.md) · [Manifesto 3.1187.0](https://registry.npmjs.org/@aws-sdk/s3-request-presigner/3.1187.0)
