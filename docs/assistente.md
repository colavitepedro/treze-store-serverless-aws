# Busca semântica e atendimento

A loja tem duas coisas parecidas, mas usadas em momentos diferentes:

- **Busca semântica**, na barra de busca, quando o cliente digita algo que não é o nome de um produto ("presente para quem gosta de planta").
- **Atendimento**, no botão **Tirar dúvida**, que abre uma conversa no canto da tela. Ele não aparece no carrinho nem no checkout, para não cobrir o botão de finalizar.

As duas leem a mesma base de conhecimento: os produtos do catálogo, um documento por produto e um por regra da loja. A base fica no Amazon Bedrock, com os vetores no S3 Vectors.

![Busca e atendimento: navegador, API, Lambda Commerce, base de conhecimento no Bedrock, guardrail, Nova 2 Lite e a sincronização no deploy](../diagramas/busca-chat.svg)

## O caminho de uma pergunta

1. O `npm run deploy` grava `public/products.json` na tabela `Products` e chama o recurso `Sync`.
2. O recurso `Sync` roda a Lambda `KnowledgeSync`. Ela transforma o catálogo em um arquivo por produto (`produtos/<id>.md`, com o `tipo` e o id nos metadados ao lado) e um por regra da loja (`loja/<regra>.md`), grava no bucket de documentos, apaga o que saiu do catálogo, pede uma ingestão nova ao Bedrock e espera ela terminar. Se a ingestão falhar, o deploy falha junto.
3. O Bedrock lê os arquivos, gera os vetores com o Titan V2 (512 dimensões) e guarda no S3 Vectors.
4. Na busca, a API chama o `Retrieve` da base. Na conversa, passa a pergunta pelo guardrail, chama o `Retrieve`, manda catálogo, trechos e histórico para o Nova 2 Lite, roda as ferramentas que ele pedir e passa a resposta pelo guardrail.

O recurso `Sync` roda de novo quando mudam o catálogo, o endereço da loja ou o código da própria sincronização.

## Por que Converse com ferramentas e S3 Vectors

**O agente é a API `Converse` com duas ferramentas.** `buscar_pecas` filtra e conta; `calcular_total` soma. As duas rodam na própria Lambda, com o catálogo que ela já leu. O modelo pode pedir ferramenta até três vezes antes de responder.

A primeira versão usava o `RetrieveAndGenerate`, que busca os trechos e responde em uma chamada só. Ele não aceita ferramentas e o modelo via só 5 peças por vez, então errava soma e esquecia itens nas listas de preço.

Não usei o Bedrock Agents: ele virou Agents Classic e fechou para contas novas em 30/07/2026, e a AWS indica o [AgentCore](https://docs.aws.amazon.com/bedrock/latest/userguide/agents-classic-maintenance-mode.html) no lugar. Para duas funções curtas, a `Converse` resolve sem outro serviço.

**Sem OpenSearch Serverless.** O índice cobra por hora mesmo sem uma visita. O S3 Vectors cobra por vetor gravado e por consulta; numa loja pequena, a diferença é de dezenas de dólares por mês.

## O prompt do agente

O prompt completo, o motivo de cada regra e o que o guardrail bloqueia estão no [README](../README.md#prompt-do-agente).

## Catálogo enriquecido

`npm run enrich` usa a API Converse do Bedrock (Nova Lite, temperatura 0,3) para escrever, para cada produto, uma descrição mais longa, usos, palavras-chave e de 2 a 3 perguntas frequentes. O modelo recebe só nome, categoria, preço e descrição. O prompt está em `src/ai/enrichment.js` e pede a resposta em JSON.

Antes de gravar, o script confere o formato e recusa qualquer número que não esteja no produto, para não publicar uma medida inventada. Também recusa promessa que o cadastro não traz, como garantia, material, frete grátis, resistência à água ou uso em piscina e aquário. Frase genérica ("ideal para", "toque de") e resposta "não informado" também são recusadas. O filtro não pega tudo, então leia os textos antes de publicar. Resposta recusada volta ao modelo com o motivo, em até quatro tentativas; se nenhuma servir, o produto fica como estava. Os campos novos entram no JSON-LD das páginas (palavras-chave e `FAQPage`), no `llms-full.txt` e na base do chat no próximo deploy.

No catálogo publicado, as palavras-chave são as do modelo, com "luminária" somada à Arandela Geodésica. Descrições, usos e perguntas foram reescritos na revisão, porque vieram repetitivos. Rodar `npm run enrich -- --todos` descarta essa revisão.

## Arquivos

- `src/ai/knowledge.js`: monta os documentos da base a partir do catálogo. É o mesmo módulo que a Lambda de sincronização usa, então o teste e a produção geram o mesmo texto.
- `src/ai/assistant.js`: busca e chat. Recebe o cliente do Bedrock por parâmetro; o teste troca por um falso e não fala com a AWS.
- `src/ai/chat-prompt.js`: o prompt do chat e a montagem com o catálogo e os trechos.
- `src/ai/catalog-tools.js`: as ferramentas de filtro e soma.
- `src/ai/answer-check.js`: a conferência de material, pagamento e frete na resposta.
- `src/ai/cheaper.js`: a sugestão de peças mais baratas que as já citadas.
- `src/ai/conversations.js`: leitura e gravação da conversa no DynamoDB.
- `src/ai/sync-knowledge.js`: a Lambda do recurso `Sync`.
- `src/ai/demo-assistant.js`: respostas prontas para o modo local.
- `infra/lib/store-assistant.ts`: bucket de documentos, índice de vetores, base, fonte de dados, guardrail e as permissões da API.

## Limites do chat

- A pergunta vai até 500 caracteres e a resposta até 1.200 tokens. Pedido longo, como uma lista de compras inteira, é recusado com uma mensagem clara.
- As últimas 12 mensagens ficam na tabela `Conversations`, já mascaradas pelo guardrail, e deixam de ser lidas depois de 24 horas sem uso. Só a sessão que abriu a conversa consegue continuá-la; com id vencido ou de outra sessão, a API começa uma nova.
- O modelo e o guardrail podem rodar em `us-east-1`, `us-east-2` ou `us-west-2`. A AWS escolhe a região a cada chamada.
- Se o guardrail falhar, o chat não responde. Se só a busca na base falhar, ele responde pelo catálogo.
- O chat exige a sessão da loja, como o carrinho: chamada direta sem o cookie recebe 401, e o site cria a sessão antes de enviar.
- Limite de uso: 1 mensagem por segundo, com pico de 4, no API Gateway. Acima disso, a API responde 429 e o site pede para esperar.
- O guardrail bloqueia conteúdo ofensivo, tentativa de mudar as regras, conselho médico, jurídico ou financeiro, política partidária e dados de cartão e senha. E-mail, telefone, endereço e CPF saem mascarados da pergunta antes de chegar ao modelo.
- O chat não registra pedido, não consulta pedido e não altera carrinho. Ele só responde. Pedido é assunto do checkout, e a consulta fica na página de pedidos.

## Sem Bedrock na conta

Para subir a loja sem os recursos do Bedrock:

```bash
npm run deploy -- -c assistant=false
```

A loja fica com a busca por texto, e o botão de atendimento some das páginas. Botões e rotas continuam no código, mas a API responde que o chat só funciona com a loja publicada na AWS. Para voltar, faça o deploy sem a opção.

O modo local (`npm run dev:aws`) também não tem Bedrock; ele usa a busca por texto. Para mexer na tela do chat sem AWS, use `TREZE_ASSISTANT=demo npm run dev:aws`: o chat responde com respostas prontas e deixa claro no texto que é demonstração.

## Custos

A conta está em [docs/custos/README.md](custos/README.md). Na prática: a base é cobrada por chamada e por GB de documento, os vetores por uso, e o modelo por token. O modelo pesa mais, porque lê o catálogo em toda pergunta; o guardrail cobra por mil caracteres avaliados. A opção `-c assistant=false` desliga tudo isso de uma vez.
