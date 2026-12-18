export const PRODUCT_REQUIRED_FIELDS = [
  "id",
  "name",
  "description",
  "price",
  "category",
  "image",
  "fallbackImage",
];

export function validateProduct(product, index = 0) {
  const isValid =
    product &&
    PRODUCT_REQUIRED_FIELDS.every(
      (field) => product[field] !== undefined && product[field] !== null,
    );

  if (!isValid) {
    throw new Error(`Produto inválido na posição ${index} do catálogo.`);
  }

  if (typeof product.price !== "number" || product.price < 0) {
    throw new Error(`Preço inválido para o produto ${product.id}.`);
  }

  validateEnrichedFields(product);
  return product;
}

const isText = (value) => typeof value === "string" && value.trim() !== "";

// Campos opcionais preenchidos pelo enriquecimento (scripts/enriquecer-catalogo.mjs).
function validateEnrichedFields(product) {
  const valid =
    (product.details === undefined || isText(product.details)) &&
    (product.uses === undefined ||
      (Array.isArray(product.uses) && product.uses.every(isText))) &&
    (product.tags === undefined ||
      (Array.isArray(product.tags) && product.tags.every(isText))) &&
    (product.faq === undefined ||
      (Array.isArray(product.faq) &&
        product.faq.every(
          (item) => isText(item?.question) && isText(item?.answer),
        )));
  if (!valid)
    throw new Error(`Enriquecimento inválido no produto ${product.id}.`);
}
