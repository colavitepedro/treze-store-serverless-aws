export { filterCatalog as filterProducts } from "../../public/assets/js/catalog.js";

export function getCategories(products) {
  return [...new Set(products.map((product) => product.category))].sort(
    (first, second) => first.localeCompare(second, "pt-BR"),
  );
}
