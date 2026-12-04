import test from "node:test";
import assert from "node:assert/strict";

const moduleUrl = "../src/serverless/events/process-order.js";
const createdAt = "2026-11-11T12:00:00.000Z";
const processedAt = "2026-11-11T12:00:05.000Z";
const silent = { warn() {} };

function snapshot(changes = {}) {
  return {
    id: "order-1",
    entityType: "Order",
    eventId: "order.created:order-1:v1",
    correlationId: "corr-1",
    createdAt,
    status: "processing",
    currency: "BRL",
    totalCents: 5980,
    subtotalCents: 5980,
    itemCount: 2,
    items: [
      {
        productId: "benchy",
        priceCents: 2990,
        quantity: 2,
        lineTotalCents: 5980,
      },
    ],
    customer: {
      name: "Private Customer",
      email: "private@example.com",
      phone: "11999999999",
      note: "PRIVATE_NOTE",
    },
    ...changes,
  };
}

function envelope(changes = {}) {
  return {
    source: "treze.orders",
    "detail-type": "OrderCreated",
    detail: {
      schemaVersion: 1,
      eventId: "order.created:order-1:v1",
      orderId: "order-1",
      occurredAt: createdAt,
      correlationId: "corr-1",
    },
    ...changes,
  };
}

function message(messageId = "message-1", event = envelope()) {
  return { messageId, body: JSON.stringify(event) };
}

function memoryStore(initial = snapshot()) {
  let order = structuredClone(initial);
  const calls = { reads: [], completes: [], effects: 0 };
  return {
    calls,
    async getOrder(id) {
      calls.reads.push(id);
      return structuredClone(order);
    },
    async completeOrder(id, eventId, at) {
      calls.completes.push([id, eventId, at]);
      if (order.status === "received" && order.processedEventId === eventId)
        return order;
      if (order.status !== "processing" || order.eventId !== eventId)
        throw new Error("CONFLICT");
      order = {
        ...order,
        status: "received",
        processedEventId: eventId,
        processedAt: at,
      };
      calls.effects++;
      return order;
    },
  };
}

test("rejects malformed SQS bodies and invalid OrderCreated contracts before reading the store", async (t) => {
  const { createProcessor } = await import(moduleUrl);
  const invalidBodies = [
    "{",
    "null",
    "[]",
    "{}",
    '"text"',
    ...[
      envelope({ source: "untrusted.orders" }),
      envelope({ "detail-type": "OrderUpdated" }),
      envelope({ detail: null }),
      envelope({ detail: [] }),
      ...[
        { schemaVersion: 2 },
        { schemaVersion: "1" },
        { eventId: "order.created:other-order:v1" },
        { eventId: "order.created:order-1:v2" },
        { eventId: 7 },
        { eventId: "" },
        { orderId: "" },
        { orderId: 7 },
        { orderId: " order-1" },
        { occurredAt: "yesterday" },
        { occurredAt: "2026-11-11" },
        { occurredAt: null },
        { correlationId: "" },
        { correlationId: 7 },
        { correlationId: null },
      ].map((changes) =>
        envelope({ detail: { ...envelope().detail, ...changes } }),
      ),
    ].map((event) => JSON.stringify(event)),
  ];
  for (const [index, body] of invalidBodies.entries()) {
    await t.test(`invalid body ${index}`, async () => {
      const store = memoryStore();
      const handler = createProcessor({
        store,
        now: () => processedAt,
        logger: silent,
      });
      assert.deepEqual(
        await handler({ Records: [{ messageId: "bad", body }] }),
        {
          batchItemFailures: [{ itemIdentifier: "bad" }],
        },
      );
      assert.deepEqual(store.calls.reads, []);
      assert.deepEqual(store.calls.completes, []);
    });
  }
});

test("retries absent or inconsistent stored orders without completing them", async (t) => {
  const { createProcessor } = await import(moduleUrl);
  const invalid = [
    ["missing", null],
    ["undefined", undefined],
    ["wrong id", snapshot({ id: "other" })],
    ["wrong event", snapshot({ eventId: "order.created:other:v1" })],
    ["currency", snapshot({ currency: "USD" })],
    ["decimal total", snapshot({ totalCents: 59.8 })],
    ["string total", snapshot({ totalCents: "5980" })],
    ["negative total", snapshot({ totalCents: -1 })],
    ["unsafe total", snapshot({ totalCents: Number.MAX_SAFE_INTEGER + 1 })],
    ["incoherent total", snapshot({ totalCents: 5979 })],
    ["subtotal", snapshot({ subtotalCents: 5979 })],
    ["itemCount", snapshot({ itemCount: 1 })],
    ["no items", snapshot({ items: [] })],
    ["items object", snapshot({ items: {} })],
    ["null item", snapshot({ items: [null] })],
    ...[
      { priceCents: 29.9 },
      { priceCents: "2990" },
      { priceCents: -1 },
      { priceCents: Number.MAX_SAFE_INTEGER + 1 },
      { quantity: 0 },
      { quantity: 100 },
      { quantity: 1.5 },
      { quantity: "2" },
      { lineTotalCents: 5979 },
    ].map((item, index) => [
      `bad item ${index}`,
      snapshot({ items: [{ ...snapshot().items[0], ...item }] }),
    ]),
    [
      "unsafe multiplication",
      snapshot({
        totalCents: Number.MAX_SAFE_INTEGER,
        items: [{ priceCents: Number.MAX_SAFE_INTEGER, quantity: 2 }],
      }),
    ],
    [
      "unsafe sum",
      snapshot({
        totalCents: Number.MAX_SAFE_INTEGER,
        subtotalCents: undefined,
        itemCount: 2,
        items: [
          { priceCents: Number.MAX_SAFE_INTEGER, quantity: 1 },
          { priceCents: 1, quantity: 1 },
        ],
      }),
    ],
  ];
  for (const [name, order] of invalid) {
    await t.test(name, async () => {
      let completes = 0;
      const store = {
        getOrder: async () => order,
        completeOrder: async () => {
          completes++;
        },
      };
      const handler = createProcessor({
        store,
        now: () => processedAt,
        logger: silent,
      });
      assert.deepEqual(await handler({ Records: [message("bad-snapshot")] }), {
        batchItemFailures: [{ itemIdentifier: "bad-snapshot" }],
      });
      assert.equal(completes, 0);
    });
  }
});

test("acknowledges replays without invoking completion or the clock again", async () => {
  const { createProcessor } = await import(moduleUrl);
  const store = memoryStore();
  let clocks = 0;
  const handler = createProcessor({
    store,
    now: () => {
      clocks++;
      return processedAt;
    },
    logger: silent,
  });
  assert.deepEqual(
    await handler({ Records: [message("first"), message("duplicate")] }),
    { batchItemFailures: [] },
  );
  assert.deepEqual(await handler({ Records: [message("next-invocation")] }), {
    batchItemFailures: [],
  });
  assert.equal(store.calls.effects, 1);
  assert.equal(store.calls.completes.length, 1);
  assert.equal(clocks, 1);
});

test("retries incompatible states without asking the store to complete them", async () => {
  const { createProcessor } = await import(moduleUrl);
  for (const changes of [
    { status: "cancelled" },
    { status: "pending" },
    { status: undefined },
    { status: "received" },
    { status: "received", processedEventId: "different-event" },
  ]) {
    let completes = 0;
    const store = {
      getOrder: async () => snapshot(changes),
      completeOrder: async () => {
        completes++;
      },
    };
    const handler = createProcessor({
      store,
      now: () => processedAt,
      logger: silent,
    });
    assert.deepEqual(await handler({ Records: [message()] }), {
      batchItemFailures: [{ itemIdentifier: "message-1" }],
    });
    assert.equal(completes, 0);
  }
});

test("uses an ISO timestamp clock by default", async () => {
  const { createProcessor } = await import(moduleUrl);
  const store = memoryStore();
  const before = Date.now();
  assert.deepEqual(
    await createProcessor({ store, logger: silent })({ Records: [message()] }),
    { batchItemFailures: [] },
  );
  const timestamp = store.calls.completes[0][2];
  assert.equal(new Date(timestamp).toISOString(), timestamp);
  assert.ok(
    Date.parse(timestamp) >= before && Date.parse(timestamp) <= Date.now(),
  );
});

test("rejects impossible calendar dates instead of silently normalizing them", async () => {
  const { createProcessor } = await import(moduleUrl);
  const store = memoryStore();
  const event = envelope({
    detail: { ...envelope().detail, occurredAt: "2026-02-30T12:00:00.000Z" },
  });
  const handler = createProcessor({
    store,
    now: () => processedAt,
    logger: silent,
  });
  assert.deepEqual(
    await handler({ Records: [message("invalid-date", event)] }),
    {
      batchItemFailures: [{ itemIdentifier: "invalid-date" }],
    },
  );
  assert.deepEqual(store.calls.reads, []);
});

test("returns only failed message IDs in a mixed batch and never logs bodies, snapshots or exception PII", async () => {
  const { createProcessor } = await import(moduleUrl);
  const logs = [];
  const completes = [];
  const eventFor = (id) =>
    envelope({
      detail: {
        ...envelope().detail,
        orderId: id,
        eventId: `order.created:${id}:v1`,
      },
    });
  const handler = createProcessor({
    store: {
      async getOrder(id) {
        if (id === "missing") return null;
        if (id === "read-failure")
          throw new Error("private@example.com 11999999999 PRIVATE_NOTE");
        return snapshot({ id, eventId: `order.created:${id}:v1` });
      },
      async completeOrder(id, eventId, at) {
        if (id === "write-failure")
          throw new Error(
            "Private Customer private@example.com 11999999999 PRIVATE_NOTE",
          );
        completes.push([id, eventId, at]);
      },
    },
    now: () => processedAt,
    logger: { warn: (...args) => logs.push(args) },
  });
  const result = await handler({
    Records: [
      message("good-before", eventFor("order-1")),
      { messageId: "malformed", body: '{"customer":"private@example.com"' },
      message("missing", eventFor("missing")),
      message("read-failure", eventFor("read-failure")),
      message("write-failure", eventFor("write-failure")),
      message("good-after", eventFor("order-2")),
    ],
  });
  assert.deepEqual(result, {
    batchItemFailures: [
      { itemIdentifier: "malformed" },
      { itemIdentifier: "missing" },
      { itemIdentifier: "read-failure" },
      { itemIdentifier: "write-failure" },
    ],
  });
  assert.deepEqual(completes, [
    ["order-1", "order.created:order-1:v1", processedAt],
    ["order-2", "order.created:order-2:v1", processedAt],
  ]);
  assert.equal(logs.length, 4);
  for (const args of logs)
    assert.deepEqual(args, [{ code: "ORDER_PROCESSING_FAILED" }]);
  assert.doesNotMatch(
    JSON.stringify(logs),
    /Private Customer|private@example\.com|11999999999|PRIVATE_NOTE|customer|body|stack/,
  );
});

test("serializes an injected Date clock as an ISO timestamp for the store", async () => {
  const { createProcessor } = await import(moduleUrl);
  const store = memoryStore();
  const handler = createProcessor({
    store,
    now: () => new Date(processedAt),
    logger: silent,
  });
  assert.deepEqual(await handler({ Records: [message()] }), {
    batchItemFailures: [],
  });
  assert.equal(store.calls.completes[0][2], processedAt);
});

test("retries an invalid clock instead of persisting an invalid processedAt", async () => {
  const { createProcessor } = await import(moduleUrl);
  const store = memoryStore();
  const handler = createProcessor({
    store,
    now: () => new Date("invalid"),
    logger: silent,
  });
  assert.deepEqual(await handler({ Records: [message()] }), {
    batchItemFailures: [{ itemIdentifier: "message-1" }],
  });
  assert.deepEqual(store.calls.completes, []);
});

test("completes a processing order using its persisted snapshot and injected clock", async () => {
  const { createProcessor } = await import(moduleUrl);
  const store = memoryStore();
  const handler = createProcessor({
    store,
    now: () => processedAt,
    logger: silent,
  });
  assert.deepEqual(await handler({ Records: [message()] }), {
    batchItemFailures: [],
  });
  assert.deepEqual(store.calls.reads, ["order-1"]);
  assert.deepEqual(store.calls.completes, [
    ["order-1", "order.created:order-1:v1", processedAt],
  ]);
  assert.equal(store.calls.effects, 1);
});
