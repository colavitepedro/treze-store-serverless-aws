# Trezê Store

Vitrine de peças impressas em 3D, feita para o Desafio 1 do bootcamp; o Desafio 2 trouxe a busca por sentido e o atendimento com o Amazon Bedrock. Dá para buscar produtos, montar um carrinho e acompanhar um pedido de demonstração. A loja não cobra, calcula frete nem reserva estoque.

[Loja publicada](https://d348vo2cthi5m5.cloudfront.net/)

## Como a loja funciona

![Arquitetura da Trezê Store: acesso HTTPS, dados do comércio, eventos do pedido, recuperação e operação](diagramas/arquitetura-aws.svg)

[Ampliar o desenho](diagramas/arquitetura-aws.svg) · [Ver a sequência do checkout](diagramas/fluxo-checkout-aws.svg) · [Ver busca e atendimento](diagramas/busca-chat.svg)

O CloudFront entrega a vitrine a partir de um bucket S3 privado e encaminha `/api` e `/api/*` ao API Gateway sem cache. A Lambda Commerce lê o catálogo da tabela `Products`, valida o carrinho e recalcula os preços em centavos. O visitante confere itens, contato e total antes de confirmar.

No checkout, uma transação grava o pedido como `processing` e limpa o carrinho. Se a resposta se perder, o mesmo corpo e a mesma `Idempotency-Key` recuperam o pedido gravado. Se o preço ou a versão do carrinho mudar antes da gravação, a tela pede nova confirmação.

O DynamoDB Streams entrega a inserção à Lambda publicadora. Ela envia `OrderCreated` ao EventBridge, que encaminha o evento ao SQS. A processadora lê o pedido e grava `received` sem repetir a mudança em caso de reentrega. HTTP `201` indica gravação; `received` indica processamento, não pagamento ou entrega.

O visitante pode consultar pedidos por número e e-mail. O histórico e as avaliações usam a sessão do navegador. O [guia da AWS](docs/guia-aws.md) explica a arquitetura e onde procurar falhas.

Na busca, quem digita "presente para quem gosta de planta" chega aos vasos mesmo sem citar o nome de nenhum. A busca por sentido pergunta ao Amazon Bedrock quais trechos do catálogo ficam mais perto da frase; o que bate pelo nome vem primeiro, depois as peças que o Bedrock achou pelo sentido. Sem Bedrock, a busca fica só no texto. O botão **Tirar dúvida** abre um chat que responde com os mesmos dados da base e mostra o link do produto citado. As duas coisas leem os documentos gerados a partir de `public/products.json`, e o chat passa por um guardrail do Bedrock. O caminho da pergunta, o prompt do agente, os limites e o que desligar estão em [docs/assistente.md](docs/assistente.md). O que foi feito para a loja aparecer em buscas com IA está em [docs/geo.md](docs/geo.md).

## Busca, robôs e prévia do link

Cada produto tem página própria, `public/produto-<id>.html`, com nome, preço, disponibilidade e ficha técnica no HTML. Robô que não roda JavaScript lê tudo. A página leva um bloco JSON-LD `Product` com `Offer` ([schema.org](https://schema.org/Product)): nome, descrição, categoria, imagens, marca, preço em BRL, disponibilidade e ficha em `additionalProperty` (impressão 3D, produção sob demanda, prazo de 5 a 7 dias úteis). A disponibilidade é `MadeToOrder`, porque a peça é feita depois do pedido. Sem avaliação real, o JSON-LD não traz nota.

O catálogo fica em `public/products.json`. A cada deploy, a stack copia esse arquivo para a tabela `Products`, e é dela que a API lê os produtos e os preços.

O catálogo também pode receber texto complementar gerado pelo Bedrock: descrição mais longa, usos, palavras-chave e perguntas frequentes de cada peça. `npm run enrich` manda nome, categoria, preço e descrição de quem ainda não tem esses campos, confere a resposta antes de gravar (recusa número que não existe no produto) e regrava o JSON. Precisa de credencial da AWS com acesso ao Bedrock; revise o diff antes do commit. `-- --id <id>` faz um produto só, `-- --todos` refaz todos. Os produtos publicados hoje ainda não têm esses campos: a busca e o chat funcionam sem eles.

As páginas e o `sitemap.xml` saem do mesmo arquivo por `npm run build:pages`, que roda também no `prepare:aws`. Mudou o catálogo? Rode o comando e faça commit dos arquivos gerados; `test/product-pages.test.js` avisa se ficarem velhos. Os cartões da loja apontam para a página própria; `produto.html?id=` continua valendo para links antigos e para avaliar a partir de um pedido.

O [`robots.txt`](public/robots.txt) separa treino de busca:

- **Treino de modelos, bloqueado no site inteiro:** `GPTBot` (OpenAI), `ClaudeBot` (Anthropic), `Google-Extended` (Gemini), `Applebot-Extended` (Apple), `meta-externalagent` (Meta) e `CCBot` (Common Crawl).
- **Busca e respostas com IA, liberadas:** `OAI-SearchBot` e `ChatGPT-User`, `Claude-SearchBot` e `Claude-User`, `PerplexityBot` e `Perplexity-User`, `Meta-WebIndexer`. Googlebot, Bingbot e Applebot seguem a regra geral.
- **Fora do índice para todos:** carrinho, checkout, pedidos e `/api/`.
- **Sitemap:** o `robots.txt` aponta para o `sitemap.xml`, que lista a loja e cada produto.

Um robô que tem grupo próprio ignora o grupo `*`. Por isso os robôs de busca ficam no mesmo grupo do `*`, com as mesmas restrições. Robô novo entra no grupo certo e na lista de `test/seo.test.js`. O `robots.txt` é pedido, não bloqueio: vale para quem respeita. Bloquear `Google-Extended` também tira a loja das respostas do Gemini que citam fontes, sem mexer na Busca do Google.

**Prévia do link.** Todo link mostra cartão com nome da loja, título e imagem: `og:site_name` (Trezê), `og:title`, `og:description`, `og:url`, `og:image` 1200×630 em JPG, `og:locale` e `twitter:card`. Página de produto ainda leva `product:price:amount` e `product:price:currency`.

- As imagens ficam em `public/assets/images/og/` e saem do catálogo por `python3 scripts/gerar_og.py` (Pillow). Entrou produto novo, rode e faça commit.
- São JPG porque WhatsApp, Facebook e LinkedIn não mostram WebP na prévia.
- `og:image` e `og:url` usam o domínio publicado (`SITE_ORIGIN` em `scripts/build-product-pages.mjs`). Domínio novo: troque a constante, rode `npm run build:pages` e o gerador.
- WhatsApp guarda a primeira prévia que viu. Link novo, ou com `?v=2` no fim, força a leitura; o Facebook Sharing Debugger limpa o cache dele.

## Rodar no computador

Use Node.js 22.15+ e npm. Não precisa de conta AWS nem Docker.

```bash
npm ci
npm run dev:aws
```

Abra `http://127.0.0.1:43100`. A prévia usa os mesmos handlers de comércio e eventos, lê arquivos do disco e guarda dados e mensagens em memória. Ela não emula a CDN nem suas invalidações e não é implantada na AWS.

No modo local a busca é só por texto e o chat responde que precisa da loja na AWS. Para mexer na tela do chat, use `TREZE_ASSISTANT=demo npm run dev:aws`: as respostas são prontas, com um aviso no texto, e nada é enviado ao Bedrock.

## Testes e síntese

```bash
npm ci
npm --prefix infra ci
npm run format:check
npm test
npm run prepare:aws
npm --prefix infra test
npm run test:e2e
```

O Playwright usa o Google Chrome instalado. Em Linux, pode usar `npx playwright install chromium` e `PW_CHANNEL=chromium npm run test:e2e`. Para usar o Edge, rode `$env:PW_CHANNEL = 'msedge'` no PowerShell ou `export PW_CHANNEL=msedge` no Bash antes de `npm run test:e2e`. A suíte de aplicação cobre regras, contratos HTTP, JSON-LD, páginas de produto, `sitemap.xml` e `robots.txt`; a de infraestrutura lê o template e o pacote do site; a do navegador percorre checkout, histórico, avaliações e o atendimento no modo de demonstração.

## Implantação e custos

Com a AWS CLI autenticada na conta autorizada e o ambiente CDK preparado:

```bash
npm ci
npm --prefix infra ci
npm run diff -- TrezeCommerceStack -c alertEmail=seu@email
npm run deploy -- -c alertEmail=seu@email
```

A stack fica em `us-east-1`, a mesma da loja já publicada. Para outra região, passe `-c region=...`, mas confira antes se o Nova Lite, o Titan Embeddings V2 e o S3 Vectors existem nela. No `diff`, a stack precisa aparecer como atualização; se aparecer como criação, a conta ou a região estão erradas.

Os modelos do Bedrock (Nova Lite e Titan Text Embeddings V2) são liberados na primeira chamada, sem pedido de acesso no console.

Sem Bedrock na conta, `npm run deploy -- -c assistant=false` sobe a loja só com a busca por texto.

O `npm run deploy` roda o `prepare:aws` antes (pacote das Lambdas, build da infra, `build:pages` das páginas de produto e síntese do template) e chama o `cdk deploy`. A saída `StoreUrl` é a URL da loja. O `BucketDeployment` do CDK copia os arquivos para o S3 e invalida `/*` no CloudFront; antes de dizer que está no ar, veja o evento `DeploySite` no CloudFormation e a invalidação concluída no CloudFront.

O e-mail de `alertEmail` recebe os alarmes do tópico `OperationsAlerts` e os avisos do orçamento mensal, que avisa em 50% e 100% de US$ 10 (mude com `-c budgetUsd=20`). A AWS manda um pedido de confirmação do SNS, que precisa ser aceito antes do primeiro alarme.

O deploy espera a base de conhecimento terminar de indexar o catálogo e falha se a ingestão falhar, então deploy verde já quer dizer chat com catálogo. Depois dele, confira:

```bash
URL=https://SEU-DOMINIO
curl -s $URL/api/health                 # "chat": true
curl -s $URL/llms.txt | head -3
curl -s "$URL/api/search?q=presente%20para%20m%C3%A3e" | head -c 300
```

E faça uma pergunta no chat da loja.

**Cache da vitrine:** até uma hora no CloudFront; o navegador revalida antes de reutilizar. Ao publicar arquivos, o `BucketDeployment` copia para o S3, invalida `/*` e espera a conclusão.

Para 10 mil visitas e 200 pedidos por mês, o cenário da [estimativa](docs/custos/README.md) dá **cerca de US$ 4/mês antes de franquias e impostos**. Com a busca por sentido e o chat, fica perto de US$ 5/mês. Não é uma previsão de fatura.

## Onde está o código

- `public/`: vitrine, catálogo e imagens.
- `src/serverless/`: API, regras de negócio e processamento dos pedidos.
- `src/ai/`: base de conhecimento, busca por sentido, chat e a Lambda que sincroniza o catálogo.
- `infra/`: infraestrutura em CDK.
- `test/` e `e2e/`: testes de aplicação e navegador.

O [guia da AWS](docs/guia-aws.md) explica cada serviço e onde procurar quando algo falha.
