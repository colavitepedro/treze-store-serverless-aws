import test from "node:test";
import assert from "node:assert/strict";
import { startLocalServer } from "../src/serverless/local-server.js";

test("servidor local exercita HTTP → pedido → publicador → fila em memória → consumidor real", async (t) => {
  const app = await startLocalServer({
    port: 0,
    autoProcess: false,
    logger: { log() {}, warn() {}, error() {} },
  });
  t.after(() => app.close());
  const call = async (path, { method = "GET", body, cookie, key } = {}) => {
    const res = await fetch(`${app.url}${path}`, {
      method,
      headers: {
        origin: app.url,
        "content-type": "application/json",
        ...(cookie ? { cookie } : {}),
        ...(key ? { "idempotency-key": key } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
      status: res.status,
      cookie: res.headers.get("set-cookie")?.split(";")[0],
      body: await res.json(),
    };
  };
  const session = await call("/api/session", { method: "POST", body: {} });
  const cookie = session.cookie;
  const created = await call("/api/carts", {
    method: "POST",
    cookie,
    body: {},
  });
  const cart = created.body.data;
  const added = await call(`/api/carts/${cart.id}/items`, {
    method: "POST",
    cookie,
    body: { productId: "vasos-esculturais", quantity: 1 },
  });
  assert.equal(added.status, 201);
  const ordered = await call("/api/orders", {
    method: "POST",
    cookie,
    key: "local-integration-key-001",
    body: {
      cartId: cart.id,
      cartVersion: added.body.data.version,
      customer: {
        name: "Pessoa Teste",
        email: "pessoa@example.test",
        phone: "11999999999",
      },
    },
  });
  assert.equal(ordered.status, 201);
  assert.equal(ordered.body.data.status, "processing");
  const result = await app.drainEvents();
  assert.equal(result.published, 1);
  assert.equal(result.processed, 1);
  const read = await call(`/api/orders/${ordered.body.data.id}`, { cookie });
  assert.equal(read.body.data.status, "received");
  assert.equal((await app.drainEvents()).published, 0);
  const secondVisitor = await call("/api/session", {
    method: "POST",
    body: {},
  });
  assert.equal(
    (
      await call(`/api/orders/${ordered.body.data.id}`, {
        cookie: secondVisitor.cookie,
      })
    ).status,
    404,
  );
  const homepage = await fetch(app.url);
  assert.equal(homepage.status, 200);
  assert.match(await homepage.text(), /Trezê/);
  const missing = await call("/api/nonexistent");
  assert.equal(missing.status, 404);
});
