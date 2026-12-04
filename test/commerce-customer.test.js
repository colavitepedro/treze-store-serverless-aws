import { lookupOrder } from "../src/serverless/customer.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createHttpHandler } from "../src/serverless/http.js";
import { createMemoryStore } from "../src/serverless/memory-store.js";

const origin = "https://treze.example.test";
const catalog = ["vaso", "luz"].map((id) => ({
  id,
  name: id,
  price: 12.5,
  category: "Casa",
  tag: "3D",
  description: "Peça da loja",
  image: "/assets/images/demo.webp",
  fallbackImage: "/assets/images/produto-fallback.svg",
  alt: id,
}));

function fixture() {
  const store = createMemoryStore();
  const http = createHttpHandler({ store, catalog, allowedOrigins: [origin] });
  let n = 0;
  async function call(
    rawPath,
    { method = "GET", cookie, body, query, key, from = origin } = {},
  ) {
    const response = await http({
      rawPath,
      queryStringParameters: query,
      headers: {
        origin: from,
        "content-type": "application/json",
        "idempotency-key": key,
      },
      cookies: cookie ? [cookie] : [],
      body: body ? JSON.stringify(body) : undefined,
      requestContext: { http: { method } },
    });
    return {
      status: response.statusCode,
      cookie: response.cookies?.[0]?.split(";")[0],
      headers: response.headers,
      ...JSON.parse(response.body),
    };
  }
  const session = async () =>
    (await call("/api/session", { method: "POST" })).cookie;
  async function order(cookie, productId = "vaso") {
    const post = (p, body, key) =>
      call(p, { cookie, method: "POST", body, key });
    const cart = await post("/api/carts");
    assert.equal(cart.status, 201);
    const added = await post(`/api/carts/${cart.data.id}/items`, { productId });
    assert.equal(added.status, 201);
    const result = await post(
      "/api/orders",
      {
        cartId: cart.data.id,
        cartVersion: added.data.version,
        customer: {
          name: "Pessoa de Teste",
          email: "teste@example.test",
          phone: "11900000000",
        },
      },
      `attempt_${String(++n).padStart(10, "0")}`,
    );
    assert.equal(result.status, 201);
    return result.data;
  }
  async function receive(id) {
    const { eventId } = await store.getOrder(id);
    await store.completeOrder(id, eventId, new Date().toISOString());
  }
  return { call, session, order, receive };
}

test("histórico usa a sessão, pagina sem duplicar e devolve apenas resumos", async () => {
  const { call, session, order } = fixture();
  const cookie = await session();
  const other = await session();
  const ids = [];
  for (let i = 0; i < 11; i++) ids.push((await order(cookie)).id);
  await order(other);
  const first = await call("/api/orders", { cookie });
  assert.equal(first.status, 200);
  assert.equal(first.headers["cache-control"], "no-store");
  assert.equal(first.data.orders.length, 10);
  assert.ok(first.data.nextCursor);
  const second = await call("/api/orders", {
    cookie,
    query: { cursor: first.data.nextCursor },
  });
  assert.deepEqual(
    new Set([...first.data.orders, ...second.data.orders].map((o) => o.id)),
    new Set(ids),
  );
  assert.deepEqual(Object.keys(first.data.orders[0]).sort(), [
    "createdAt",
    "id",
    "itemCount",
    "status",
    "total",
  ]);
  assert.equal(
    (await call("/api/orders", { cookie, query: { cursor: "x" } })).status,
    400,
  );
  assert.equal((await call("/api/orders")).status, 401);
  assert.equal(
    (await call("/api/orders", { cookie: other })).data.orders.length,
    1,
  );
});

test("avaliação valida pedido recebido do dono, não duplica e expõe só campos públicos", async () => {
  const { call, session, order, receive } = fixture();
  const path = "/api/products/vaso/reviews";
  const cookie = await session();
  const other = await session();
  const purchase = await order(cookie);
  const body = { orderId: purchase.id, rating: 5, comment: "Ótima peça!" };
  const send = (who, payload = body, url = path, from = origin) =>
    call(url, { cookie: who, method: "POST", body: payload, from });
  assert.deepEqual((await call(path)).data, {
    summary: { count: 0, average: null },
    reviews: [],
    nextCursor: null,
  });
  assert.equal((await send(cookie)).code, "REVIEW_NOT_ELIGIBLE");
  await receive(purchase.id);
  assert.equal((await send(other)).status, 403);
  assert.equal(
    (await send(cookie, body, "/api/products/luz/reviews")).status,
    403,
  );
  assert.equal((await send(cookie, { ...body, rating: 6 })).status, 422);
  assert.equal(
    (await send(cookie, body, path, "https://other.example.test")).status,
    403,
  );
  const duplicate = await Promise.all([send(cookie), send(cookie)]);
  assert.deepEqual(duplicate.map((r) => r.status).sort(), [200, 201]);
  assert.equal(
    (await send(cookie, { ...body, rating: 4 })).code,
    "REVIEW_ALREADY_EXISTS",
  );
  const second = await order(other);
  await receive(second.id);
  assert.equal(
    (await send(other, { orderId: second.id, rating: 2 })).status,
    201,
  );
  const listed = (await call(path)).data;
  assert.deepEqual(listed.summary, { count: 2, average: 3.5 });
  assert.equal(listed.reviews.length, 2);
  assert.deepEqual(Object.keys(listed.reviews[0]).sort(), [
    "comment",
    "createdAt",
    "rating",
  ]);
  assert.equal((await call("/api/products/missing/reviews")).status, 404);
});

test("consulta pedido por número e e-mail sem a sessão do dono", async () => {
  const { call, session, order } = fixture();
  const created = await order(await session());
  assert.match(created.number, /^[A-F0-9]{8}$/);
  const lookup = (body) => call("/api/orders/lookup", { method: "POST", body });

  const found = await lookup({
    number: `#${created.number.toLowerCase()}`,
    email: "  TESTE@example.test ",
  });
  assert.equal(found.status, 200);
  assert.equal(found.data.id, created.id);
  assert.equal(found.data.customer, undefined);
  assert.equal(found.data.cartId, undefined);
  assert.deepEqual(
    found.data.history.map((entry) => entry.status),
    ["processing"],
  );

  const wrongEmail = await lookup({
    number: created.number,
    email: "outra@example.test",
  });
  assert.equal(wrongEmail.status, 404);
  assert.equal(
    wrongEmail.error,
    "Pedido não encontrado para este número e e-mail.",
  );

  const unknown = await lookup({
    number: "FFFFFFFF",
    email: "teste@example.test",
  });
  assert.equal(unknown.status, 404);

  const malformed = await lookup({ number: "abc", email: "sem-arroba" });
  assert.equal(malformed.status, 422);
  assert.equal(
    malformed.error,
    "Informe o número do pedido e o e-mail usados na compra.",
  );
});

test("acrescenta o recebimento à linha do tempo sem duplicar", async () => {
  const { call, session, order, receive } = fixture();
  const created = await order(await session());
  await receive(created.id);

  const lookup = () =>
    call("/api/orders/lookup", {
      method: "POST",
      body: { number: created.number, email: "teste@example.test" },
    });
  const received = await lookup();
  assert.deepEqual(
    received.data.history.map((entry) => entry.status),
    ["processing", "received"],
  );
  assert.ok(received.data.history[0].at <= received.data.history[1].at);
});

test("lookup não seleciona um pedido quando número e e-mail coincidem em dois registros", async () => {
  const number = "AA00AA00";
  const email = "cliente@example.test";
  const store = {
    findOrdersByNumber: async () => ["first", "second"],
    getOrder: async (id) => ({
      id,
      orderNumber: number,
      customer: { email },
      items: [],
    }),
  };
  await assert.rejects(lookupOrder(store, { number, email }), {
    statusCode: 404,
    code: "ORDER_NOT_FOUND",
  });
});
