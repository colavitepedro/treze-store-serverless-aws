import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createMemoryStore } from "../src/serverless/memory-store.js";
import { CommerceService } from "../src/serverless/commerce.js";

const catalog = JSON.parse(
  await readFile(new URL("../public/products.json", import.meta.url)),
);
const customer = {
  name: "Cliente Teste",
  email: "cliente@example.test",
  phone: "11999999999",
  note: "Teste sem cobrança",
};

test("checkout só registra a versão revisada do carrinho", async () => {
  const { service, store } = setup();
  const cart = await service.createCart("visitor-a");
  const reviewed = await service.mutateCart(
    "visitor-a",
    cart.id,
    "add",
    catalog[0].id,
    1,
  );
  const changed = await service.mutateCart(
    "visitor-a",
    cart.id,
    "update",
    catalog[0].id,
    2,
  );
  const payload = { cartId: cart.id, cartVersion: reviewed.version, customer };
  await assert.rejects(
    service.checkout("visitor-a", "checkout-reviewed-001", payload),
    {
      statusCode: 409,
      code: "CART_CHANGED",
    },
  );
  assert.equal(store.takeOrderInserts().length, 0);
  assert.deepEqual(await service.getCart("visitor-a", cart.id), changed);
  const confirmed = await service.checkout(
    "visitor-a",
    "checkout-reviewed-002",
    {
      ...payload,
      cartVersion: changed.version,
    },
  );
  assert.equal(confirmed.order.total, changed.total);
  assert.equal(
    (await store.getOrder(confirmed.order.id)).totalCents,
    Math.round(changed.total * 100),
  );
  await assert.rejects(
    service.checkout("visitor-a", "checkout-reviewed-002", payload),
    {
      statusCode: 409,
      code: "IDEMPOTENCY_CONFLICT",
    },
  );
});

test("checkout exige uma versão inteira não negativa", async () => {
  const { service, store } = setup();
  const cart = await readyCart(service);
  for (const cartVersion of [undefined, null, -1, 0.5, "1"]) {
    await assert.rejects(
      service.checkout("visitor-a", "checkout-invalid-version", {
        cartId: cart.id,
        cartVersion,
        customer,
      }),
      { statusCode: 422, code: "INVALID_CART_VERSION" },
    );
  }
  assert.equal(store.takeOrderInserts().length, 0);
});

async function readyCart(service, owner = "visitor-a") {
  const cart = await service.createCart(owner);
  return service.mutateCart(owner, cart.id, "add", catalog[0].id, 2);
}

test("checkout salva snapshot, limpa carrinho e reexecuta a mesma chave sem duplicar", async () => {
  const { service, store } = setup();
  const cart = await readyCart(service);
  const input = { cartId: cart.id, cartVersion: cart.version, customer };
  const first = await service.checkout(
    "visitor-a",
    "checkout-test-key-001",
    input,
    "request-001",
  );
  assert.equal(first.created, true);
  assert.equal(first.order.status, "processing");
  assert.equal(first.order.total, 179.8);
  assert.equal(first.order.ownerId, undefined);
  assert.equal((await service.getCart("visitor-a", cart.id)).items.length, 0);
  const persisted = await store.getOrder(first.order.id);
  assert.equal(persisted.totalCents, 17980);
  assert.equal(persisted.eventId, `order.created:${first.order.id}:v1`);
  const replay = await service.checkout(
    "visitor-a",
    "checkout-test-key-001",
    input,
    "other-request",
  );
  assert.equal(replay.created, false);
  assert.equal(replay.order.id, first.order.id);
  await assert.rejects(
    service.checkout("visitor-a", "checkout-test-key-001", {
      ...input,
      customer: { ...customer, name: "Outro Cliente" },
    }),
    { statusCode: 409 },
  );
  await assert.rejects(service.getOrder("visitor-b", first.order.id), {
    statusCode: 404,
  });
  assert.equal(
    (await service.getOrder("visitor-a", first.order.id)).customer.name,
    customer.name,
  );
});

test("duas confirmações concorrentes da mesma versão produzem apenas um pedido", async () => {
  const { service } = setup();
  const cart = await readyCart(service);
  const input = { cartId: cart.id, cartVersion: cart.version, customer };
  const results = await Promise.allSettled([
    service.checkout("visitor-a", "checkout-race-key-one", input),
    service.checkout("visitor-a", "checkout-race-key-two", input),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
});

test("preço alterado exige nova revisão e atualiza o carrinho, sem criar pedido", async () => {
  const { service } = setup();
  service.catalog = structuredClone(catalog);
  const cart = await readyCart(service);
  service.catalog[0].price = 90;
  await assert.rejects(
    service.checkout("visitor-a", "checkout-price-change", {
      cartId: cart.id,
      cartVersion: cart.version,
      customer,
    }),
    { statusCode: 409, code: "PRICE_CHANGED" },
  );
  assert.equal((await service.getCart("visitor-a", cart.id)).total, 180);
});

test("checkout inválido não consome carrinho e exige Idempotency-Key válida", async () => {
  const { service } = setup();
  const cart = await readyCart(service);
  await assert.rejects(
    service.checkout("visitor-a", "", {
      cartId: cart.id,
      cartVersion: cart.version,
      customer,
    }),
    { statusCode: 400 },
  );
  await assert.rejects(
    service.checkout("visitor-a", "checkout-bad-customer", {
      cartId: cart.id,
      cartVersion: cart.version,
      customer: {},
    }),
    { statusCode: 422 },
  );
  assert.equal((await service.getCart("visitor-a", cart.id)).itemCount, 2);
});

test("processamento local mantém o mesmo processedAt em duplicatas e expõe inserções uma vez", async () => {
  const { service, store } = setup();
  const cart = await readyCart(service);
  const first = await service.checkout("visitor-a", "checkout-event-test", {
    cartId: cart.id,
    cartVersion: cart.version,
    customer,
  });
  const inserted = store.takeOrderInserts();
  assert.equal(inserted.length, 1);
  assert.equal(store.takeOrderInserts().length, 0);
  const row = inserted[0];
  await store.completeOrder(row.id, row.eventId, "2026-11-11T12:01:00Z");
  const duplicate = await store.completeOrder(
    row.id,
    row.eventId,
    "2026-11-11T12:02:00Z",
  );
  assert.equal(duplicate.processedAt, "2026-11-11T12:01:00Z");
  assert.equal(
    (await service.getOrder("visitor-a", first.order.id)).status,
    "received",
  );
  await assert.rejects(
    store.completeOrder(row.id, "bad-event", "2026-11-11T12:03:00Z"),
    { statusCode: 409 },
  );
});

test("dados de cliente malformados resultam em validação, não erro interno", async () => {
  const { service } = setup();
  const cart = await readyCart(service);
  for (const invalid of [
    null,
    [],
    "not-an-object",
    { ...customer, email: "x".repeat(260) + "@example.test" },
  ]) {
    await assert.rejects(
      service.checkout("visitor-a", "checkout-invalid-shape", {
        cartId: cart.id,
        cartVersion: cart.version,
        customer: invalid,
      }),
      { statusCode: 422 },
    );
  }
});

const setup = () => {
  const store = createMemoryStore();
  const service = new CommerceService({
    store,
    catalog,
    now: () => new Date("2026-11-11T12:00:00Z"),
  });
  return { service, store };
};

test("carrinho serverless persiste em centavos e preserva o contrato da interface", async () => {
  const { service, store } = setup();
  const cart = await service.createCart("visitor-a");
  assert.equal(cart.version, 0);
  const added = await service.mutateCart(
    "visitor-a",
    cart.id,
    "add",
    catalog[0].id,
    2,
  );
  assert.equal(added.total, 179.8);
  assert.equal(added.items[0].price, 89.9);
  assert.equal(added.itemCount, 2);
  const row = await store.getCart(cart.id);
  assert.equal(row.items[0].priceCents, 8990);
  assert.equal(row.items[0].price, undefined);
  assert.equal(row.version, 1);
  assert.equal((await service.getCart("visitor-a", cart.id)).total, 179.8);
  await assert.rejects(service.getCart("visitor-b", cart.id), {
    statusCode: 404,
  });
  await assert.rejects(
    service.mutateCart("visitor-a", cart.id, "add", catalog[0].id, 0),
    { statusCode: 422 },
  );
});

test("versionamento não permite sobrescrever outra alteração e TTL vencido é rejeitado pela aplicação", async () => {
  const { service, store } = setup();
  const cart = await service.createCart("visitor-a");
  const row = await store.getCart(cart.id);
  await store.saveCart({ ...row, version: 1 }, 0);
  await assert.rejects(store.saveCart({ ...row, version: 1 }, 0), {
    statusCode: 409,
  });
  await store.saveCart({ ...row, version: 2, expiresAt: 1 }, 1);
  await assert.rejects(service.getCart("visitor-a", cart.id), {
    statusCode: 404,
  });
});

test("checkout repete a chave se o primeiro pedido limpar o carrinho entre as leituras", async () => {
  const { service, store } = setup();
  const cart = await readyCart(service);
  const input = { cartId: cart.id, cartVersion: cart.version, customer };
  const key = "checkout-between-reads";
  const getCart = store.getCart;
  let first;
  store.getCart = async (id) => {
    store.getCart = getCart;
    first = await service.checkout("visitor-a", key, input);
    return getCart(id);
  };
  const replay = await service.checkout("visitor-a", key, input);
  assert.equal(first.created, true);
  assert.deepEqual(replay, { created: false, order: first.order });
  assert.equal(store.takeOrderInserts().length, 1);
});
