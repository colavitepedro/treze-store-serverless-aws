import { readFileSync } from "node:fs";

export const produtos = JSON.parse(
  readFileSync(new URL("../public/products.json", import.meta.url), "utf8"),
);

export const total = produtos.length;
export const categorias = [...new Set(produtos.map((p) => p.category))];

export const porCategoria = (categoria) =>
  produtos.filter((p) => p.category === categoria).length;

export const ate = (limite) => produtos.filter((p) => p.price <= limite).length;

export const primeiraSugerida = [...categorias].sort((a, b) =>
  a.localeCompare(b, "pt-BR"),
)[0];
