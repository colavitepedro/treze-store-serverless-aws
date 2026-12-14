// Gera, a partir de public/products.json:
//   public/produto-<id>.html  página de cada produto com conteúdo e JSON-LD no HTML
//   public/sitemap.xml        lista da loja e das páginas de produto
// Rodar depois de mudar o catálogo:  npm run build:pages
// O teste test/product-pages.test.js falha se os arquivos estiverem desatualizados.
import { readFile, writeFile, readdir, unlink } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  productJsonLd,
  productPath,
} from "../public/assets/js/product-jsonld.js";
import { productDetailHtml } from "../public/assets/js/product-view.js";
import { escapeHtml } from "../public/assets/js/sanitize.js";

/** Domínio publicado da loja (CloudFront). JSON-LD e sitemap usam URL absoluta. */
export const SITE_ORIGIN = "https://d348vo2cthi5m5.cloudfront.net";

const publicDir = new URL("../public/", import.meta.url);

/** JSON dentro de <script>: impede que "</script>" no texto feche o bloco. */
function scriptJson(data) {
  return JSON.stringify(data, null, 2).replace(/</g, "\\u003c");
}

export function productPageHtml(template, product, origin = SITE_ORIGIN) {
  const url = new URL(productPath(product), origin).href;
  const title = `${product.name} | Trezê`;
  const head = [
    `<title>${escapeHtml(title)}</title>`,
    `<link rel="canonical" href="${escapeHtml(url)}" />`,
    `<script type="application/ld+json" data-product-jsonld>\n${scriptJson(productJsonLd(product, origin))}\n    </script>`,
  ].join("\n    ");

  let html = template
    .replace(/<title>[^<]*<\/title>/, head)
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
