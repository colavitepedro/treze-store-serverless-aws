import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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
  assert.equal(data.url, `${ORIGIN}/produto.html?id=vasos-esculturais`);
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

test("robots.txt libera a vitrine e bloqueia páginas de cliente e a API", async () => {
  const robots = await readFile(
    new URL("../public/robots.txt", import.meta.url),
    "utf8",
  );
  const lines = robots.trim().split("\n");
  assert.equal(lines[0], "User-agent: *");
  assert.ok(lines.includes("Allow: /"));
  for (const path of [
    "/carrinho.html",
    "/checkout.html",
    "/pedido.html",
    "/pedidos.html",
    "/api/",
  ]) {
    assert.ok(lines.includes(`Disallow: ${path}`), path);
  }
  assert.ok(
    !/produto\.html/.test(lines.filter((l) => l.startsWith("Disallow")).join()),
  );
});
