import test from "node:test";
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateProduct } from "../src/models/product.model.js";

const publicDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../public",
);
const catalog = JSON.parse(
  await readFile(new URL("../public/products.json", import.meta.url), "utf8"),
).map(validateProduct);

test("carrega o catálogo publicado a partir do products.json", async () => {
  const products = catalog;

  assert.ok(Array.isArray(products));
  assert.ok(products.length >= 6);
  assert.ok(
    products.every((product) => product.id && product.name && product.category),
  );
  assert.ok(
    products.every((product) =>
      product.image.startsWith("/assets/images/products/"),
    ),
  );
});

test("garante que as imagens referenciadas pelo catálogo existem", async () => {
  const products = catalog;

  await Promise.all(
    products
      .flatMap((product) => [
        product.image,
        product.imageMedium,
        product.imageSmall,
        product.fallbackImage,
      ])
      .map((assetPath) => access(path.join(publicDir, assetPath))),
  );
});

test("mantém um fallback neutro e consistente para todos os produtos", async () => {
  const products = catalog;

  assert.ok(
    products.every(
      (product) =>
        product.fallbackImage === "/assets/images/produto-fallback.svg",
    ),
  );
});

test("mantém versões responsivas WebP no catálogo", async () => {
  const products = catalog;

  assert.ok(
    products.every(
      (product) =>
        product.image.endsWith("-480.webp") &&
        product.imageMedium.endsWith("-400.webp") &&
        product.imageSmall.endsWith("-320.webp"),
    ),
  );
});
