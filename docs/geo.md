# Relatório do workshop de GEO

GEO (Generative Engine Optimization) é cuidar para que a loja apareça, e apareça certa, quando alguém pergunta ao ChatGPT, ao Perplexity ou ao Gemini em vez de buscar no Google. O nome vem do artigo de Aggarwal e outros, [GEO: Generative Engine Optimization](https://arxiv.org/abs/2311.09735) (KDD 2024), que mediu ganho de até 40% de visibilidade nas respostas quando o conteúdo é reescrito com fontes, dados e citações.

## O que mudou na forma de pensar

Na busca comum, o objetivo é ficar no topo da lista. Na busca com IA, o modelo lê várias páginas, monta uma resposta e cita algumas delas. A loja precisa de duas coisas: o robô conseguir ler a página e o texto ser fácil de citar sem erro.

O que levei do workshop para a Trezê:

1. **O robô precisa ler sem JavaScript.** Muitos robôs de IA não executam scripts. Uma página que só mostra o produto depois de chamar a API aparece vazia para eles.
2. **Dados estruturados contam a mesma coisa em formato de máquina.** Nome, preço, moeda e disponibilidade em JSON-LD do [schema.org](https://schema.org/Product) evitam que o modelo deduza preço errado do texto.
3. **Fato concreto vale mais que propaganda.** Preço, prazo de produção e categoria são citáveis. "Peça incrível" não é.
4. **Treino e busca são robôs diferentes.** Dá para recusar que o conteúdo treine modelos e ainda assim aparecer nas respostas com link.
5. **Um resumo para máquinas ajuda.** O [llms.txt](https://llmstxt.org/) é uma proposta de arquivo em Markdown com o que o site tem e onde está.

## O que a loja tem hoje

| Ponto                   | Onde está                                        | Situação                                                                                          |
| ----------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Página própria por peça | `public/produto-<id>.html`                       | 49 páginas com nome, preço e ficha no HTML, sem depender de JavaScript.                           |
| JSON-LD                 | páginas de produto                               | `Product`, `Offer` (BRL, `MadeToOrder`), `Brand` e `BreadcrumbList` nas 49 páginas.               |
| Perguntas frequentes    | `FAQPage` no JSON-LD                             | Entra quando o catálogo for enriquecido com `npm run enrich`. Hoje nenhum produto tem esse campo. |
| Robôs                   | `public/robots.txt`                              | Treino bloqueado (GPTBot, ClaudeBot, Google-Extended, CCBot e outros); busca com IA liberada.     |
| Mapa do site            | `public/sitemap.xml`                             | 50 endereços: a loja e cada produto.                                                              |
| Resumo para modelos     | `public/llms.txt` e `public/llms-full.txt`       | Catálogo por categoria, com preço e link; a versão completa traz a ficha de cada peça.            |
| Prévia do link          | `og:*` e `twitter:card`                          | Título, descrição e imagem 1200×630 em cada página.                                               |
| Testes                  | `test/seo.test.js`, `test/product-pages.test.js` | Quebram se o JSON-LD, o `robots.txt` ou as páginas geradas ficarem diferentes do catálogo.        |

## Como conferir

Com a loja rodando (`npm run dev:aws`) ou depois do deploy, trocando o endereço:

```bash
curl -s http://127.0.0.1:43100/produto-vasos-esculturais.html | grep -A3 'ld+json'
curl -s http://127.0.0.1:43100/robots.txt
curl -s http://127.0.0.1:43100/llms.txt | head
```

Com a loja publicada, o [validador do schema.org](https://validator.schema.org/) lê a página de produto e mostra o que o robô entende dela.

## O que falta

- Rodar `npm run enrich` com acesso ao Bedrock para gerar descrição longa, usos, palavras-chave e perguntas frequentes. É isso que liga o `FAQPage` e deixa o texto mais fácil de citar.
- Medir. GEO não tem painel como o Search Console: a forma prática é perguntar a mesma coisa ao ChatGPT e ao Perplexity de tempos em tempos ("vaso impresso em 3D para presente") e anotar se a Trezê aparece e com qual preço.
- Avaliação real de cliente. Sem ela, o JSON-LD fica sem nota de propósito: nota que não veio de cliente vai contra as regras do Google para dados estruturados.
