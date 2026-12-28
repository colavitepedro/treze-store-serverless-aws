import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { SITE_ORIGIN } from "../scripts/build-product-pages.mjs";
import {
  applyProductJsonLd,
  productJsonLd,
} from "../public/assets/js/product-jsonld.js";

const ORIGIN = "https://loja.example";
const catalog = JSON.parse(
  await readFile(new URL("../public/products.json", import.meta.url), "utf8"),
);

test("gera JSON-LD de Product com oferta em BRL a partir do catálogo", () => {
  const product = catalog.find((item) => item.id === "vasos-esculturais");
  const data = productJsonLd(product, ORIGIN);

  assert.equal(data["@context"], "https://schema.org");
  assert.equal(data["@type"], "Product");
  assert.equal(data.sku, "vasos-esculturais");
  assert.equal(data.name, product.name);
  assert.equal(data.description, product.description);
  assert.equal(data.url, `${ORIGIN}/produto-vasos-esculturais.html`);
  assert.equal(data["@id"], `${data.url}#product`);
  assert.deepEqual(data.image, [
    `${ORIGIN}${product.image}`,
    `${ORIGIN}${product.imageMedium}`,
    `${ORIGIN}${product.imageSmall}`,
  ]);
  assert.equal(data.offers.price, "89.90");
  assert.equal(data.offers.priceCurrency, "BRL");
  assert.equal(data.offers.url, data.url);
});

test("todo produto do catálogo gera JSON-LD com URL absoluta e preço válido", () => {
  assert.ok(catalog.length > 0);
  for (const product of catalog) {
    const data = productJsonLd(product, ORIGIN);
    assert.match(data.offers.price, /^\d+\.\d{2}$/);
    for (const image of data.image) assert.ok(image.startsWith(`${ORIGIN}/`));
    assert.ok(data.url.includes(encodeURIComponent(product.id)));
  }
});

test("insere um único bloco ld+json no head e o substitui ao trocar de produto", () => {
  const appended = [];
  const head = {
    querySelector: () => appended[0] ?? null,
    append: (node) => appended.push(node),
  };
  const doc = {
    head,
    createElement: () => ({
      attributes: {},
      setAttribute(name, value) {
        this.attributes[name] = value;
      },
    }),
  };

  applyProductJsonLd(doc, catalog[0], ORIGIN);
  const script = applyProductJsonLd(doc, catalog[1], ORIGIN);

  assert.equal(appended.length, 1);
  assert.equal(script.type, "application/ld+json");
  assert.equal(JSON.parse(script.textContent).sku, catalog[1].id);
});

function robotsGroups(text) {
  const groups = [];
  let current = null;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/#.*/, "").trim();
    if (!line) continue;
    const [field, ...rest] = line.split(":");
    const key = field.trim().toLowerCase();
    const value = rest.join(":").trim();
    if (key === "user-agent") {
      if (!current || current.rules.length) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
    } else {
      current.rules.push(`${key}: ${value}`);
    }
  }
  return groups;
}

function rulesFor(groups, agent) {
  const name = agent.toLowerCase();
  const group =
    groups.find((g) => g.agents.includes(name)) ??
    groups.find((g) => g.agents.includes("*"));
  return group.rules;
}

const robots = robotsGroups(
  await readFile(new URL("../public/robots.txt", import.meta.url), "utf8"),
);
const PRIVATE = [
  "/carrinho.html",
  "/checkout.html",
  "/pedido.html",
  "/pedidos.html",
  "/api/",
];

test("robots.txt bloqueia o site inteiro para crawlers de treino de IA", () => {
  for (const agent of [
    "GPTBot",
    "ClaudeBot",
    "Google-Extended",
    "Applebot-Extended",
    "meta-externalagent",
    "CCBot",
  ]) {
    assert.deepEqual(rulesFor(robots, agent), ["disallow: /"], agent);
  }
});

test("robots.txt libera busca com IA e buscadores, sem as páginas de cliente", () => {
  for (const agent of [
    "OAI-SearchBot",
    "ChatGPT-User",
    "Claude-SearchBot",
    "Claude-User",
    "PerplexityBot",
    "Perplexity-User",
    "Meta-WebIndexer",
    "Googlebot",
    "Bingbot",
  ]) {
    const rules = rulesFor(robots, agent);
    assert.ok(rules.includes("allow: /"), agent);
    assert.ok(!rules.includes("disallow: /"), agent);
    for (const path of PRIVATE)
      assert.ok(rules.includes(`disallow: ${path}`), `${agent} ${path}`);
  }
});

test("toda página tem descrição e prévia do link; home tem canonical", async () => {
  const publicDir = new URL("../public/", import.meta.url);
  const pages = (await readdir(publicDir)).filter((f) => f.endsWith(".html"));
  for (const page of pages) {
    const html = await readFile(new URL(page, publicDir), "utf8");
    for (const tag of [
      'name="description"',
      'property="og:site_name"',
      'property="og:title"',
      'property="og:description"',
      'property="og:url"',
      'property="og:image"',
      'name="twitter:card"',
    ])
      assert.ok(html.includes(tag), `${page} sem ${tag}`);
  }
  const home = await readFile(new URL("index.html", publicDir), "utf8");
  assert.ok(home.includes(`<link rel="canonical" href="${SITE_ORIGIN}/" />`));
});
