import { validateProduct } from "../models/product.model.js";

export const DEFAULT_CATALOG_TTL_SECONDS = 60;

export function catalogTtlSeconds(value) {
  const ttl = Number(value);
  return value !== undefined && value !== "" && Number.isFinite(ttl) && ttl >= 0
    ? ttl
    : DEFAULT_CATALOG_TTL_SECONDS;
}

export function validateCatalog(catalog) {
  if (!Array.isArray(catalog) || catalog.length === 0)
    throw new Error("Catálogo vazio ou inválido.");
  const ids = new Set();
  for (const [index, product] of catalog.entries()) {
    validateProduct(product, index);
    if (!/^[a-z0-9-]+$/.test(product.id))
      throw new Error(`Identificador inválido: ${product.id}`);
    if (ids.has(product.id))
      throw new Error(`Identificador repetido: ${product.id}`);
    ids.add(product.id);
    if (
      !Number.isFinite(product.price) ||
      !Number.isSafeInteger(Math.round(product.price * 100))
    )
      throw new Error(`Preço inválido: ${product.id}`);
  }
  return catalog;
}

export function toCatalogItems(catalog) {
  return validateCatalog(catalog).map((product, sortOrder) => ({
    ...product,
    sortOrder,
  }));
}

export function fromCatalogItems(items) {
  return validateCatalog(
    [...items]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map(({ sortOrder: _sortOrder, ...product }) => product),
  );
}

export async function scanCatalog({ client, tableName, ScanCommand }) {
  if (!tableName) throw new Error("PRODUCTS_TABLE não configurada.");
  const items = [];
  let ExclusiveStartKey;
  do {
    const page = await client.send(
      new ScanCommand({ TableName: tableName, ExclusiveStartKey }),
    );
    items.push(...(page.Items ?? []));
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return fromCatalogItems(items);
}

export async function createDynamoCatalogLoader({
  client,
  tableName = process.env.PRODUCTS_TABLE,
}) {
  const { ScanCommand } = await import("@aws-sdk/lib-dynamodb");
  return () => scanCatalog({ client, tableName, ScanCommand });
}
