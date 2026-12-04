import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

function runIsolated(script) {
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "--eval", script],
    {
      encoding: "utf8",
      timeout: 10000,
      env: { ...process.env, EVENT_BUS_NAME: "runtime-bus" },
    },
  );
  assert.equal(result.status, 0, result.stderr || result.stdout);

  return JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
}

test("processor runtime imports and constructs its Dynamo store only on first invocation", () => {
  const url = new URL(
    "../src/serverless/events/process-order.js",
    import.meta.url,
  ).href;
  const result = runIsolated(`
    import { registerHooks } from "node:module";
    import assert from "node:assert/strict";
    let storeLoads = 0;
    globalThis.stores = 0;
    globalThis.completed = [];
    const storeModule = 'export async function createDynamoStore() { globalThis.stores++; let order = { id: "order-1", eventId: "order.created:order-1:v1", status: "processing", currency: "BRL", items: [{priceCents: 2990, quantity: 2}], totalCents: 5980 }; return { async getOrder() { return order; }, async completeOrder(id, eventId, at) { globalThis.completed.push([id, eventId, at]); order = {...order, status: "received", processedEventId: eventId}; return order; } }; }';
    registerHooks({ resolve(specifier, context, next) {
      if (specifier === "../dynamodb-store.js") {
        storeLoads++;
        return { url: "data:text/javascript," + encodeURIComponent(storeModule), shortCircuit: true };
      }
      if (specifier.startsWith("@aws-sdk/")) throw new Error("Unexpected SDK import");
      return next(specifier, context);
    } });
    const imported = await import(${JSON.stringify(url)});
    assert.equal(storeLoads, 0, "import must not construct a Dynamo store");
    assert.equal(typeof imported.handler, "function");
    const body = JSON.stringify({ source: "treze.orders", "detail-type": "OrderCreated", detail: { eventId: "order.created:order-1:v1", schemaVersion: 1, orderId: "order-1", occurredAt: "2026-11-11T12:00:00.000Z", correlationId: "corr-1" } });
    assert.deepEqual(await imported.handler({ Records: [{ messageId: "first", body }] }), { batchItemFailures: [] });
    assert.deepEqual(await imported.handler({ Records: [{ messageId: "duplicate", body }] }), { batchItemFailures: [] });
    console.log(JSON.stringify({ stores, completed }));
  `);
  assert.equal(result.stores, 1);
  assert.equal(result.completed.length, 1);
  assert.deepEqual(result.completed[0].slice(0, 2), [
    "order-1",
    "order.created:order-1:v1",
  ]);
  assert.equal(
    new Date(result.completed[0][2]).toISOString(),
    result.completed[0][2],
  );
});

test("publisher runtime is lazy, uses EVENT_BUS_NAME and reuses its SDK transport", () => {
  const url = new URL(
    "../src/serverless/events/publish-order-created.js",
    import.meta.url,
  ).href;
  const result = runIsolated(`
    import { registerHooks } from "node:module";
    import assert from "node:assert/strict";
    let sdkLoads = 0;
    globalThis.clients = 0;
    globalThis.commands = [];
    const sdk = 'export class PutEventsCommand { constructor(input) { this.input = input; } } export class EventBridgeClient { constructor() { globalThis.clients++; } async send(command) { globalThis.commands.push(command.input); return { FailedEntryCount: 0, Entries: [{ EventId: "aws-id" }] }; } }';
    registerHooks({ resolve(specifier, context, next) {
      if (specifier === "@aws-sdk/client-eventbridge") {
        sdkLoads++;
        return { url: "data:text/javascript," + encodeURIComponent(sdk), shortCircuit: true };
      }
      return next(specifier, context);
    } });
    const imported = await import(${JSON.stringify(url)});
    assert.equal(sdkLoads, 0, "import must not load runtime SDK");
    assert.equal(typeof imported.handler, "function");
    const image = { entityType: { S: "Order" }, id: { S: "order-1" }, eventId: { S: "order.created:order-1:v1" }, createdAt: { S: "2026-11-11T12:00:00.000Z" }, correlationId: { S: "corr-1" } };
    const input = { Records: [{ eventName: "INSERT", dynamodb: { SequenceNumber: "1", NewImage: image } }] };
    assert.deepEqual(await imported.handler(input), { batchItemFailures: [] });
    assert.deepEqual(await imported.handler(input), { batchItemFailures: [] });
    console.log(JSON.stringify({ clients, commands }));
  `);
  assert.equal(result.clients, 1);
  assert.equal(result.commands.length, 2);
  assert.equal(result.commands[0].Entries[0].EventBusName, "runtime-bus");
});
