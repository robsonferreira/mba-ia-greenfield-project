---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-11
scope_description: "Upload direto e retomável de vídeos de até 10 GB, processamento em segundo plano, armazenamento no MinIO e entrega de mídia por HTTP Range."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — API de vídeos, persistência em PostgreSQL, worker com FFmpeg e serviços locais em Docker Compose.
- `next-frontend/` — as TD-01 e TD-08 definem o contrato para o futuro cliente. A interface de vídeo pertence a uma fase posterior.

## Escopo da Fase 03

Ao iniciar um envio, a API cria um rascunho no canal do usuário. O arquivo, de até 10 GB, segue em partes diretamente para o MinIO. Depois que a API confirma o envio, um worker consome o pedido da fila, extrai a duração e os metadados e gera a capa a partir de um quadro. Pelo endereço permanente do vídeo pronto, o dono do canal pode começar a assistir por trechos ou baixar o original.

O ambiente local reúne backend, MinIO, Redis e worker no Docker Compose. Uma migration criará a tabela de vídeos no PostgreSQL. Cada registro vincula o vídeo ao canal e guarda identificação interna, título, código do endereço permanente, estado do processamento, referências ao original e à capa válida, duração e metadados.

O plano do projeto situa o upload retomável, o processamento e a entrega da mídia nesta fase. A publicação e a visibilidade pertencem à Fase 04. A página de visualização e o player pertencem à Fase 05. O diagrama de arquitetura mostra o worker FFmpeg, a fila e a leitura de mídia pelo cliente a partir do armazenamento. A seleção de BullMQ com Redis está na TD-03. [Plano do projeto, Fases 03 a 05 e Pontos de Atenção](../project-plan.md) · [Diagrama de arquitetura](../diagrams/software-arch.mermaid)

**Convenções herdadas**

- A configuração do backend usa `@nestjs/config`, validação com Joi e configuração compartilhada com a CLI do TypeORM. [Decisões de configuração da Fase 01](technical-decisions-phase-01-configuracao-base.md)
- O backend já tem autenticação JWT com guard próprio, validação de DTOs, filtro de exceções de domínio e limitação de requisições. A autorização sobre cada vídeo está nas TD-05 e TD-08. [Decisões de autenticação da Fase 02](technical-decisions-phase-02-auth.md)
- A API publica seu contrato em OpenAPI. O frontend usa tipos derivados desse contrato e um intermediário do lado do servidor (BFF) para as chamadas à API. As autorizações temporárias para transferir mídia diretamente com o armazenamento são tratadas nas TD-01 e TD-08. [OpenAPI do backend](technical-decisions-openapi-docs-nestjs.md) · [Configuração do frontend, TD-03](technical-decisions-next-frontend-config-base.md) · [Tipos do contrato OpenAPI](technical-decisions-next-frontend-openapi-typing.md)

---

## TD-01: Protocolo de upload retomável sem transportar os bytes pela API

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance"; "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload".

**Context:** Como retomar um envio de até 10 GB após uma queda de conexão sem ocupar a API nem o BFF durante a transferência? Uma autorização temporária controla o acesso ao objeto. A divisão em partes permite aproveitar os bytes já recebidos. [Upload multipart no S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html)

**Options:**

### Option A: Multipart S3 direto, com autorização temporária por parte

- Ao iniciar, o backend confirma o canal do usuário, cria o vídeo como rascunho e associa uma sessão de upload. Só então entrega autorizações temporárias para partes do objeto; o consumidor envia os bytes diretamente ao MinIO.
- **Pros:** reenvia apenas partes perdidas; usa o protocolo do MinIO; API e BFF não carregam os 10GB.
- **Cons:** consumidor precisa acompanhar partes e retomada; backend precisa controlar sessão, conclusão e abandono. Não confundir multipart S3 com formulário HTTP `multipart/form-data`.

### Option B: Serviço tus separado, com armazenamento final no MinIO

- A API cria o rascunho e autoriza uma sessão; o cliente envia ao serviço tus, que mantém o progresso e grava no S3 compatível. [tus](https://tus.io/protocols/resumable-upload) e [tusd](https://tus.github.io/tusd/).
- **Pros:** protocolo dedicado a retomada, disponível em diferentes clientes; API fica fora do caminho dos bytes.
- **Cons:** mais um serviço para operar e autenticar; o serviço de upload recebe todo o tráfego e precisa integrar sua conclusão ao vídeo.

**Recommendation:** **Option A** — A API identifica o canal do usuário autenticado e confirma o rascunho antes de autorizar as partes. O cliente envia as partes diretamente ao MinIO e retoma a mesma sessão, com novas autorizações enquanto ela for válida. Só reenvia partes que faltam. Antes de montar o objeto, a API confere a soma dos tamanhos reais das partes selecionadas contra o tamanho esperado e o limite do upload. Depois confere o tamanho do objeto completo e segue a TD-02. Assim, a API controla o envio sem receber os 10 GB.

**Decision:** A (multipart direto ao MinIO, com retomada na mesma sessão).

Em cancelamento ou expiração, a sessão incompleta precisa de limpeza para liberar as partes armazenadas. O planejamento definirá a validade da sessão e das autorizações e como identificar um pedido de criação repetido. [Operações de upload multipart](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html) · [Consulta às partes](https://docs.aws.amazon.com/AmazonS3/latest/API/API_ListParts.html)

---

## TD-02: Confirmação do upload e entrega confiável à fila

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** Como garantir que um vídeo aceito será processado se a API ou o Redis cair entre a conclusão do arquivo e o envio do pedido? A finalização precisa ser repetível tanto pelo cliente quanto pela própria API ao reconciliar sessões pendentes. [Conclusão do multipart](https://docs.aws.amazon.com/AmazonS3/latest/API/API_CompleteMultipartUpload.html) · [Consulta ao objeto](https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadObject.html) · [Padrão transactional outbox](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html)

**Options:**

### Option A: Finalização validada pela API, com pendência durável de processamento

- O consumidor solicita a conclusão; a API valida dono/sessão/partes, conclui multipart no storage e confere o objeto. Registra no banco a aceitação e a intenção de processar; um publicador entrega a intenção à fila com repetição segura.
- **Pros:** controle explícito de autorização, tamanho e idempotência; reusa API e PostgreSQL; fácil explicar e testar.
- **Cons:** é necessário reconciliar upload concluído no storage quando a API cai antes de registrar o resultado. O pedido de finalizar pode ser repetido; uma sessão expirada precisa de tratamento explícito.

### Option B: Notificação do storage aciona a aceitação e o processamento

- Evento de objeto concluído dispara validação do rascunho/sessão e registro durável do trabalho. O consumidor não precisa ser a única fonte do aviso de conclusão.
- **Pros:** detecta término mesmo se o cliente desaparecer depois do upload.
- **Cons:** configuração e receptor adicionais; eventos podem duplicar ou chegar fora de ordem; é preciso filtrar objetos de capa/saída para não gerar ciclos. [Semântica de notificações S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/notification-how-to-event-types-and-destinations.html); comportamento MinIO deve ser validado na revisão escolhida.

**Recommendation:** **Option A** — Depois de conferir o objeto no MinIO, a API aceita o upload, marca o vídeo como processando e registra um único pedido para aquela versão na mesma transação do PostgreSQL. Essa lista de pedidos é a outbox. O publicador retoma entregas pendentes e só as marca como enviadas após confirmação do BullMQ. Se a API cair após a montagem do objeto, reconcilia a sessão pela chave exclusiva e pelo tamanho esperado. Cada tentativa do worker grava sua própria capa. Só a tentativa ainda responsável pela versão pode registrar a referência, os metadados e o estado, preservando resultados válidos em entregas repetidas ou atrasadas.

**Decision:** A (aceitação e pedido na outbox na mesma transação do PostgreSQL, com entrega confirmada pelo BullMQ).

A sessão gravada antes do envio associa canal, vídeo, versão, chave de objeto e tamanho esperado. Na reconciliação, uma nova finalização devolve a aceitação já registrada ou conclui a transação pendente se o objeto conferir. Um objeto ausente ou divergente fica fora da fila. A conferência do tamanho pode usar `HeadObject`, sem ler o vídeo inteiro. O `ETag` de um multipart não serve como MD5 do original.

---

## TD-03: Tecnologia de fila e recuperação de trabalhos

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** Qual fila permite à API enviar um pedido pequeno e ao worker retomar o processamento interrompido? O serviço precisa rodar no Compose e tolerar que o mesmo trabalho seja entregue mais de uma vez.

**Options:**

### Option A: BullMQ com Redis e integração `@nestjs/bullmq`

- O publicador envia pedidos pequenos; worker Node/Nest consome da fila persistida no Redis. Configura tentativas e intervalo crescente; um worker recupera trabalhos cujo consumidor perdeu a trava.
- **Pros:** integração oficial Nest e recursos de jobs próximos da necessidade do projeto; separa a carga da fila da base de domínio.
- **Cons:** acrescenta Redis com volume, persistência AOF e política `noeviction`; banco e fila são dois sistemas, exigindo TD-02. Persistência não equivale a ausência absoluta de perda em qualquer queda.

### Option B: pg-boss com PostgreSQL

- Trabalhos são persistidos em tabelas próprias; consumidores usam a coordenação do PostgreSQL. Biblioteca oferece tentativas, expiração de trabalhos e recuperação após falha do consumidor.
- **Pros:** reutiliza PostgreSQL 17, reduz serviços; pode aproximar estado do vídeo e agendamento de uma mesma transação, se integrado corretamente.
- **Cons:** fila e aplicação disputam recursos e conexões; precisa gerenciar schema/manutenção da fila e integrar ciclo de vida no Nest. Versão consultada é ESM.

### Option C: RabbitMQ com consumidor Node

- Broker entrega uma mensagem e só a libera após a confirmação do worker. Mensagem não confirmada pode voltar à fila se o consumidor cair.
- **Pros:** broker próprio, protocolo de mensageria amplo, roteamento e consumidores em outras linguagens.
- **Cons:** mais configuração para persistência, confirmação do publicador, retry com espera e fila de falhas; mensagens longas exigem revisar timeout de confirmação. Não basta `nack` com requeue sem limite: pode criar repetição imediata infinita.

**Recommendation:** **Option A** — Usar BullMQ com Redis persistente no Compose e a integração `@nestjs/bullmq` no backend. A API registra o pedido na outbox e o publicador o entrega à fila. Se o worker perder a trava após uma queda, o trabalho pode ser retomado. Falhas temporárias admitem novas tentativas limitadas, com espera. Uma falha definitiva ou o esgotamento das tentativas leva o vídeo a erro, respeitando a proteção por versão da TD-02. A equipe assume a operação do Redis para ter esse mecanismo integrado ao NestJS.

**Decision:** A (BullMQ com Redis persistente e integração NestJS).
**Libraries:** @nestjs/bullmq, bullmq

**Revisions:**

- 2026-12-11 — A TD identifica o adaptador do NestJS e a biblioteca da fila para a consulta de compatibilidade.

[Filas no NestJS](https://docs.nestjs.com/techniques/queues) · [Novas tentativas](https://docs.bullmq.io/guide/retrying-failing-jobs) · [Recuperação de trabalhos interrompidos](https://docs.bullmq.io/guide/jobs/stalled) · [Persistência do Redis para BullMQ](https://docs.bullmq.io/guide/going-to-production) · [pg-boss](https://github.com/timgit/pg-boss/blob/master/docs/index.md) · [Filas de trabalho no RabbitMQ](https://www.rabbitmq.com/tutorials/tutorial-two-javascript) · [Confirmações](https://www.rabbitmq.com/docs/publishers) · [Prazo de confirmação](https://www.rabbitmq.com/docs/consumers#acknowledgement-timeout)

---

## TD-04: Leitura do arquivo pelo worker e processamento FFmpeg

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)"; "Geração automática de thumbnail a partir de um frame do vídeo".

**Context:** Como ler um original de até 10 GB para medir sua duração e extrair um quadro? O índice de um MP4 pode estar no fim. A leitura precisa permitir que ffprobe e FFmpeg busquem posições diferentes. [ffprobe](https://ffmpeg.org/ffprobe.html) · [FFmpeg](https://ffmpeg.org/ffmpeg.html)

**Options:**

### Option A: Download para arquivo temporário no worker

- Recebe identificador e geração do upload, consulta a entrada no banco e copia do MinIO para disco com memória limitada. FFprobe e FFmpeg leem esse arquivo com acesso livre a qualquer posição.
- **Pros:** comportamento previsível para arquivos cujo índice fica no fim; menos dependência de rede durante extração; fácil reproduzir uma falha.
- **Cons:** lê todo o original antes de terminar o processamento; precisa de disco por job e espaço adicional se gerar outra versão de vídeo.

### Option B: FFmpeg/ffprobe lendo URL interna com acesso por trechos

- Ferramentas consultam o arquivo remotamente, com URL autorizada de duração adequada ou acesso interno controlado.
- **Pros:** pode reduzir disco e transferência para extração de poucos metadados/um quadro.
- **Cons:** depende de seek HTTP, formato e disponibilidade contínua da rede; expiração de autorização pode interromper jobs longos. Um pipe sequencial simples não substitui uma entrada que permita seek para todo formato.

**Recommendation:** **Option A** — O worker copia o original inteiro do MinIO em blocos para um diretório exclusivo da tentativa. Assim ffprobe pode buscar a duração, os codecs e os metadados em qualquer posição do arquivo, e FFmpeg pode extrair um quadro para a capa com memória limitada. Cada tentativa limpa seu diretório ao terminar. Após uma queda, a coleta remove só diretórios abandonados. A capa é gravada em chave própria e o resultado é confirmado conforme a TD-02. O custo é transferir o arquivo inteiro e reservar espaço por trabalho.

**Decision:** A (cópia temporária em disco por tentativa, com ffprobe e FFmpeg).

Se a transferência falhar ou faltar disco, a tentativa encerra a cópia e limpa seus temporários. O worker obtém acesso ao original usando a identidade do vídeo e da versão. O processamento usa os binários ffprobe e FFmpeg no contêiner. Antes de confirmar o resultado, o worker verifica a duração, a presença de vídeo e os codecs segundo a TD-08. A confirmação do trabalho na fila ocorre depois da gravação dos resultados.

---

## TD-05: Organização de vídeos e capas no MinIO

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** Como localizar os originais de canais que usam o mesmo título e distinguir a capa válida de uma gravada por uma tentativa interrompida? O MinIO armazena os objetos e o PostgreSQL identifica quais pertencem a cada vídeo.

**Options:**

### Option A: Um bucket privado com caminhos por canal, vídeo e versão do upload

- Originais e derivados têm chaves distintas sob os identificadores imutáveis do canal/vídeo/upload. O banco guarda bucket e chaves, não os bytes nem uma URL temporária.
- **Pros:** menos políticas/buckets para operar localmente; vínculo com o canal fica claro e sobrevive a alterações de título/nickname.
- **Cons:** políticas de limpeza e autorização precisam distinguir prefixos e tipos de artefato; nome do prefixo sozinho não oferece autorização.

### Option B: Buckets privados separados para originais e derivados

- O PostgreSQL mantém referências a ambos; separação facilita aplicar políticas distintas a entrada e saída.
- **Pros:** fronteiras de permissão, retenção e operação mais explícitas.
- **Cons:** configuração e bootstrap adicionais; não elimina a necessidade de verificar propriedade e geração no banco.

**Recommendation:** **Option A** — Manter um bucket privado e chaves distintas por canal, vídeo e versão do upload. Isso simplifica a configuração e mantém os originais identificáveis mesmo com títulos iguais. O PostgreSQL liga cada vídeo ao canal, ao original imutável e à capa válida. Cada tentativa grava sua própria capa. A limpeza só remove a imagem depois que a tentativa perdeu o direito de registrar seu resultado e o banco confirmou que a chave está sem referência. A API verifica a permissão antes de emitir acesso temporário. Para fornecer o MinIO local, o Compose usará a imagem pronta `ghcr.io/intikhab49/minio-from-source@sha256:1025a6dd8452e6fe8d3fdf16dbce7c18f8417acd22e5abd7376d8322aee5edab`.

**Decision:** A (um bucket privado com chaves por canal, vídeo, versão e tentativa de processamento).

Por exemplo, dois canais podem enviar um vídeo chamado *Viagem*. Cada original tem sua própria chave. Se a primeira tentativa gravar uma capa e cair, a próxima grava em outra chave e pode confirmar sua referência no banco. A limpeza consulta essa referência e a situação da tentativa antes de remover a primeira capa. Entre contêineres, a aplicação usa o nome do serviço. URLs para o navegador precisam ser assinadas com um endereço alcançável por ele. O CORS do armazenamento precisa permitir as operações do cliente e a leitura do `ETag` da parte. [URLs pré-assinadas no S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html)

---

## TD-06: Ciclo de estados e repetição segura

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload"; "Processamento automático do vídeo após upload (extração de duração e metadados)".

**Context:** Durante uma interrupção do Redis, o vídeo pode estar aceito no banco antes que o worker comece. A API precisa distinguir essa espera da execução com um estado público próprio?

**Options:**

### Option A: Quatro estados de processamento

- `draft` durante upload → `processing` quando a aceitação e o pedido de processamento forem gravados → `ready` após resultado → `error` em falha terminal. `processing` inclui a espera na fila; timestamps/identidade do job distinguem espera e execução internamente.
- **Pros:** mantém o vídeo em processamento durante falhas temporárias e reduz o número de transições públicas.
- **Cons:** consumidor não vê “aguardando” como status separado; monitoramento precisa de dados complementares.

### Option B: Cinco estados, com `queued` separado

- `draft` → `queued` na aceitação durável → `processing` quando o worker assume → `ready`/`error`.
- **Pros:** permite distinguir fila lenta de processamento lento.
- **Cons:** mais transições e condições de recuperação; exige coordenar retomada e trocas de consumidor.

**Recommendation:** **Option A** — Manter quatro estados no PostgreSQL. O rascunho (`draft`) existe até a aceitação do upload. A transação de aceitação e outbox inicia `processing`, que cobre espera pelo Redis ou pelo worker, execução e novas tentativas. Com os artefatos necessários gravados no MinIO, somente a tentativa responsável pela versão pode salvar referência à capa, duração, metadados e `ready` na mesma transação. Ela registra `error` em falha definitiva ou após esgotar as tentativas. Uma entrega atrasada preserva o resultado pronto. A publicação tem ciclo próprio.

**Decision:** A (rascunho, processando, pronto ou erro).

---

## TD-07: Endereço permanente e prevenção de colisões

**Scope:** Backend

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** Como garantir um endereço curto e estável para cada vídeo, inclusive quando dois canais iniciam uploads ao mesmo tempo? A reserva do código precisa resistir à concorrência.

**Options:**

### Option A: Identificador público aleatório curto, separado do ID interno

- Gera token compacto com aleatoriedade criptográfica e reserva com restrição UNIQUE no PostgreSQL; se houver colisão, gera outro antes de aceitar o vídeo.
- **Pros:** atende ao desejo de endereço curto; título e detalhes internos não aparecem na URL.
- **Cons:** exige tratar a disputa/colisão no banco e definir tamanho/alfabeto; aleatoriedade não é permissão de acesso.

### Option B: UUID como identificador da URL

- Reusa ou gera UUID e também aplica unicidade no banco.
- **Pros:** mecanismo conhecido e disponível na stack; menos conceitos para manter.
- **Cons:** endereço maior; não satisfaz tão bem a intenção de URL curta nos Pontos de Atenção do plano.

### Option C: Número sequencial codificado de forma compacta

- Sequência exclusiva do banco vira token de URL, por exemplo em base 62.
- **Pros:** unicidade determinística da sequência, endereço compacto.
- **Cons:** previsibilidade e enumeração fáceis; acopla emissão do identificador à sequência central.

**Recommendation:** **Option A** — Gerar um código curto aleatório separado do ID interno ao criar o rascunho. Uma restrição `UNIQUE` no PostgreSQL reserva o código entre todos os canais. Se dois pedidos sortearem o mesmo código, a API tenta outro para o segundo pedido e preserva o primeiro vídeo. O upload só é autorizado depois da confirmação do rascunho e do código. O endereço permanece válido após mudança de título ou expiração do link do MinIO. A permissão de acesso é verificada separadamente.

**Decision:** A (código curto aleatório com unicidade global garantida pelo PostgreSQL).

[Primitivas criptográficas do Node](https://nodejs.org/download/release/v25.6.0/docs/api/crypto.html)

---

## TD-08: Streaming por trechos e download

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)"; "Download do vídeo pelo usuário".

**Context:** Como começar a assistir, saltar para outro ponto e baixar um vídeo de até 10 GB? A entrega por trechos resolve o transporte. O formato do arquivo também precisa permitir que o navegador leia e decodifique o vídeo.

**Options:**

### Option A: Leitura direta do MinIO por URL temporária e HTTP Range

- API resolve o endereço permanente, verifica acesso e emite URL de leitura. O consumidor pede somente os bytes necessários ao storage; download usa autorização com disposição de anexo.
- **Pros:** API/BFF ficam fora do tráfego volumoso de reprodução; aproveita o desenho C4 e o objeto já armazenado.
- **Cons:** autorização é válida durante a URL emitida; é preciso renovar para novos pedidos após expiração e provar suporte real a Range no MinIO escolhido.

### Option B: Proxy de leitura na API com Range

- API recebe o pedido de trecho, busca esse trecho no storage e encaminha sem carregar o arquivo inteiro na memória.
- **Pros:** permite verificar a autorização a cada pedido e controlar os headers em um único lugar.
- **Cons:** conexões e largura de banda da API ficam ocupadas durante a reprodução/download; exige encaminhar corretamente cancelamento, backpressure, headers e erros.

### Option C: HLS com segmentos e playlist no storage

- Worker prepara segmentos e manifesto; consumidor lê pequenos arquivos, podendo alternar qualidade se existirem variantes.
- **Pros:** caminho para bitrate adaptativo e distribuição especializada de vídeo.
- **Cons:** aumenta processamento, armazenamento e contrato de autorização dos segmentos; download do original continua sendo outra operação. Player de interface permanece fora da fase.

**Recommendation:** **Option A** — Para um vídeo pronto, somente o dono autenticado do canal pode pedir ou renovar um link de reprodução ou download. Quem receber o link pode usá-lo até expirar. O navegador lê por HTTP Range diretamente do MinIO, inclusive ao saltar para outro ponto. Se o link expirar, usa o endereço permanente para obter outro e continuar da mesma posição. O worker aceita MP4 com vídeo H.264 e áudio AAC quando houver áudio. Pode preparar uma cópia com o índice no início para assistir. Se a preparação da cópia falhar, o original aceito pode ser escolhido para assistir se a reprodução realmente começar antes da transferência completa. Um HTTP 206 demonstra apenas a entrega de bytes. Se a cópia for indispensável, o vídeo permanece em `processing` durante as novas tentativas e vai a `error` na falha definitiva ou ao esgotá-las. Somente a tentativa responsável pode confirmar `ready`, na mesma transação que registra a referência ao arquivo reproduzível disponível, a capa válida, a duração e os metadados da versão. Formato incompatível leva a erro com explicação. Se a limitação for do navegador, o vídeo aceito continua pronto e disponível para download. O download entrega sempre o original, byte a byte. Essa política atende à reprodução progressiva sem ocupar a API com o tráfego de mídia.

**Decision:** A (HTTP Range direto do MinIO, MP4/H.264 com AAC ou sem áudio, download do original e links emitidos ou renovados pelo dono autenticado). O original pode substituir a cópia para assistir quando atender à reprodução progressiva. Se a cópia for indispensável, sua disponibilidade é condição para confirmar `ready`.

**Revisions:**

- 2026-12-11 — A escolha do arquivo de reprodução e a transação que confirma o resultado passam a cobrir a falha na preparação da cópia. O download preserva o original.

Para uma faixa válida, espera-se `206 Partial Content` e `Content-Range`. Uma faixa que não alcança nenhum byte do objeto deve produzir `416`. O link de reprodução deve permitir ao cliente escolher a próxima faixa. O de download pode indicar `Content-Disposition: attachment`. [GetObject no S3](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html) · [HTTP Range](https://www.rfc-editor.org/rfc/rfc9110.html#name-range) · [Índice do MP4 no início com FFmpeg](https://ffmpeg.org/ffmpeg-formats.html#mov_002c-mp4_002c-ismv)

---

## TD-09: SDK para o contrato S3 compatível

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** Qual cliente permite à API consultar as partes de um envio iniciado pelo navegador e ao worker ler e gravar objetos? O armazenamento local é o MinIO e o contrato também deve servir ao S3.

**Options:**

### Option A: AWS SDK for JavaScript v3

- Cliente S3 modular com endpoint MinIO e geração de URLs pré-assinadas; APIs explícitas para criar/listar/completar/abortar multipart e consultar objetos.
- **Pros:** linguagem e contrato do S3; pacote oficial AWS, tipos TypeScript e possibilidade de manter a integração ao migrar de endpoint.
- **Cons:** mais comandos/opções explícitos; compatibilidade de detalhes como checksums e assinatura precisa ser comprovada contra MinIO, não presumida.

### Option B: SDK JavaScript MinIO

- Cliente do fornecedor S3 compatível com APIs próprias para objetos, uploads e URLs temporárias.
- **Pros:** ergonomia voltada ao MinIO; alternativa real para Node/TypeScript e S3 compatível.
- **Cons:** interface não é a do SDK AWS; na [referência da versão candidata 8.0.7](https://github.com/minio/minio-js/blob/8.0.7/docs/API.md), `listIncompleteUploads` lista envios incompletos. A listagem das partes individuais de uma sessão, necessária à TD-01, aparece como `protected listParts` no [código dessa versão](https://github.com/minio/minio-js/blob/8.0.7/src/internal/client.ts). Usar esse SDK exigiria resolver essa etapa adicionalmente.

**Recommendation:** **Option A** — Usar o AWS SDK para JavaScript v3 na API e no worker. A API pagina `ListParts` para conferir os números e tamanhos das partes já recebidas e autorizar apenas o que falta. Na finalização, valida as partes antes da montagem e confere o objeto completo. O worker usa o mesmo SDK para ler o original com `GetObject` e gravar a capa com `PutObject`. A API assina os acessos temporários da TD-08. O controle explícito da retomada pelo backend motivou a escolha.

**Decision:** A (AWS SDK para JavaScript v3 na API e no worker).
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

**Revisions:**

- 2026-12-11 — A TD identifica os pacotes responsáveis pelas operações S3 e pelas autorizações temporárias.

O endpoint e as credenciais são configurações do ambiente. O MinIO local pode usar endereçamento por caminho (`forcePathStyle`). O uso futuro do S3 exige conferir região, credenciais, políticas e endereços de acesso. A documentação do SDK consultada via Context7 sustenta a escolha da biblioteca. [ListParts](https://docs.aws.amazon.com/AmazonS3/latest/API/API_ListParts.html) · [Exemplos oficiais do SDK v3](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/javascript_s3_code_examples.html) · [SDK JavaScript do MinIO](https://github.com/minio/minio-js)

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|----------------|--------|
| TD-01 | Cross-layer | Upload retomável | A — multipart S3 direto com URLs temporárias | A — envio direto ao MinIO e retomada na mesma sessão |
| TD-02 | Backend | Conclusão e agendamento confiável | A — API valida e registra intenção durável | A — aceitação e outbox na mesma transação, envio confirmado pelo BullMQ |
| TD-03 | Backend | Fila | A — BullMQ com integração NestJS | A — BullMQ com Redis persistente no Compose |
| TD-04 | Backend | Entrada do worker | A — arquivo temporário em disco | A — cópia integral em disco por tentativa, ffprobe e FFmpeg |
| TD-05 | Backend | Layout de objetos | A — bucket privado com prefixos imutáveis | A — um bucket privado, com chaves por canal, vídeo e versão e capa por tentativa |
| TD-06 | Backend | Estados | A — draft/processing/ready/error | A — quatro estados, com espera e novas tentativas em processing |
| TD-07 | Backend | Endereço único | A — token curto aleatório com UNIQUE e nova tentativa | A — código curto com unicidade global e nova tentativa em caso de colisão |
| TD-08 | Cross-layer | Reprodução/download | A — URL temporária direta com HTTP Range | A — Range no MinIO, MP4/H.264 com AAC ou sem áudio, original para assistir se for comprovadamente progressivo ou cópia disponível quando indispensável, download do original e emissão/renovação pelo dono autenticado |
| TD-09 | Backend | SDK S3 | A — AWS SDK v3 | A — a API consulta as partes para retomar e conferir o upload, e o worker usa o mesmo SDK para ler o original e gravar a capa |

## Servidor MinIO no ambiente local

**Opção 2 confirmada.** O Docker Compose do backend usará a imagem pronta `ghcr.io/intikhab49/minio-from-source@sha256:1025a6dd8452e6fe8d3fdf16dbce7c18f8417acd22e5abd7376d8322aee5edab`, publicada pelo mantenedor independente `intikhab49`. O digest identifica o índice que aponta para as imagens Linux AMD64 e ARM64. Fixá-lo permite repetir a primeira subida com o mesmo artefato por arquitetura, mesmo que a tag seja alterada. [Pacote e digest no GHCR](https://github.com/intikhab49/minio-from-source/pkgs/container/minio-from-source)

A receita do publicador confere a revisão do código oficial antes de compilar. Os metadados consultados para as duas arquiteturas indicam a release `RELEASE.2025-10-15T17-29-55Z` e o commit `9e49d5e7a648f00e26f2246f4dc28e6b07f8c84a`. [Receita de construção](https://github.com/intikhab49/minio-from-source/blob/main/Dockerfile) · [Release oficial do MinIO](https://github.com/minio/minio/releases/tag/RELEASE.2025-10-15T17-29-55Z) · [Revisão do código](https://github.com/minio/minio/commit/9e49d5e7a648f00e26f2246f4dc28e6b07f8c84a)

A alternativa era compilar essa mesma revisão no primeiro build local. Isso daria à equipe controle direto da compilação, ao custo de baixar dependências e reservar tempo e disco em cada ambiente novo. A imagem pronta simplifica a primeira subida. A equipe aceita depender da compilação do mantenedor e da disponibilidade do pacote no registro. O repositório oficial da edição comunitária foi arquivado em 25/04/2026. [Repositório oficial](https://github.com/minio/minio)

## Base técnica e versões candidatas

A base consultada em 09/12/2026 inclui os manifestos e lockfiles dos subprojetos, a configuração TypeScript, o Dockerfile de desenvolvimento e o Compose do backend.

| Componente | Evidência local |
|---|---|
| NestJS common/core | 11.1.16 no lockfile; manifesto `^11.0.1` |
| Integração TypeORM / TypeORM | 11.0.1 / 0.3.28 no lockfile |
| PostgreSQL / driver pg | imagem `postgres:17` / 8.20.0 no lockfile |
| TypeScript | 5.9.3 no lockfile; module/moduleResolution `nodenext` |
| Node | imagem declarada `node:25.6.0-slim`; não é certificação de suporte futuro desse runtime |
| Consumidor futuro, apenas conferência de contrato | Next.js 16.2.6, React 19.2.4 e TypeScript 5.9.3 nos manifestos/lockfile de `next-frontend/`; as opções HTTP não exigem nova biblioteca frontend nesta fase |
| Serviços atuais | API, PostgreSQL e Mailpit; filas, SDK S3 e FFmpeg não estão instalados como dependências desta fase |

Context7 consultado para `/nestjs/bull`, `/taskforcesh/bullmq` e `/aws/aws-sdk-js-v3`. A consulta Nest foi solicitada para major 11 e retornou referências de `@nestjs/bull@11.0.5`. BullMQ e SDK retornaram documentação corrente, incluindo código de branches móveis: não equivalem a versões instaladas nem a um teste de execução.

Metadados oficiais do npm consultados sem instalar pacotes:

| Candidato | Compatibilidade documental observada |
|---|---|
| [`@nestjs/bullmq` 11.0.5](https://registry.npmjs.org/@nestjs/bullmq/11.0.5) + [`bullmq` 5.81.6](https://registry.npmjs.org/bullmq/5.81.6) | adapter aceita Nest 10/11 e BullMQ 3/4/5/6; BullMQ 5 declara Node >=12.22 e inclui ioredis. Candidato conservador para esta base Nest 11 |
| [`@nestjs/bullmq` 12.0.2](https://registry.npmjs.org/@nestjs/bullmq/12.0.2) / [`bullmq` 6.7.13](https://registry.npmjs.org/bullmq/6.7.13) | versões correntes também existem; adapter 12 é ESM. Não copiar `latest` sem avaliar resolução de módulos e integração. BullMQ 6 também oferece backend PostgreSQL; a comparação TD-03/A refere-se explicitamente a Redis |
| [`pg-boss` 12.41.0](https://registry.npmjs.org/pg-boss/12.41.0) | ESM, Node >=22.12; documentação exige PostgreSQL >=13. Node declarado 25.6 e PostgreSQL 17 atendem os mínimos; integração ESM e transação com TypeORM precisam de validação posterior |
| [`@aws-sdk/client-s3`](https://registry.npmjs.org/@aws-sdk/client-s3/3.1187.0) e [`@aws-sdk/s3-request-presigner`](https://registry.npmjs.org/@aws-sdk/s3-request-presigner/3.1187.0) 3.1187.0 | Node >=20; compatíveis documentalmente com o Node declarado; endpoint customizado e path-style documentados no Context7 |
| [`minio` 8.0.7](https://registry.npmjs.org/minio/8.0.7) | SDK JavaScript alternativo, declara Node 16/18/>=20; não é o servidor MinIO |

Na conferência de 11/12/2026, o README retornado pelo Context7 e o manifesto da mesma revisão identificaram o adaptador `@nestjs/bullmq@11.0.5`. BullMQ 5.81.6 e os dois pacotes AWS 3.1187.0 continuam candidatos porque a documentação retornada corresponde a outras revisões. Os requisitos declarados e as verificações restantes estão nas [referências da fase](../phases/phase-03-videos/library-refs.md). A escolha da imagem do servidor MinIO tem seu próprio identificador, registrado acima.

## Parâmetros para o planejamento

- **Upload e acesso.** Definir o limite de 10 GB em bytes, o tamanho das partes, os prazos da sessão e das autorizações, inclusive para leitura, e a limpeza de sessões abandonadas.
- **Processamento.** Dimensionar o disco temporário e a concorrência do worker. Definir limites e intervalos das tentativas, tempos máximos, encerramento dos subprocessos, coleta de temporários abandonados, instante do quadro e resolução da capa. Especificar se haverá reprocessamento explícito após erro e quem poderá solicitá-lo.
- **Persistência e contratos.** Detalhar a migration, as chaves de objetos, o contrato dos pedidos da fila e o motivo de erro que o usuário recebe. Definir comprimento e alfabeto do código curto, limite de tentativas em colisão e caminho da rota permanente.

## Validação com os serviços reais no Docker

A documentação consultada e os metadados do registro sustentam as decisões. A implementação ainda precisa demonstrar os seguintes comportamentos com a API, PostgreSQL, MinIO, Redis e worker no Compose.

- Enviar um vídeo no limite de tamanho sem transportar os bytes pela API. Interromper e retomar a sessão, renovar a autorização, aproveitar as partes confirmadas e conferir o tamanho antes e depois da montagem.
- Repetir a finalização após a montagem do objeto, interromper o Redis antes da entrega e verificar que a outbox preserva o pedido. Interromper o worker e repetir a entrega para conferir que só uma capa e um conjunto de metadados se tornam válidos para a versão. Conferir a limpeza de arquivos abandonados e o estado de erro para um original corrompido ou de formato incompatível.
- Observar no banco o vínculo com o canal e as transições de estado. Simular uma colisão de código durante a criação de dois rascunhos e conferir que ambos recebem endereços distintos.
- Abrir e buscar um trecho no meio do vídeo, conferir `206` e `Content-Range`, renovar o acesso pelo endereço permanente e verificar que outro usuário não pode emitir nem renovar links. Comparar os bytes do download com o original mesmo quando a reprodução usar uma cópia com o índice no início.
- Interromper a preparação da cópia em dois cenários. Com um original aceito e progressivo, observar a decodificação e exibição do primeiro quadro antes do fim da transferência e conferir o objeto selecionado na transação de `ready`. Quando a cópia for indispensável, verificar `processing` nas novas tentativas, `ready` somente após a cópia estar disponível e `error` na falha definitiva ou no esgotamento das tentativas. Em todo download autorizado, comparar os bytes com os do original.
