import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { expectedFiles, SITE_ORIGIN } from "../scripts/build-product-pages.mjs";

const publicDir = new URL("../public/", import.meta.url);
const catalog = JSON.parse(
  await readFile(new URL("products.json", publicDir), "utf8"),
);
const files = await expectedFiles();

function jsonLdBlocks(html) {
  return [
    ...html.matchAll(
      /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g,
    ),
  ].map((block) => JSON.parse(block[1]));
}

function jsonLdOf(html) {
  const products = jsonLdBlocks(html).filter((d) => d["@type"] === "Product");
  assert.equal(products.length, 1);
  return products[0];
}

test("páginas de produto e sitemap estão em dia com o catálogo (rode npm run build:pages)", async () => {
  for (const [name, text] of files) {
    const onDisk = await readFile(new URL(name, publicDir), "utf8").catch(
      () => null,
    );
    assert.equal(onDisk, text, `${name} desatualizado`);
  }
  const pages = (await readdir(publicDir)).filter((n) =>
    /^produto-.+\.html$/.test(n),
  );
  assert.equal(pages.length, catalog.length);
});

test("cada página traz no HTML, sem JavaScript, nome, preço, disponibilidade e ficha técnica", () => {
  for (const product of catalog) {
    const html = files.get(`produto-${product.id}.html`);
    const price = new Intl.NumberFormat("pt-BR", {
      style: "currency",
      currency: "BRL",
    }).format(product.price);
    assert.ok(html.includes(`<h1>${product.name}</h1>`), product.id);
    assert.ok(html.includes(price), `${product.id}: preço em texto`);
    assert.match(html, /Disponível sob encomenda/);
    assert.match(html, /<dt>Fabricação<\/dt><dd>Impressão 3D<\/dd>/);
    assert.match(html, /<dt>Prazo de produção<\/dt><dd>5 a 7 dias úteis<\/dd>/);
    assert.ok(
      html.includes(
        `<link rel="canonical" href="${SITE_ORIGIN}/produto-${product.id}.html" />`,
      ),
    );
    assert.ok(html.includes(`data-product-id="${product.id}"`));
    assert.doesNotMatch(html, /Carregando peça/);
  }
});

test("JSON-LD da página bate com o catálogo: Product + Offer completos e só atributos da ficha", () => {
  for (const product of catalog) {
    const data = jsonLdOf(files.get(`produto-${product.id}.html`));
    assert.equal(data["@type"], "Product");
    assert.equal(data.sku, product.id);
    assert.equal(data.name, product.name);
    assert.equal(data.description, product.description);
    assert.equal(data.url, `${SITE_ORIGIN}/produto-${product.id}.html`);
    assert.equal(data.offers["@type"], "Offer");
    assert.equal(data.offers.price, Number(product.price).toFixed(2));
    assert.equal(data.offers.priceCurrency, "BRL");
    assert.equal(data.offers.availability, "https://schema.org/MadeToOrder");
    assert.deepEqual(
      data.additionalProperty.map((p) => p.name),
      ["Fabricação", "Produção", "Prazo de produção"],
    );
    assert.equal(data.aggregateRating, undefined);
  }
});

test("cada página tem trilha de navegação e só tem FAQ quando o produto tem perguntas", () => {
  for (const product of catalog) {
    const blocks = jsonLdBlocks(files.get(`produto-${product.id}.html`));
    const trail = blocks.find((d) => d["@type"] === "BreadcrumbList");
    assert.deepEqual(
      trail.itemListElement.map((item) => item.name),
      ["Início", product.category, product.name],
    );
    const faq = blocks.find((d) => d["@type"] === "FAQPage");
    assert.equal(Boolean(faq), Boolean(product.faq?.length));
  }
});

test("FAQ do JSON-LD repete as perguntas do produto enriquecido", async () => {
  const { productPageHtml } =
    await import("../scripts/build-product-pages.mjs");
  const template = await readFile(new URL("produto.html", publicDir), "utf8");
  const product = {
    ...catalog[0],
    details: "Texto longo de teste.",
    uses: ["mesa de centro"],
    faq: [{ question: "Vem montado?", answer: "Sim, é uma peça só." }],
  };
  const html = productPageHtml(template, product, catalog);
  const faq = jsonLdBlocks(html).find((d) => d["@type"] === "FAQPage");
  assert.equal(faq.mainEntity[0].name, "Vem montado?");
  assert.equal(faq.mainEntity[0].acceptedAnswer.text, "Sim, é uma peça só.");
  assert.ok(html.includes("Perguntas frequentes"));
  assert.ok(html.includes("mesa de centro"));
});

test("llms.txt lista todos os produtos com link e preço", () => {
  const short = files.get("llms.txt");
  const full = files.get("llms-full.txt");
  assert.ok(short.startsWith("# Trezê\n\n> "));
  for (const product of catalog) {
    const link = `](${SITE_ORIGIN}/produto-${product.id}.html)`;
    assert.ok(short.includes(link), product.id);
    assert.ok(full.includes(link), product.id);
  }
  assert.ok(short.includes("/llms-full.txt"));
});

test("sitemap lista a loja e todas as páginas de produto, com URL absoluta", () => {
  const xml = files.get("sitemap.xml");
  assert.ok(xml.includes(`<loc>${SITE_ORIGIN}/</loc>`));
  for (const product of catalog)
    assert.ok(
      xml.includes(`<loc>${SITE_ORIGIN}/produto-${product.id}.html</loc>`),
    );
});

test("robots.txt aponta o sitemap", async () => {
  const robots = await readFile(new URL("robots.txt", publicDir), "utf8");
  assert.match(
    robots,
    new RegExp(`^Sitemap: ${SITE_ORIGIN}/sitemap.xml$`, "m"),
  );
});

function metaRe(attr, valor) {
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`<meta\\s+${attr}="${esc(attr.split("=")[0])}"?`);
}

function temMeta(html, atributo, valor) {
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `<meta\\s+${atributo}\\s+content="${esc(valor)}"\\s*/>`,
  ).test(html);
}

test("cada página de produto traz metatags de prévia com nome da loja, título do produto e imagem JPG 1200x630", () => {
  for (const product of catalog) {
    const html = files.get(`produto-${product.id}.html`);
    assert.ok(temMeta(html, 'property="og:site_name"', "Trezê"), product.id);
    assert.ok(
      temMeta(html, 'property="og:title"', `${product.name} · Trezê Store`),
      `${product.id}: og:title`,
    );
    assert.ok(
      temMeta(
        html,
        'property="og:image"',
        `${SITE_ORIGIN}/assets/images/og/${product.id}.jpg`,
      ),
      `${product.id}: og:image`,
    );
    assert.ok(temMeta(html, 'property="og:image:type"', "image/jpeg"));
    assert.ok(temMeta(html, 'property="og:image:width"', "1200"));
    assert.ok(temMeta(html, 'property="og:image:height"', "630"));
    assert.ok(
      temMeta(
        html,
        'property="og:url"',
        `${SITE_ORIGIN}/produto-${product.id}.html`,
      ),
    );
    assert.ok(
      temMeta(
        html,
        'property="product:price:amount"',
        Number(product.price).toFixed(2),
      ),
    );
    assert.ok(temMeta(html, 'name="twitter:card"', "summary_large_image"));
    assert.equal(html.match(/og:inicio/g).length, 1);
  }
});

test("imagens de prévia existem em JPG para a loja e para todo produto do catálogo", async () => {
  const { stat } = await import("node:fs/promises");
  for (const id of ["treze", ...catalog.map((p) => p.id)]) {
    const arq = new URL(`assets/images/og/${id}.jpg`, publicDir);
    const info = await stat(arq);
    assert.ok(info.size > 10_000, `${id}.jpg muito pequeno`);
  }
});

test("as páginas fixas da loja têm prévia com o nome Trezê e imagem que existe", async () => {
  for (const nome of [
    "index.html",
    "carrinho.html",
    "checkout.html",
    "pedidos.html",
    "pedido.html",
    "documentacao.html",
    "404.html",
    "produto.html",
  ]) {
    const html = await readFile(new URL(nome, publicDir), "utf8");
    assert.ok(temMeta(html, 'property="og:site_name"', "Trezê"), nome);
    assert.ok(
      temMeta(
        html,
        'property="og:image"',
        `${SITE_ORIGIN}/assets/images/og/treze.jpg`,
      ),
      nome,
    );
    assert.ok(
      temMeta(html, 'name="twitter:card"', "summary_large_image"),
      nome,
    );
  }
});

test("página do produto sugere outras peças da mesma categoria", () => {
  for (const product of catalog) {
    const html = files.get(`produto-${product.id}.html`);
    const related = html.slice(html.indexOf('class="related"'));
    const others = catalog.filter(
      (item) => item.category === product.category && item.id !== product.id,
    );
    const shown = others.filter((item) =>
      related.includes(`href="/produto-${item.id}.html"`),
    );
    assert.equal(shown.length, Math.min(4, others.length), product.id);
    assert.ok(!related.includes(`href="/produto-${product.id}.html"`));
  }
});

test("início só mostra foto de produto dentro do catálogo", async () => {
  const home = await readFile(new URL("index.html", publicDir), "utf8");
  const body = home.slice(home.indexOf("<body"));
  assert.ok(!body.includes("/assets/images/products/"));
});

test("o gerador para se o modelo perder a seção de outras peças", async () => {
  const { productPageHtml } =
    await import("../scripts/build-product-pages.mjs");
  const template = await readFile(new URL("produto.html", publicDir), "utf8");
  assert.throws(
    () =>
      productPageHtml(
        template.replace('class="related"', 'class="outra"'),
        catalog[0],
        catalog,
      ),
    /falta id="related-title"/,
  );
});
