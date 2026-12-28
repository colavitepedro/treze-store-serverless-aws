import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHttpHandler } from "../src/serverless/http.js";
import { createMemoryStore } from "../src/serverless/memory-store.js";
const catalog = JSON.parse(
  await readFile(new URL("../public/products.json", import.meta.url)),
);
const origin = "http://localhost:43100";
function request(method, path, body, cookie, headers = {}) {
  return {
    version: "2.0",
    rawPath: path,
    headers: { origin, "content-type": "application/json", ...headers },
    cookies: cookie ? [cookie] : [],
    requestContext: { http: { method }, requestId: "test-request" },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
}
function setup() {
  return createHttpHandler({
    store: createMemoryStore(),
    catalog,
    secure: false,
    allowedOrigins: [origin],
    mode: "serverless-local",
    logger: { error() {} },
  });
}
const data = (r) => JSON.parse(r.body).data;

test("HTTP API cria sessão, carrinho e pedido com idempotência e isolamento entre visitantes", async () => {
  const handler = setup();
  const session = await handler(request("POST", "/api/session", {}));
  assert.equal(session.statusCode, 200);
  assert.match(session.headers["cache-control"], /no-store/);
  const cookie = session.cookies[0].split(";")[0];
  const cartResult = await handler(request("POST", "/api/carts", {}, cookie));
  assert.equal(cartResult.statusCode, 201);
  const cart = data(cartResult);
  assert.equal(
    (await handler(request("GET", `/api/carts/${cart.id}`))).statusCode,
    401,
  );
  const other = (
    await handler(request("POST", "/api/session", {}))
  ).cookies[0].split(";")[0];
  assert.equal(
    (await handler(request("GET", `/api/carts/${cart.id}`, undefined, other)))
      .statusCode,
    404,
  );
  const added = await handler(
    request(
      "POST",
      `/api/carts/${cart.id}/items`,
      { productId: catalog[0].id, quantity: 2, price: 0.01 },
      cookie,
    ),
  );
  const payload = {
    cartId: cart.id,
    cartVersion: data(added).version,
    customer: {
      name: "Cliente Teste",
      email: "cliente@example.test",
      phone: "11999999999",
    },
  };
  const first = await handler(
    request("POST", "/api/orders", payload, cookie, {
      "idempotency-key": "http-checkout-key-001",
    }),
  );
  assert.equal(first.statusCode, 201);
  assert.equal(data(first).total, 179.8);
  assert.equal(data(first).status, "processing");
  const replay = await handler(
    request("POST", "/api/orders", payload, cookie, {
      "idempotency-key": "http-checkout-key-001",
    }),
  );
  assert.equal(replay.statusCode, 200);
  assert.equal(data(replay).id, data(first).id);
  const read = await handler(
    request("GET", `/api/orders/${data(first).id}`, undefined, cookie),
  );
  assert.equal(data(read).id, data(first).id);
  assert.equal(data(read).ownerId, undefined);
  assert.equal(
    (
      await handler(
        request("GET", `/api/orders/${data(first).id}`, undefined, other),
      )
    ).statusCode,
    404,
  );
});

test("parser HTTP rejeita origem, JSON malformado, corpo excessivo e não vaza erro interno", async () => {
  const handler = setup();
  assert.equal(
    (
      await handler(
        request("POST", "/api/session", {}, undefined, {
          origin: "https://evil.test",
        }),
      )
    ).statusCode,
    403,
  );
  assert.equal(
    (await handler({ ...request("POST", "/api/session", {}), body: "{" }))
      .statusCode,
    400,
  );
  assert.equal(
    (await handler(request("POST", "/api/session", []))).statusCode,
    400,
  );
  assert.equal(
    (
      await handler({
        ...request("POST", "/api/session", {}),
        body: "x".repeat(102401),
      })
    ).statusCode,
    413,
  );
  const health = await handler(request("GET", "/api/health"));
  assert.equal(data(health).chat, false);
  assert.equal(data(health).mode, "serverless-local");
  assert.equal(
    (await handler(request("GET", "/api/no-such-route"))).statusCode,
    404,
  );
  const broken = createHttpHandler({
    store: {
      getCart: async () => {
        throw new Error("secret-internal-value");
      },
    },
    catalog,
    secure: false,
    allowedOrigins: [origin],
    logger: { error() {} },
  });
  const cookie = (
    await handler(request("POST", "/api/session", {}))
  ).cookies[0].split(";")[0];
  const result = await broken(
    request("GET", "/api/carts/cart-id", undefined, cookie),
  );
  assert.equal(result.statusCode, 500);
  assert.doesNotMatch(result.body, /secret-internal-value/);
});

test("HTTP API expõe busca e chat pelo assistente configurado", async () => {
  const calls = [];
  const handler = createHttpHandler({
    store: createMemoryStore(),
    catalog,
    secure: false,
    allowedOrigins: [origin],
    mode: "serverless-local",
    logger: { error() {} },
    assistant: {
      async search(products, query) {
        calls.push(["search", query]);
        return { mode: "semantica", products: products.slice(0, 2) };
      },
      async chat(products, input) {
        calls.push(["chat", input]);
        return { answer: "Oi!", products: [] };
      },
    },
  });
  const found = await handler({
    ...request("GET", "/api/search"),
    queryStringParameters: { q: "presente" },
  });
  assert.equal(found.statusCode, 200);
  assert.equal(data(found).products.length, 2);

  assert.equal(
    (await handler(request("POST", "/api/chat", { message: "oi" }))).statusCode,
    401,
  );
  const session = await handler(request("POST", "/api/session", {}));
  const cookie = session.cookies[0].split(";")[0];
  const chat = await handler(
    request(
      "POST",
      "/api/chat",
      { sessionId: "conversa-1", message: "oi" },
      cookie,
    ),
  );
  assert.equal(chat.statusCode, 200);
  assert.equal(data(chat).answer, "Oi!");
  const { ownerId, ...input } = calls[1][1];
  assert.ok(ownerId, "o chat precisa do dono da sessão");
  assert.deepEqual(input, { sessionId: "conversa-1", message: "oi" });
});

test("sem Bedrock a busca usa palavra-chave e o chat responde 503", async () => {
  const handler = setup();
  const found = await handler({
    ...request("GET", "/api/search"),
    queryStringParameters: { q: "vaso" },
  });
  assert.equal(data(found).mode, "palavra-chave");
  const cookie = (
    await handler(request("POST", "/api/session", {}))
  ).cookies[0].split(";")[0];
  const chat = await handler(
    request("POST", "/api/chat", { message: "oi" }, cookie),
  );
  assert.equal(chat.statusCode, 503);
});
