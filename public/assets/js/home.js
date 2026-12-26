import { productPath } from "./product-jsonld.js";
import { attachImageFallback, fetchCatalog, filterCatalog } from "./catalog.js";
import {
  PRICE_BANDS,
  SEMANTIC_DELAY_MS,
  SEMANTIC_MIN_LENGTH,
  SORT_OPTIONS,
  activeFilters,
  filterByPrice,
  mergeSearchResults,
  searchKey,
  sortProducts,
} from "./catalog-view.js";
import { publicApiRequest } from "./api.js";
import { escapeHtml } from "./sanitize.js";
import { formatCurrency } from "./site.js";

const state = {
  products: [],
  search: "",
  category: "",
  price: "",
  sort: "relevance",

  semantic: null,
};

const semanticCache = new Map();
let semanticTimer;
const grid = document.querySelector("[data-product-grid]");
const count = document.querySelector("[data-result-count]");
const searchInput = document.querySelector("[data-search]");
const categorySelect = document.querySelector("[data-category]");
const priceSelect = document.querySelector("[data-price]");
const sortSelect = document.querySelector("[data-sort]");
const chips = document.querySelector("[data-active-filters]");
const suggestions = document.querySelector("[data-catalog-suggestions]");
const status = document.querySelector("[data-catalog-status]");
const retry = document.querySelector("[data-catalog-retry]");
let loadFailed = false;

function createProductCard(product) {
  const article = document.createElement("article");
  article.className = "product-card";
  article.innerHTML = `
    <a class="product-card__link" href="${productPath(product)}">
      <div class="product-card__media">
        <img src="${escapeHtml(product.image)}" srcset="${escapeHtml(product.imageSmall)} 320w, ${escapeHtml(product.imageMedium)} 400w, ${escapeHtml(product.image)} 480w" sizes="(max-width: 720px) calc((100vw - 46px) / 2), 25vw" alt="${escapeHtml(product.alt)}" loading="lazy" decoding="async" width="480" height="480">
      </div>
      <div class="product-card__body">
        <div>
          <span class="eyebrow">${escapeHtml(product.category)}</span>
          <h3>${escapeHtml(product.name)}</h3>
        </div>
        <strong>${formatCurrency(product.price)}</strong>
      </div>
    </a>`;

  attachImageFallback(article.querySelector("img"), product.fallbackImage);
  return article;
}

function visibleProducts() {
  let found = filterCatalog(state.products, state);
  if (state.semantic && state.semantic.key === searchKey(state.search)) {
    const inCategory = filterCatalog(state.products, {
      category: state.category,
    });
    found = mergeSearchResults(found, state.semantic.ids, inCategory);
  }
  return sortProducts(filterByPrice(found, state.price), state.sort);
}

function scheduleSemanticSearch() {
  clearTimeout(semanticTimer);
  const key = searchKey(state.search);
  if (key.length < SEMANTIC_MIN_LENGTH) {
    state.semantic = null;
    return;
  }
  if (semanticCache.has(key)) {
    state.semantic = { key, ids: semanticCache.get(key) };
    return;
  }
  semanticTimer = setTimeout(async () => {
    try {
      const result = await publicApiRequest(
        `/api/search?q=${encodeURIComponent(key)}`,
      );
      const ids =
        result.mode === "semantica" ? result.products.map((p) => p.id) : [];
      semanticCache.set(key, ids);
      if (searchKey(state.search) !== key) return;
      state.semantic = { key, ids };
      renderKeepingFocus();
    } catch {}
  }, SEMANTIC_DELAY_MS);
}

function clearFilter(key) {
  let control;
  if (key === "search") {
    state.search = "";
    state.semantic = null;
    control = searchInput;
  }
  if (key === "category") {
    state.category = "";
    control = categorySelect;
  }
  if (key === "price") {
    state.price = "";
    control = priceSelect;
  }
  if (control) control.value = "";
  renderProducts();
  control?.focus();
}

function renderChips() {
  if (!chips) return;
  const ativos = activeFilters(state);
  chips.replaceChildren();
  ativos.forEach(({ key, label }) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chip";
    button.dataset.filter = key;
    button.innerHTML = `${escapeHtml(label)} <span aria-hidden="true">×</span>`;
    button.setAttribute("aria-label", `Remover filtro ${label}`);
    button.addEventListener("click", () => clearFilter(key));
    chips.append(button);
  });
  chips.hidden = ativos.length === 0;
}

function renderSuggestions() {
  if (!suggestions) return;
  if (suggestions.childElementCount) {
    suggestions.hidden = false;
    return;
  }
  const categorias = [...new Set(state.products.map((p) => p.category))]
    .sort((a, b) => a.localeCompare(b, "pt-BR"))
    .slice(0, 6);
  if (!categorias.length) {
    suggestions.hidden = true;
    return;
  }
  const titulo = document.createElement("p");
  titulo.textContent = "Tente uma destas categorias:";
  suggestions.append(titulo);
  categorias.forEach((categoria) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chip chip--ghost";
    button.textContent = categoria;
    button.addEventListener("click", () => {
      state.category = categoria;
      state.search = "";
      state.price = "";
      categorySelect.value = categoria;
      searchInput.value = "";
      if (priceSelect) priceSelect.value = "";
      renderProducts();
      categorySelect.focus();
    });
    suggestions.append(button);
  });
  suggestions.hidden = false;
}

function renderProducts() {
  if (loadFailed) return;
  const produtos = visibleProducts();
  grid.replaceChildren();
  produtos.forEach((product) => grid.append(createProductCard(product)));
  count.textContent = produtos.length
    ? `${produtos.length} ${produtos.length === 1 ? "peça encontrada" : "peças encontradas"}`
    : "";
  status.hidden = produtos.length > 0;
  status.textContent =
    "Nenhuma peça com esses filtros. Remova um filtro ou tente outra busca.";
  renderChips();
  if (produtos.length) {
    if (suggestions) suggestions.hidden = true;
  } else {
    renderSuggestions();
  }
}

function renderKeepingFocus() {
  const active = document.activeElement;
  const filter = chips?.contains(active) ? active.dataset.filter : "";
  const href = grid.contains(active) ? active.getAttribute("href") : "";
  const inSuggestions = suggestions?.contains(active);
  renderProducts();
  if (filter) {
    chips.querySelector(`[data-filter="${filter}"]`)?.focus();
  } else if (href) {
    const links = [...grid.querySelectorAll("a")];
    const same = links.find((link) => link.getAttribute("href") === href);
    (same ?? searchInput).focus();
  } else if (inSuggestions && suggestions.hidden) {
    searchInput.focus();
  }
}

function populateCategories() {
  const categories = [
    ...new Set(state.products.map((product) => product.category)),
  ].sort((a, b) => a.localeCompare(b, "pt-BR"));

  categorySelect.replaceChildren();
  const all = document.createElement("option");
  all.value = "";
  all.textContent = "Todas as categorias";
  categorySelect.append(all);
  categories.forEach((category) => {
    const option = document.createElement("option");
    option.value = category;
    option.textContent = category;
    categorySelect.append(option);
  });
}

function populateOptions(select, options, current) {
  if (!select) return;
  select.replaceChildren();
  options.forEach(({ value, label }) => {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    select.append(option);
  });
  select.value = current;
}

async function init() {
  loadFailed = false;
  if (retry) retry.hidden = true;
  try {
    state.products = await fetchCatalog();
    populateCategories();
    populateOptions(priceSelect, PRICE_BANDS, state.price);
    populateOptions(sortSelect, SORT_OPTIONS, state.sort);
    renderProducts();
    document.querySelector("[data-loading]")?.remove();
  } catch (error) {
    loadFailed = true;
    grid.replaceChildren();
    count.textContent = "";
    document.querySelector("[data-loading]")?.remove();
    status.hidden = false;
    status.textContent = error.message;
    if (chips) chips.hidden = true;
    if (suggestions) suggestions.hidden = true;
    if (retry) retry.hidden = false;
  }
}

searchInput.addEventListener("input", (event) => {
  state.search = event.target.value;
  scheduleSemanticSearch();
  renderProducts();
});

categorySelect.addEventListener("change", (event) => {
  state.category = event.target.value;
  renderProducts();
});

priceSelect?.addEventListener("change", (event) => {
  state.price = event.target.value;
  renderProducts();
});

sortSelect?.addEventListener("change", (event) => {
  state.sort = event.target.value;
  renderProducts();
});

document
  .querySelector("[data-clear-filters]")
  ?.addEventListener("click", () => {
    state.search = "";
    state.category = "";
    state.price = "";
    searchInput.value = "";
    categorySelect.value = "";
    if (priceSelect) priceSelect.value = "";
    renderProducts();
  });

retry?.addEventListener("click", () => init());

init();
