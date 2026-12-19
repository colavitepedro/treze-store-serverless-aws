import test from "node:test";
import assert from "node:assert/strict";
import { escapeHtml } from "../public/assets/js/sanitize.js";

test("escapa conteúdo dinâmico antes de inseri-lo em templates HTML", () => {
  assert.equal(
    escapeHtml(`<script>alert("x")</script>`),
    "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;",
  );
});

test("o destaque da home aponta para um produto do catálogo com o preço certo", async () => {
  const { readFile } = await import("node:fs/promises");
  const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
  const html = await read("../public/index.html");
  const products = JSON.parse(await read("../public/products.json"));
  const list = Array.isArray(products) ? products : products.products;
  const [, id] = html.match(
    /class="hero__art" href="\/produto-([a-z-]+)\.html"/,
  );
  const product = list.find((item) => item.id === id);
  assert.ok(product, `produto ${id} fora do catálogo`);
  const price = product.price.toFixed(2).replace(".", ",");
  assert.match(
    html,
    new RegExp(`<strong>${product.name}</strong><span>R\\$ ${price}</span>`),
  );
});
