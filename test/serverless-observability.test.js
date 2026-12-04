import test from "node:test";
import assert from "node:assert/strict";
import { createPublisher } from "../src/serverless/events/publish-order-created.js";
import { createProcessor } from "../src/serverless/events/process-order.js";

test("publicador e consumidor registram correlação sem dados pessoais", async () => {
  const logs = [];
  const logger = {
    info: (entry) => logs.push(entry),
    warn: (entry) => logs.push(entry),
  };
  const detail = {
    orderId: "ord_test",
    eventId: "order.created:ord_test:v1",
    schemaVersion: 1,
    occurredAt: "2026-11-11T12:00:00Z",
    correlationId: "request-test",
  };
  const publish = createPublisher({
    logger,
    eventBusName: "test-bus",
    eventBridge: {
      send: async () => ({
        FailedEntryCount: 0,
        Entries: [{ EventId: "transport-id" }],
      }),
    },
  });
  await publish({
    Records: [
      {
        eventName: "INSERT",
        dynamodb: {
          SequenceNumber: "1",
          NewImage: {
            entityType: { S: "Order" },
            id: { S: detail.orderId },
            eventId: { S: detail.eventId },
            createdAt: { S: detail.occurredAt },
            correlationId: { S: detail.correlationId },
            customer: { M: { email: { S: "pii@example.test" } } },
          },
        },
      },
    ],
  });
  const process = createProcessor({
    logger,
    store: {
      getOrder: async () => ({
        id: detail.orderId,
        eventId: detail.eventId,
        correlationId: detail.correlationId,
        status: "processing",
        currency: "BRL",
        totalCents: 100,
        items: [{ priceCents: 100, quantity: 1 }],
        customer: { email: "pii@example.test" },
      }),
      completeOrder: async () => {},
    },
  });
  await process({
    Records: [
      {
        messageId: "message-1",
        body: JSON.stringify({
          source: "treze.orders",
          "detail-type": "OrderCreated",
          detail,
        }),
      },
    ],
  });
  assert.equal(logs.length, 2);
  for (const entry of logs) {
    assert.equal(entry.orderId, detail.orderId);
    assert.equal(entry.eventId, detail.eventId);
    assert.equal(entry.correlationId, detail.correlationId);
  }
  assert.doesNotMatch(JSON.stringify(logs), /pii@example|customer|ownerId/);
});
