export const SORT_OPTIONS = [
  { value: "relevance", label: "Ordem do catálogo" },
  { value: "price-asc", label: "Menor preço" },
  { value: "price-desc", label: "Maior preço" },
  { value: "name", label: "Nome (A–Z)" },
];

export const PRICE_BANDS = [
  { value: "", label: "Qualquer preço", test: () => true },
  { value: "0-50", label: "Até R$ 50", test: (p) => p.price <= 50 },
  {
    value: "50-100",
    label: "R$ 50 a R$ 100",
    test: (p) => p.price > 50 && p.price <= 100,
  },
  { value: "100-", label: "Acima de R$ 100", test: (p) => p.price > 100 },
];

const byName = (a, b) => a.name.localeCompare(b.name, "pt-BR");

export function filterByPrice(products, band) {
  const faixa = PRICE_BANDS.find((item) => item.value === band);
  if (!faixa || !band) return [...products];
  return products.filter((product) => faixa.test(product));
}

export function activeFilters({ search = "", category = "", price = "" }) {
  const ativos = [];
  if (search.trim())
    ativos.push({ key: "search", label: `Busca: “${search.trim()}”` });
  if (category) ativos.push({ key: "category", label: category });
  const faixa = PRICE_BANDS.find((item) => item.value === price);
  if (faixa?.value) ativos.push({ key: "price", label: faixa.label });
  return ativos;
}

export function sortProducts(products, sort) {
  const list = [...products];
  if (sort === "price-asc") {
    return list.sort((a, b) => a.price - b.price || byName(a, b));
  }
  if (sort === "price-desc") {
    return list.sort((a, b) => b.price - a.price || byName(a, b));
  }
  if (sort === "name") return list.sort(byName);
  return list;
}

// Junta a busca por sentido (Bedrock) com a busca por texto. A ordem do
// Bedrock vem primeiro; depois entram as peças que só bateram pelo texto,
// para que um nome digitado certo nunca suma da lista.
export function mergeSearchResults(textMatches, semanticIds, products) {
  const byId = new Map(products.map((product) => [product.id, product]));
  const merged = [];
  for (const id of semanticIds) {
    const product = byId.get(id);
    if (product && !merged.includes(product)) merged.push(product);
  }
  for (const product of textMatches)
    if (!merged.includes(product)) merged.push(product);
  return merged;
}

export const SEMANTIC_MIN_LENGTH = 3;
export const SEMANTIC_DELAY_MS = 600;

export const searchKey = (text) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
