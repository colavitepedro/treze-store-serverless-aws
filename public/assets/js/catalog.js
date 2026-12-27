export async function fetchCatalog() {
  const response = await fetch("/products.json");

  if (!response.ok) {
    throw new Error("Não foi possível carregar o catálogo.");
  }

  const products = await response.json();

  if (!Array.isArray(products)) {
    throw new Error("O catálogo retornou um formato inválido.");
  }

  return products;
}

export function normalizeText(value = "") {
  return String(value)
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase("pt-BR")
    .trim();
}

const COMMON_WORDS = new Set(
  "algo alguma algum coisa com como das dos ela ele gosta gostam uma uns para pra peca por que quem quero queria sem ser meu minha".split(
    " ",
  ),
);

function searchWords(text) {
  return normalizeText(text)
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2 && !COMMON_WORDS.has(word))
    .map((word) => (word.length > 4 ? word.replace(/s$/, "") : word));
}

function matchByWords(products, search) {
  const indexed = products.map((product) => ({
    product,
    words: searchWords(
      `${product.name} ${product.category} ${(product.tags ?? []).join(" ")}`,
    ),
  }));
  const weights = searchWords(search).map((word) => ({
    word,
    weight: 1 / indexed.filter(({ words }) => words.includes(word)).length,
  }));
  const scored = indexed.map(({ product, words }) => ({
    product,
    score: weights
      .filter(({ word }) => words.includes(word))
      .reduce((total, { weight }) => total + weight, 0),
  }));
  const best = Math.max(...scored.map(({ score }) => score));
  return scored
    .filter(({ score }) => score > 0 && score >= best / 2)
    .sort((x, y) => y.score - x.score)
    .map(({ product }) => product);
}

export function filterCatalog(products, { search = "", category = "" } = {}) {
  const normalizedSearch = normalizeText(search);
  const normalizedCategory = normalizeText(category);
  const inCategory = products.filter(
    (product) =>
      !normalizedCategory ||
      normalizeText(product.category) === normalizedCategory,
  );
  if (!normalizedSearch) return inCategory;

  const exact = inCategory.filter((product) =>
    normalizeText(
      `${product.name} ${product.description} ${product.category}`,
    ).includes(normalizedSearch),
  );
  return exact.length ? exact : matchByWords(inCategory, search);
}

export function attachImageFallback(image, fallbackImage) {
  if (!image || !fallbackImage) return;

  const useFallback = () => {
    image.removeAttribute("srcset");
    image.removeAttribute("sizes");
    image.src = fallbackImage;
  };

  if (image.complete && image.naturalWidth === 0 && image.currentSrc) {
    useFallback();
    return;
  }
  image.addEventListener("error", useFallback, { once: true });
}
