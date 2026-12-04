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
