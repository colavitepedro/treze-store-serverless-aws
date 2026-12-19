# Busca por sentido e atendimento

A loja tem duas coisas parecidas, mas usadas em momentos diferentes:

- **Busca por sentido**, na barra de busca, quando o cliente digita algo que não é o nome de um produto ("presente para quem gosta de planta").
- **Atendimento**, no botão **Tirar dúvida**, que abre uma conversa no canto da tela.

As duas leem a mesma base de conhecimento: os produtos do catálogo, um documento por produto, e um documento com as regras da loja. A base fica no Amazon Bedrock, com os vetores no S3 Vectors.

![Busca e atendimento: navegador, API, Lambda Commerce, base de conhecimento no Bedrock, guardrail, Nova Lite e a sincronização no deploy](../diagramas/busca-chat.svg)

## O caminho de uma pergunta

1. O `npm run deploy` grava `public/products.json` na tabela `Products` e chama o recurso `Sync`.
2. O recurso `Sync` roda a Lambda `KnowledgeSync`. Ela transforma o catálogo em um arquivo por produto (`produtos/<id>.md`, com o `tipo` e o id nos metadados ao lado) e um por regra da loja (`loja/<regra>.md`), grava no bucket de documentos, apaga o que saiu do catálogo e pede uma ingestão nova ao Bedrock.
3. O Bedrock lê os arquivos, gera os vetores com o Titan V2 (512 dimensões) e guarda no S3 Vectors.
4. Na busca, a API chama o `Retrieve` da base. Na conversa, chama o `RetrieveAndGenerate`, que faz a busca, passa os trechos e a pergunta para o Nova Lite, aplica o guardrail e guarda a conversa.

O recurso `Sync` só roda de novo quando o catálogo ou o endereço da loja mudam. Produto novo publicado sem mudar o catálogo não entra na base.

## Por que não tem agente nem OpenSearch

**Sem Bedrock Agents.** O serviço entrou em modo de manutenção em 30/06/2026 e contas novas não conseguem criar agente. A loja também não precisa de ferramentas além da busca, que é o que o `RetrieveAndGenerate` já faz. Fora isso, o agente cobraria uma segunda chamada ao modelo para decidir o que fazer.

**Sem OpenSearch Serverless.** O índice cobra por hora mesmo sem uma visita. O S3 Vectors cobra por vetor gravado e por consulta; numa loja pequena, a diferença é a dezenas de dólares por mês.

**Sem servidor de vetores próprio.** Nada de container, nada rodando.

## Arquivos

- `src/ai/knowledge.js`: monta os documentos da base a partir do catálogo. É o mesmo módulo que a Lambda de sincronização usa, então o teste e a produção geram o mesmo texto.
- `src/ai/assistant.js`: busca e chat. Recebe o cliente do Bedrock por parâmetro; o teste troca por um falso e não fala com a AWS.
- `src/ai/chat-prompt.js`: o prompt do chat, com os marcadores que o Bedrock troca pelos trechos e pela regra de citação.
- `src/ai/sync-knowledge.js`: a Lambda do recurso `Sync`.
- `src/ai/demo-assistant.js`: chat de mentira para o modo local.
- `infra/lib/store-assistant.ts`: bucket de documentos, índice de vetores, base, fonte de dados, guardrail e as permissões da API.

## Limites do chat

- A pergunta vai até 500 caracteres e a resposta até 400 tokens. Pedido longo, como uma lista de compras inteira, é recusado com uma mensagem clara.
- A conversa é guardada pelo Bedrock, não pela loja. Quando o id vencido é recusado, a API abre outra conversa e responde sem erro para o cliente.
- O chat exige a sessão da loja, como o carrinho: chamada direta sem o cookie recebe 401, e o site cria a sessão antes de enviar.
- Limite de uso: 1 mensagem por segundo, com pico de 4, no API Gateway. Acima disso, a API responde 429 e o site pede para esperar.
- O guardrail bloqueia conteúdo ofensivo, tentativa de mudar as regras e dados de cartão e senha. E-mail, telefone, endereço e CPF saem mascarados da pergunta antes de chegar ao modelo.
- O chat não registra pedido, não consulta pedido e não altera carrinho. Ele só responde. Pedido é assunto do checkout, e a consulta fica na página de pedidos.

## Sem Bedrock na conta

Para subir a loja sem os recursos do Bedrock:

```bash
npm run deploy -- -c assistant=false
```

A loja fica com a busca por texto, e o botão de atendimento some das páginas. Botões e rotas continuam no código, mas a API responde que o chat só funciona com a loja publicada na AWS. Para voltar, faça o deploy sem a opção.

O modo local (`npm run dev:aws`) também não tem Bedrock; ele usa a busca por texto. Para mexer na tela do chat sem AWS, use `TREZE_ASSISTANT=demo npm run dev:aws`: o chat responde com respostas prontas e deixa claro no texto que é demonstração.

## Custos

A conta está em [docs/custos/README.md](custos/README.md). Na prática: a base é cobrada por chamada e por GB de documento, os vetores por uso, e o modelo por token. O guardrail cobra por mil caracteres avaliados e costuma pesar mais que o modelo em perguntas curtas. A opção `-c assistant=false` desliga tudo isso de uma vez.
