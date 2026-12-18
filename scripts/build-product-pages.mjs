// Gera, a partir de public/products.json:
//   public/produto-<id>.html  página de cada produto com conteúdo e JSON-LD no HTML
//   public/sitemap.xml        lista da loja e das páginas de produto
//   public/llms.txt           resumo da loja para assistentes de IA
//   public/llms-full.txt      o mesmo, com todos os detalhes de cada produto
// Rodar depois de mudar o catálogo:  npm run build:pages
// O teste test/product-pages.test.js falha se os arquivos estiverem desatualizados.
import { readFile, writeFile, readdir, unlink } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  breadcrumbJsonLd,
  faqJsonLd,
  productJsonLd,
  productPath,
} from "../public/assets/js/product-jsonld.js";
import { productDetailHtml } from "../public/assets/js/product-view.js";
import { escapeHtml } from "../public/assets/js/sanitize.js";

/** Domínio publicado da loja (CloudFront). JSON-LD e sitemap usam URL absoluta. */
export const SITE_ORIGIN = "https://d348vo2cthi5m5.cloudfront.net";

const publicDir = new URL("../public/", import.meta.url);

function absoluteUrl(origin, path) {
  return new URL(path, origin).href;
}

/** JSON dentro de <script>: impede que "</script>" no texto feche o bloco. */
function scriptJson(data) {
  return JSON.stringify(data, null, 2).replace(/</g, "\\u003c");
}

/** Metatags de prévia do produto (WhatsApp, X, LinkedIn, Facebook). Imagem JPG 1200x630. */
export function productOgTags(product, origin = SITE_ORIGIN) {
  const url = absoluteUrl(origin, productPath(product));
  const img = absoluteUrl(
    origin,
    `/assets/images/og/${encodeURIComponent(product.id)}.jpg`,
  );
  const titulo = `${product.name} · Trezê Store`;
  const tags = [
    `<meta property="og:type" content="product" />`,
    `<meta property="og:site_name" content="Trezê" />`,
    `<meta property="og:title" content="${escapeHtml(titulo)}" />`,
    `<meta property="og:description" content="${escapeHtml(product.description)}" />`,
    `<meta property="og:url" content="${escapeHtml(url)}" />`,
    `<meta property="og:image" content="${escapeHtml(img)}" />`,
    `<meta property="og:image:type" content="image/jpeg" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="${escapeHtml(product.alt)}" />`,
    `<meta property="og:locale" content="pt_BR" />`,
    `<meta property="product:price:amount" content="${Number(product.price).toFixed(2)}" />`,
    `<meta property="product:price:currency" content="BRL" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(titulo)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(product.description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(img)}" />`,
  ];
  return `<!-- og:inicio -->\n    ${tags.join("\n    ")}\n    <!-- og:fim -->`;
}

export function productPageHtml(template, product, origin = SITE_ORIGIN) {
  const url = new URL(productPath(product), origin).href;
  const title = `${product.name} | Trezê`;
  const head = [
    `<title>${escapeHtml(title)}</title>`,
    `<link rel="canonical" href="${escapeHtml(url)}" />`,
    `<script type="application/ld+json" data-product-jsonld>\n${scriptJson(productJsonLd(product, origin))}\n    </script>`,
    ...[breadcrumbJsonLd(product, origin), faqJsonLd(product)]
      .filter(Boolean)
      .map(
        (data) =>
          `<script type="application/ld+json">\n${scriptJson(data)}\n    </script>`,
      ),
  ].join("\n    ");

  let html = template
    .replace(/<title>[^<]*<\/title>/, head)
    .replace(
      /<!-- og:inicio -->[\s\S]*?<!-- og:fim -->/,
      productOgTags(product, origin),
    )
    .replace(
      /<meta name="description" content="[^"]*" \/>/,
      `<meta name="description" content="${escapeHtml(product.description)}" />`,
    )
    .replace("<body>", `<body data-product-id="${escapeHtml(product.id)}">`)
    .replace(
      /(<p class="catalog-status" data-product-status role="status")>\s*Carregando peça\.\.\.\s*<\/p>/,
      "$1 hidden></p>",
    )
    .replace(
      /<section class="product-detail" data-product-content><\/section>/,
      `<section class="product-detail" data-product-content data-prerendered="${escapeHtml(product.id)}">${productDetailHtml(product)}\n      </section>`,
    );
  for (const marker of [
    `data-product-id="`,
    "application/ld+json",
    "product-detail__price",
    'property="og:site_name" content="Trezê"',
    "<!-- og:fim -->",
  ]) {
    if (!html.includes(marker))
      throw new Error(`Modelo de produto.html mudou: falta ${marker}`);
  }
  return html;
}

export function sitemapXml(products, origin = SITE_ORIGIN) {
  const urls = [
    new URL("/", origin).href,
    ...products.map((p) => new URL(productPath(p), origin).href),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${escapeHtml(u)}</loc></url>`).join("\n")}
</urlset>
`;
}

const money = (value) => Number(value).toFixed(2).replace(".", ",");

// llms.txt: resumo da loja em Markdown para assistentes de IA (llmstxt.org).
// llms-full.txt: o mesmo, com todos os produtos descritos por completo.
export function llmsTxt(products, origin = SITE_ORIGIN, full = false) {
  const byCategory = new Map();
  for (const product of products) {
    const list = byCategory.get(product.category) ?? [];
    list.push(product);
    byCategory.set(product.category, list);
  }
  const lines = [
    "# Trezê",
    "",
    "> Loja brasileira de peças de decoração e utilidades impressas em 3D. Toda peça é feita sob encomenda, com prazo de produção de 5 a 7 dias úteis. Preços em reais.",
    "",
    "Pagamento, entrega e frete são combinados com a loja depois que o pedido é registrado no site.",
    "",
  ];
  for (const [category, list] of byCategory) {
    lines.push(`## ${category}`, "");
    for (const product of list) {
      const url = new URL(productPath(product), origin).href;
      lines.push(
        `- [${product.name}](${url}): R$ ${money(product.price)}. ${product.description}`,
      );
      if (full) {
        if (product.details) lines.push(`  ${product.details}`);
        if (product.uses?.length)
          lines.push(`  Bom para: ${product.uses.join("; ")}.`);
        for (const item of product.faq ?? [])
          lines.push(`  - ${item.question} ${item.answer}`);
      }
    }
    lines.push("");
  }
  if (!full)
    lines.push(
      "## Optional",
      "",
      `- [Catálogo completo](${new URL("/llms-full.txt", origin).href}): todos os produtos com descrição detalhada e perguntas frequentes`,
      "",
    );
  return lines.join("\n");
}

export async function expectedFiles() {
  const products = JSON.parse(
    await readFile(new URL("products.json", publicDir), "utf8"),
  );
  const template = await readFile(new URL("produto.html", publicDir), "utf8");
  const files = new Map();
  for (const product of products) {
    if (!/^[a-z0-9-]+$/.test(product.id))
      throw new Error(`id inválido para página: ${product.id}`);
    files.set(`produto-${product.id}.html`, productPageHtml(template, product));
  }
  files.set("sitemap.xml", sitemapXml(products));
  files.set("llms.txt", llmsTxt(products));
  files.set("llms-full.txt", llmsTxt(products, SITE_ORIGIN, true));
  return files;
}

async function main() {
  const files = await expectedFiles();
  // remove páginas de produtos que saíram do catálogo
  for (const name of await readdir(publicDir)) {
    if (/^produto-[a-z0-9-]+\.html$/.test(name) && !files.has(name))
      await unlink(new URL(name, publicDir));
  }
  for (const [name, text] of files)
    await writeFile(new URL(name, publicDir), text);
  console.log(`${files.size} arquivos gerados em public/`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
