import {
  listOrders,
  listReviews,
  lookupOrder,
  submitReview,
} from "./customer.js";
import { CommerceService } from "./commerce.js";
import {
  CommerceError,
  issueSession,
  getOwnerId,
  assertMutationAllowed,
} from "./security.js";
import { filterProducts } from "../services/product.service.js";
import { validateProduct } from "../models/product.model.js";
import {
  DEFAULT_CATALOG_TTL_SECONDS,
  catalogTtlSeconds,
  createDynamoCatalogLoader,
} from "./catalog-store.js";
import {
  createAssistantFromEnv,
  createOfflineAssistant,
} from "../ai/assistant.js";

const response = (statusCode, data, extra = {}) => ({
  statusCode,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
  },
  body: JSON.stringify(data),
  ...extra,
});
function parseBody(event) {
  if (!event.body) return {};
  const decoded = Buffer.from(
    event.body,
    event.isBase64Encoded ? "base64" : "utf8",
  );
  if (decoded.length > 100 * 1024)
    throw new CommerceError(
      "Corpo da requisição muito grande.",
      413,
      "BODY_TOO_LARGE",
    );
  try {
    const result = JSON.parse(decoded.toString("utf8"));
    if (!result || typeof result !== "object" || Array.isArray(result))
      throw new Error();
    return result;
  } catch {
    throw new CommerceError("JSON inválido.", 400, "INVALID_JSON");
  }
}

export function createHttpHandler({
  store,
  catalog,
  secure = true,
  allowedOrigins = [],
  assistant = createOfflineAssistant(),
  mode = "serverless",
  logger = console,
  now = () => new Date(),
}) {
  const products = catalog.map(validateProduct);
  const commerce = new CommerceService({
    store,
    catalog: products,
    now,
  });
  return async function httpHandler(input) {
    const event = {
      ...input,
      headers: Object.fromEntries(
        Object.entries(input.headers ?? {}).map(([key, value]) => [
          key.toLowerCase(),
          value,
        ]),
      ),
    };
    const method = event.requestContext?.http?.method ?? "GET";
    const path = event.rawPath ?? "/";
    const requestId = event.requestContext?.requestId;
    try {
      if (!["GET", "HEAD", "OPTIONS"].includes(method))
        assertMutationAllowed(event, { allowedOrigins });
      const body = parseBody(event);
      if (method === "GET" && path === "/api/health")
        return response(200, {
          data: { status: "ok", mode, chat: assistant.chatEnabled !== false },
        });
      if (method === "GET" && path === "/api/products")
        return response(200, {
          data: filterProducts(products, event.queryStringParameters ?? {}),
        });
      const productMatch = path.match(/^\/api\/products\/([^/]+)$/);
      if (method === "GET" && productMatch) {
        const product = products.find(
          (p) => p.id === decodeURIComponent(productMatch[1]),
        );
        if (!product)
          throw new CommerceError(
            "Produto não encontrado.",
            404,
            "PRODUCT_NOT_FOUND",
          );
        return response(200, { data: product });
      }
      if (method === "GET" && path === "/api/search")
        return response(200, {
          data: await assistant.search(
            products,
            event.queryStringParameters?.q,
          ),
        });
      if (method === "POST" && path === "/api/chat") {
        // O chat exige a sessão da loja, como o carrinho. Isso segura robôs
        // que chamariam o Bedrock sem passar pelo site.
        getOwnerId(event, { secure });
        return response(200, {
          data: await assistant.chat(products, {
            sessionId: body.sessionId,
            message: body.message,
          }),
        });
      }
      if (method === "POST" && path === "/api/session") {
        try {
          getOwnerId(event, { secure });
          return response(200, { data: { authenticated: true } });
        } catch {
          const session = issueSession({ secure });
          return response(
            200,
            { data: { authenticated: true } },
            { cookies: [session.cookie] },
          );
        }
      }
      const reviews = path.match(/^\/api\/products\/([^/]+)\/reviews$/);
      const cursor = event.queryStringParameters?.cursor;
      if (reviews && ["GET", "POST"].includes(method)) {
        const productId = decodeURIComponent(reviews[1]);
        if (!products.some((product) => product.id === productId))
          throw new CommerceError(
            "Produto não encontrado.",
            404,
            "PRODUCT_NOT_FOUND",
          );
        if (method === "GET")
          return response(200, {
            data: await listReviews(store, productId, cursor),
          });
        const ownerId = getOwnerId(event, { secure });
        const { created, review } = await submitReview(
          store,
          ownerId,
          productId,
          body,
          now,
        );
        return response(created ? 201 : 200, { data: review });
      }
      const cart = path.match(
        /^\/api\/carts\/([^/]+)(?:\/items(?:\/([^/]+))?)?$/,
      );
      if (method === "POST" && path === "/api/orders/lookup")
        return response(200, { data: await lookupOrder(store, body) });
      const order = path.match(/^\/api\/orders\/([^/]+)$/);
      if (!cart && !order && !["/api/carts", "/api/orders"].includes(path)) {
        throw new CommerceError("Rota não encontrada.", 404, "ROUTE_NOT_FOUND");
      }
      const ownerId = getOwnerId(event, { secure });
      if (method === "POST" && path === "/api/carts")
        return response(201, { data: await commerce.createCart(ownerId) });
      if (method === "GET" && path === "/api/orders")
        return response(200, {
          data: await listOrders(store, ownerId, cursor),
        });
      if (method === "POST" && path === "/api/orders") {
        const result = await commerce.checkout(
          ownerId,
          event.headers["idempotency-key"],
          body,
          requestId,
        );
        return response(result.created ? 201 : 200, { data: result.order });
      }
      if (method === "GET" && order)
        return response(200, {
          data: await commerce.getOrder(ownerId, decodeURIComponent(order[1])),
        });
      if (cart) {
        const id = decodeURIComponent(cart[1]);
        const productId = cart[2]
          ? decodeURIComponent(cart[2])
          : body.productId;
        const isItems = path.includes("/items");
        if (method === "GET" && !isItems)
          return response(200, { data: await commerce.getCart(ownerId, id) });
        let operation;
        if (method === "POST" && isItems && !cart[2]) operation = "add";
        if (method === "PATCH" && cart[2]) operation = "update";
        if (method === "DELETE")
          operation = cart[2] ? "remove" : !isItems ? "clear" : undefined;
        if (operation)
          return response(operation === "add" ? 201 : 200, {
            data: await commerce.mutateCart(
              ownerId,
              id,
              operation,
              productId,
              body.quantity ?? (operation === "add" ? 1 : undefined),
            ),
          });
      }
      throw new CommerceError("Rota não encontrada.", 404, "ROUTE_NOT_FOUND");
    } catch (error) {
      const status =
        error instanceof URIError ? 400 : (error.statusCode ?? 500);
      if (status >= 500) logger.error?.({ code: "API_FAILURE", requestId });
      return response(status, {
        error:
          status >= 500
            ? "Não foi possível concluir a operação."
            : error instanceof URIError
              ? "Identificador inválido."
              : error.message,
        code:
          status >= 500 ? "INTERNAL_ERROR" : (error.code ?? "INVALID_REQUEST"),
      });
    }
  };
}

export function createCatalogRuntime({
  loadCatalog,
  createHandler,
  ttlSeconds = DEFAULT_CATALOG_TTL_SECONDS,
  now = Date.now,
  logger = console,
}) {
  let current;
  let pending;
  return async function currentHandler() {
    if (current && now() - current.loadedAt < ttlSeconds * 1000)
      return current.handler;
    pending ??= (async () => {
      const catalog = await loadCatalog();
      return { handler: createHandler(catalog), loadedAt: now() };
    })().finally(() => {
      pending = undefined;
    });
    try {
      current = await pending;
    } catch (error) {
      if (!current) throw error;
      // Mantém o último catálogo válido e tenta de novo no próximo intervalo.
      current = { ...current, loadedAt: now() };
      logger.error?.({ code: "CATALOG_REFRESH_FAILED", error: error.name });
    }
    return current.handler;
  };
}

let runtime;
export async function handler(event) {
  try {
    runtime ??= await (async () => {
      const { createDocumentClient, createDynamoStore } =
        await import("./dynamodb-store.js");
      const client = createDocumentClient();
      const store = createDynamoStore({ client });
      const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? "")
        .split(",")
        .filter(Boolean);
      const assistant = await createAssistantFromEnv();
      return createCatalogRuntime({
        loadCatalog: await createDynamoCatalogLoader({ client }),
        ttlSeconds: catalogTtlSeconds(process.env.CATALOG_CACHE_TTL_SECONDS),
        createHandler: (catalog) =>
          createHttpHandler({
            store,
            catalog,
            secure: true,
            allowedOrigins,
            assistant,
          }),
      });
    })();
    return await (
      await runtime()
    )(event);
  } catch {
    console.error({
      code: "RUNTIME_INITIALIZATION_FAILED",
      requestId: event.requestContext?.requestId,
    });
    return response(500, {
      error: "Serviço indisponível.",
      code: "INTERNAL_ERROR",
    });
  }
}
