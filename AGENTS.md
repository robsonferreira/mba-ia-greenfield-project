# StreamTube no Codex

Leia `CLAUDE.md` na raiz para as convenções compartilhadas de arquitetura, Docker, Git, testes, qualidade e consulta ao Context7. Ao trabalhar em `nestjs-project/` ou `next-frontend/`, leia também o `AGENTS.md` e o `CLAUDE.md` daquela pasta, inclusive em sessões iniciadas na raiz.

Antes de planejar ou editar arquivos, consulte os padrões `paths` no frontmatter de `.claude/rules/*.md` (use `rg -n "^  - ['\"]" .claude/rules`). Aplique todas as regras cujos globs correspondem aos caminhos relativos à raiz, inclusive para arquivos novos. Regras sem filtro aplicam-se ao projeto inteiro.

## Workflow

Use as skills locais de `.agents/skills/`. Elas apontam para a fundação compartilhada em `.claude/skills/`, que contém os procedimentos, scripts e templates originais. Se houver uma skill pessoal com o mesmo nome, leia a versão deste repositório. Selecione as skills de referência relevantes em cada tarefa. Inicie etapas de pesquisa, planejamento e execução por solicitação do usuário e respeite suas pausas e pré-condições.

Ao seguir um procedimento compartilhado, use estas convenções do Codex:

- Uma chamada `/nome argumentos` de skill corresponde a `$nome argumentos` no prompt do Codex. Use essa sintaxe também ao comunicar a próxima etapa. `$ARGUMENTS` representa o texto após o nome. Para uma chamada interna à ferramenta Skill, abra o SKILL.md indicado e siga a etapa com os argumentos fornecidos.
- Para Read, Grep, Glob, Bash, Write e Edit, use as ferramentas locais de leitura, busca, shell e edição. Resolva recursos relativos à pasta da skill original. Para WebSearch, use a pesquisa web disponível.
- Para AskUserQuestion, apresente as opções ao usuário e aguarde a resposta. Para TaskCreate e TaskUpdate, acompanhe os SIs no plano da sessão ou em uma lista de etapas e sincronize o arquivo progress.md nos mesmos pontos do procedimento.
- Para Agent ou Task com leitor nomeado, use o perfil de mesmo nome em `.codex/agents/` quando a delegação estiver habilitada e autorizada. Em execução solo, siga o contrato em `.claude/agents/<nome>.md` localmente, com as mesmas entradas, limites de leitura e formato de saída. Para um agente genérico de testes, execute os testes e devolva o diagnóstico no formato pedido pela skill.
- Se um procedimento gerar uma nova skill compartilhada em `.claude/skills/`, exponha também sua pasta em `.agents/skills/` seguindo os links relativos existentes.
- Para Context7 e Postgres, descubra as ferramentas dos servidores `context7` e `postgres`. Para referências ao plugin Figma, use as ferramentas equivalentes do MCP Figma conectado e consulte suas instruções. Uma etapa que exige uma capacidade externa indisponível deve informar qual operação ficou pendente.
