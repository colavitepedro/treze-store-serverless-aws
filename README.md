# Trezê Store

Vitrine de peças impressas em 3D, feita para o Desafio 1 do bootcamp. Dá para buscar produtos, montar um carrinho e acompanhar um pedido de demonstração. A loja não cobra, calcula frete nem reserva estoque.

[Loja publicada](https://d348vo2cthi5m5.cloudfront.net/) · [Enunciado original (PDF)](docs/enunciado-desafio-1.pdf)

## Como a loja funciona

![Arquitetura da Trezê Store: acesso HTTPS, dados do comércio, eventos do pedido, recuperação e operação](diagramas/arquitetura-aws.svg)

[Ampliar o desenho](diagramas/arquitetura-aws.svg) · [Ver a sequência do checkout](diagramas/fluxo-checkout-aws.svg)

O CloudFront entrega a vitrine a partir de um bucket S3 privado e encaminha `/api` e `/api/*` ao API Gateway sem cache. A Lambda Commerce valida o carrinho e recalcula os preços em centavos. O visitante confere itens, contato e total antes de confirmar.

No checkout, uma transação grava o pedido como `processing` e limpa o carrinho. Se a resposta se perder, o mesmo corpo e a mesma `Idempotency-Key` recuperam o pedido gravado. Se o preço ou a versão do carrinho mudar antes da gravação, a tela pede nova confirmação.

O DynamoDB Streams entrega a inserção à Lambda publicadora. Ela envia `OrderCreated` ao EventBridge, que encaminha o evento ao SQS. A processadora lê o pedido e grava `received` sem repetir a mudança em caso de reentrega. HTTP `201` indica gravação; `received` indica processamento, não pagamento ou entrega.

O visitante pode consultar pedidos por número e e-mail. O histórico e as avaliações usam a sessão do navegador. O [guia da AWS](docs/guia-aws.md) explica a arquitetura e onde procurar falhas.

## Busca e robôs de IA

Cada produto tem uma página estática, `public/produto-<id>.html`, com nome, preço, disponibilidade e ficha técnica já no HTML. Robôs que não executam JavaScript leem tudo sem depender do navegador. A página traz um bloco JSON-LD `Product` com `Offer` ([schema.org](https://schema.org/Product)): nome, descrição, categoria, imagens, marca, preço em BRL, disponibilidade e `additionalProperty` com fabricação (impressão 3D), produção sob demanda e prazo de 5 a 7 dias úteis. A disponibilidade é `MadeToOrder`, porque a peça só é produzida depois do pedido. Não há nota de avaliação no JSON-LD enquanto não houver avaliações reais.

As páginas e o `sitemap.xml` saem do `products.json` por `npm run build:pages`, que também roda dentro de `npm run prepare:aws`. Depois de mudar o catálogo, rode o comando e faça commit dos arquivos gerados; `test/product-pages.test.js` falha se eles ficarem desatualizados. Os cartões da loja apontam para a página estática. `produto.html?id=` continua valendo para links antigos e para a avaliação a partir de um pedido.

O [`robots.txt`](public/robots.txt) separa treino de busca:

- **Treino de modelos, bloqueado no site inteiro:** `GPTBot` (OpenAI), `ClaudeBot` (Anthropic), `Google-Extended` (Gemini), `Applebot-Extended` (Apple), `meta-externalagent` (Meta) e `CCBot` (Common Crawl).
- **Busca e respostas com IA, liberadas:** `OAI-SearchBot` e `ChatGPT-User`, `Claude-SearchBot` e `Claude-User`, `PerplexityBot` e `Perplexity-User`, `Meta-WebIndexer`. Googlebot, Bingbot e Applebot seguem a regra geral.
- **Fora do índice para todos:** carrinho, checkout, pedidos e `/api/`.
- **Sitemap:** o `robots.txt` aponta para o `sitemap.xml`, que lista a loja e cada página de produto.

Um robô que tem grupo próprio ignora o grupo `*`. Por isso os robôs de busca dividem o mesmo grupo do `*`, com as mesmas restrições. Ao incluir um robô novo, coloque-o no grupo certo e na lista de `test/seo.test.js`. O `robots.txt` é um pedido, não um bloqueio: só vale para quem o respeita. Bloquear `Google-Extended` também tira a loja das respostas do Gemini que citam fontes, sem afetar a Busca do Google.

## Rodar no computador

Use Node.js 22.15+ e npm. Não precisa de conta AWS nem Docker.

```bash
npm ci
npm run dev:aws
```

Abra `http://127.0.0.1:43100`. A prévia usa os mesmos handlers de comércio e eventos, lê arquivos do disco e guarda dados e mensagens em memória. Ela não emula a CDN nem suas invalidações e não é implantada na AWS.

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

O Playwright usa o Google Chrome instalado. Em Linux, pode usar `npx playwright install chromium` e `PW_CHANNEL=chromium npm run test:e2e`. Para usar o Edge, rode `$env:PW_CHANNEL = 'msedge'` no PowerShell ou `export PW_CHANNEL=msedge` no Bash antes de `npm run test:e2e`. A suíte de aplicação cobre regras, contratos HTTP, JSON-LD, páginas de produto, `sitemap.xml` e `robots.txt`; a de infraestrutura lê o template e o pacote do site; a do navegador percorre checkout, histórico e avaliações.

## Implantação e custos

Com a AWS CLI autenticada na conta autorizada e o ambiente CDK preparado, rode `npm run prepare:aws` e `npm run diff -- TrezeCommerceStack`. Revise as mudanças antes de executar `npm run deploy`. A saída `StoreUrl` é a URL da loja.

Os alarmes publicam no tópico `OperationsAlerts`. Para receber os avisos, informe um e-mail no deploy com `-c alertEmail=seu@email`; a AWS envia um pedido de confirmação que precisa ser aceito antes do primeiro alerta.

**Cache da vitrine:** até uma hora no CloudFront; o navegador revalida antes de reutilizar. Ao publicar arquivos, o `BucketDeployment` copia para o S3, invalida `/*` e espera a conclusão. O roteiro mostra como acompanhar a invalidação automática e invalidar um arquivo manualmente, sem confundir a CDN com o cache do navegador.

Para 10 mil visitas e 200 pedidos por mês, o cenário da [estimativa](docs/custos/README.md) dá **cerca de US$ 4/mês antes de franquias e impostos**. Não é uma previsão de fatura.

## Onde está o código

- `public/`: vitrine, catálogo e imagens.
- `src/serverless/`: API, regras de negócio e processamento dos pedidos.
- `infra/`: infraestrutura em CDK.
- `test/` e `e2e/`: testes de aplicação e navegador.

[Guia da AWS em PDF](docs/guia-aws.pdf)
