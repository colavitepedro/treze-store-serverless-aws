import assert from "node:assert/strict";
import test from "node:test";
import { createSiteHandler, STATIC_MAX_BYTES } from "../src/serverless/site.js";

const html = Buffer.from("<!doctype html><title>Trezê</title>");
const image = Buffer.from([0, 255, 128]);
const request = (rawPath, method = "GET") => ({
  rawPath,
  requestContext: { http: { method } },
});

function fixture() {
  const reads = [];
  const handler = createSiteHandler({
    async getObject(key) {
      reads.push(key);
      if (key === "index.html" || key === "404.html") return html;
      if (key === "assets/images/demo.webp") return image;
      if (key === "documentacao.html")
        return Buffer.alloc(STATIC_MAX_BYTES + 1);
      if (key === "produto.html") throw new Error("unexpected storage error");
    },
    logger: { error() {} },
  });
  return { handler, reads };
}

test("serve a home e arquivos binários com MIME, base64, CSP e cache curto", async () => {
  const { handler, reads } = fixture();
  const home = await handler(request("/"));
  assert.equal(home.statusCode, 200);
  assert.equal(home.body, html.toString());
  assert.match(home.headers["content-security-policy"], /connect-src 'self'/);
  assert.match(home.headers["cache-control"], /max-age=300/);
  const asset = await handler(request("/assets/images/demo.webp"));
  assert.equal(asset.headers["content-type"], "image/webp");
  assert.equal(asset.isBase64Encoded, true);
  assert.deepEqual(Buffer.from(asset.body, "base64"), image);
  assert.deepEqual(reads, ["index.html", "assets/images/demo.webp"]);
});

test("HEAD não envia corpo, rotas ausentes dão 404 e métodos de escrita ficam fora da Lambda do site", async () => {
  const { handler, reads } = fixture();
  assert.equal((await handler(request("/", "HEAD"))).body, "");
  assert.equal((await handler(request("/pedido.html"))).statusCode, 404);
  assert.equal((await handler(request("/", "POST"))).statusCode, 405);
  assert.equal((await handler(request("/api/orders"))).statusCode, 404);
  assert.equal(
    (await handler(request("/assets/%2e%2e/privado.json"))).statusCode,
    404,
  );
  assert.ok(
    reads.every((key) => !key.includes("privado") && !key.startsWith("api/")),
  );
});

test("não vaza erros internos e bloqueia objetos grandes demais para resposta proxy", async () => {
  const { handler } = fixture();
  assert.equal((await handler(request("/documentacao.html"))).statusCode, 502);
  const failure = await handler(request("/produto.html"));
  assert.equal(failure.statusCode, 502);
  assert.doesNotMatch(failure.body, /unexpected storage error/);
});

test("serve robots.txt como texto puro", async () => {
  const robots = Buffer.from("User-agent: *\nAllow: /\n");
  const handler = createSiteHandler({
    async getObject(key) {
      if (key === "robots.txt") return robots;
    },
    logger: { error() {} },
  });
  const response = await handler(request("/robots.txt"));
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["content-type"], "text/plain; charset=utf-8");
  assert.equal(response.body, robots.toString());
});

test("serve as páginas estáticas de produto e o sitemap, sem abrir outros nomes", async () => {
  const reads = [];
  const handler = createSiteHandler({
    async getObject(key) {
      reads.push(key);
      if (key === "produto-vasos-esculturais.html") return html;
      if (key === "sitemap.xml") return Buffer.from("<urlset/>");
      if (key === "404.html") return html;
    },
    logger: { error() {} },
  });
  const page = await handler(request("/produto-vasos-esculturais.html"));
  assert.equal(page.statusCode, 200);
  assert.equal(page.headers["content-type"], "text/html; charset=utf-8");
  const sitemap = await handler(request("/sitemap.xml"));
  assert.equal(
    sitemap.headers["content-type"],
    "application/xml; charset=utf-8",
  );
  for (const path of [
    "/produto-../404.html",
    "/produto-A.html",
    "/produto-x.htm",
  ]) {
    assert.equal((await handler(request(path))).statusCode, 404, path);
  }
  assert.ok(!reads.some((k) => k.includes("..")));
});
