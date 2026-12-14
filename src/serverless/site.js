export const STATIC_MAX_BYTES = 4 * 1024 * 1024;

const pages = new Set([
  "index.html",
  "carrinho.html",
  "checkout.html",
  "documentacao.html",
  "pedido.html",
  "pedidos.html",
  "produto.html",
  "404.html",
  "products.json",
  "robots.txt",
  "sitemap.xml",
]);
const mime = new Map([
  ["html", "text/html; charset=utf-8"],
  ["js", "text/javascript; charset=utf-8"],
  ["css", "text/css; charset=utf-8"],
  ["json", "application/json; charset=utf-8"],
  ["webp", "image/webp"],
  ["svg", "image/svg+xml"],
  ["txt", "text/plain; charset=utf-8"],
  ["xml", "application/xml; charset=utf-8"],
]);

function keyFor(rawPath) {
  let path;
  try {
    path = decodeURIComponent(rawPath);
  } catch {
    return;
  }
  if (path === "/") return "index.html";
  if (!path.startsWith("/")) return;
  const key = path.slice(1);
  if (pages.has(key)) return key;
  if (/^produto-[a-z0-9-]+\.html$/.test(key)) return key;
  if (/^assets\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.(?:css|js|svg|webp)$/.test(key))
    return key;
}

export function createSiteHandler({
  getObject,
  https = true,
  logger = console,
}) {
  const headers = {
    "x-content-type-options": "nosniff",
    "x-frame-options": "SAMEORIGIN",
    "referrer-policy": "no-referrer",
    "content-security-policy":
      "default-src 'self'; base-uri 'self'; connect-src 'self'; font-src 'self' https://fonts.gstatic.com; form-action 'self'; frame-ancestors 'self'; img-src 'self' data:; object-src 'none'; script-src 'self'; style-src 'self' https://fonts.googleapis.com" +
      (https ? "; upgrade-insecure-requests" : ""),
    ...(https ? { "strict-transport-security": "max-age=31536000" } : {}),
  };

  return async (event) => {
    const method = event.requestContext?.http?.method;
    const respond = (statusCode, bytes, type, binary = false, extra = {}) => ({
      statusCode,
      headers: {
        ...headers,
        "content-type": type,
        "cache-control":
          statusCode === 200 ? "public, max-age=300" : "no-store",
        ...extra,
      },
      body: method === "HEAD" ? "" : bytes.toString(binary ? "base64" : "utf8"),
      isBase64Encoded: binary && method !== "HEAD",
    });
    const plain = "text/plain; charset=utf-8";
    if (method !== "GET" && method !== "HEAD")
      return respond(405, Buffer.from("Método não permitido."), plain, false, {
        allow: "GET, HEAD",
      });
    try {
      const key = keyFor(event.rawPath ?? "/");
      const bytes = key ? await getObject(key) : undefined;
      if (bytes) {
        if (bytes.length > STATIC_MAX_BYTES) throw new Error("Asset too large");
        const ext = key.split(".").at(-1);
        return respond(200, bytes, mime.get(ext), ext === "webp");
      }
      const missing = await getObject("404.html");
      return missing && missing.length <= STATIC_MAX_BYTES
        ? respond(404, missing, mime.get("html"))
        : respond(404, Buffer.from("Página não encontrada."), plain);
    } catch {
      logger.error?.({
        code: "SITE_OBJECT_READ_FAILED",
        requestId: event.requestContext?.requestId,
      });
      return respond(502, Buffer.from("Conteúdo indisponível."), plain);
    }
  };
}
