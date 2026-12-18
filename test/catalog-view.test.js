import test from "node:test";
import assert from "node:assert/strict";
import {
  activeFilters,
  filterByPrice,
  sortProducts,
  SORT_OPTIONS,
} from "../public/assets/js/catalog-view.js";

const catalogo = [
  { id: "b", name: "Vaso", price: 80 },
  { id: "a", name: "Abajur", price: 150 },
  { id: "c", name: "Bandeja", price: 80 },
  { id: "d", name: "Chaveiro", price: 40 },
];

test("ordena por preço crescente e desempata pelo nome", () => {
  assert.deepEqual(
    sortProducts(catalogo, "price-asc").map((p) => p.id),
    ["d", "c", "b", "a"],
  );
});

test("ordena por preço decrescente", () => {
  assert.deepEqual(
    sortProducts(catalogo, "price-desc").map((p) => p.id),
    ["a", "c", "b", "d"],
  );
});

test("ordena por nome em português", () => {
  assert.deepEqual(
    sortProducts(catalogo, "name").map((p) => p.name),
    ["Abajur", "Bandeja", "Chaveiro", "Vaso"],
  );
});

test("mantém a ordem original e não altera a lista recebida", () => {
  const copia = [...catalogo];
  assert.deepEqual(
    sortProducts(catalogo, "relevance").map((p) => p.id),
    ["b", "a", "c", "d"],
  );
  assert.deepEqual(catalogo, copia);
});

test("expõe as opções de ordenação exibidas na vitrine", () => {
  assert.deepEqual(
    SORT_OPTIONS.map((option) => option.value),
    ["relevance", "price-asc", "price-desc", "name"],
  );
});

test("filtra por faixa de preço incluindo os limites", () => {
  assert.deepEqual(
    filterByPrice(catalogo, "0-50").map((p) => p.id),
    ["d"],
  );
  assert.deepEqual(
    filterByPrice(catalogo, "50-100").map((p) => p.id),
    ["b", "c"],
  );
  assert.deepEqual(
    filterByPrice(catalogo, "100-").map((p) => p.id),
    ["a"],
  );
  assert.equal(filterByPrice(catalogo, "").length, 4);
});

test("descreve os filtros ativos para os chips da vitrine", () => {
  assert.deepEqual(
    activeFilters({
      search: "  vaso ",
      category: "Decoração",
      price: "50-100",
    }),
    [
      { key: "search", label: "Busca: “vaso”" },
      { key: "category", label: "Decoração" },
      { key: "price", label: "R$ 50 a R$ 100" },
    ],
  );
  assert.deepEqual(activeFilters({}), []);
});

test("busca por sentido vem primeiro e não some com o que bateu pelo texto", async () => {
  const { mergeSearchResults, searchKey } =
    await import("../public/assets/js/catalog-view.js");
  const porTexto = [catalogo[0], catalogo[3]];
  const juntos = mergeSearchResults(porTexto, ["c", "x", "b", "c"], catalogo);
  assert.deepEqual(
    juntos.map((p) => p.id),
    ["c", "b", "d"],
  );
  assert.equal(searchKey("  Presente  para MÃE "), "presente para mae");
});
