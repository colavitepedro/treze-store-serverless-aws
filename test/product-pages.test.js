import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { expectedFiles, SITE_ORIGIN } from "../scripts/build-product-pages.mjs";

const publicDir = new URL("../public/", import.meta.url);
const catalog = JSON.parse(
  await readFile(new URL("products.json", publicDir), "utf8"),
);
const files = await expectedFiles();

function jsonLdOf(html) {
  const blocks = [
    ...html.matchAll(
      /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g,
    ),
  ];
  assert.equal(blocks.length, 1);
  return JSON.parse(blocks[0][1]);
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
    assert.equal(data.aggregateRating, undefined); // sem avaliações reais, sem nota
  }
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
