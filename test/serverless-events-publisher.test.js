import test from "node:test";
import assert from "node:assert/strict";

const moduleUrl = "../src/serverless/events/publish-order-created.js";
const createdAt = "2026-11-11T12:00:00.000Z";

function record(sequence = "1", changes = {}) {
  return {
    eventName: "INSERT",
    dynamodb: {
      SequenceNumber: sequence,
      NewImage: {
        entityType: { S: "Order" },
        id: { S: "order-1" },
        eventId: { S: "order.created:order-1:v1" },
        createdAt: { S: createdAt },
        correlationId: { S: "correlation-1" },
        customer: { M: { email: { S: "private@example.com" } } },
      },
    },
    ...changes,
  };
}

const published = () => ({
  FailedEntryCount: 0,
  Entries: [{ EventId: "aws-id" }],
});

test("filters updates, deletes and non-Order inserts without publishing loops", async () => {
  const { createPublisher } = await import(moduleUrl);
  const commands = [];
  const handler = createPublisher({
    eventBridge: {
      send: async (command) => {
        commands.push(command);
        return published();
      },
    },
    eventBusName: "treze-commerce",
  });
  const other = record("4");
  other.dynamodb.NewImage.entityType.S = "CheckoutToken";
  const missingImage = {
    eventName: "INSERT",
    dynamodb: { SequenceNumber: "5" },
  };
  const result = await handler({
    Records: [
      record("1", { eventName: "MODIFY" }),
      { eventName: "REMOVE", dynamodb: { SequenceNumber: "2" } },
      record("3"),
      other,
      missingImage,
    ],
  });
  assert.deepEqual(result, { batchItemFailures: [] });
  assert.equal(commands.length, 1);
});

test("retries only failed stream sequences for rejected, empty and malformed PutEvents results", async (t) => {
  const { createPublisher } = await import(moduleUrl);
  const failures = [
    undefined,
    null,
    {},
    {
      FailedEntryCount: 1,
      Entries: [
        { ErrorCode: "Throttled", ErrorMessage: "private@example.com" },
      ],
    },
    { FailedEntryCount: 0, Entries: [{ ErrorCode: "InternalFailure" }] },
    { FailedEntryCount: 1, Entries: [{ EventId: "aws-id" }] },
    { FailedEntryCount: 0, Entries: [] },
    { FailedEntryCount: 0, Entries: [null] },
    { FailedEntryCount: 0, Entries: [{}] },
    { FailedEntryCount: 0, Entries: [{ EventId: "" }] },
    { FailedEntryCount: "0", Entries: [{ EventId: "aws-id" }] },
    { Entries: [{ EventId: "aws-id" }] },
    {
      FailedEntryCount: 0,
      Entries: [{ EventId: "first" }, { EventId: "extra" }],
    },
    new Error("private@example.com 11999999999"),
  ];
  for (const [index, failure] of failures.entries()) {
    await t.test(`failure response ${index}`, async () => {
      let calls = 0;
      const logs = [];
      const handler = createPublisher({
        eventBridge: {
          send: async () => {
            calls++;
            if (calls !== 2) return published();
            if (failure instanceof Error) throw failure;
            return failure;
          },
        },
        eventBusName: "treze-commerce",
        logger: { warn: (...args) => logs.push(args) },
      });
      assert.deepEqual(
        await handler({ Records: [record("10"), record("20"), record("30")] }),
        {
          batchItemFailures: [{ itemIdentifier: "20" }],
        },
      );
      assert.equal(calls, 3);
      assert.ok(logs.length > 0);
      assert.doesNotMatch(
        JSON.stringify(logs),
        /private@example\.com|11999999999|ErrorMessage|stack/,
      );
    });
  }
});

test("requires an explicit event bus instead of silently using the default", async () => {
  const { createPublisher } = await import(moduleUrl);
  for (const eventBusName of [undefined, null, "", "  ", 42]) {
    assert.throws(
      () => createPublisher({ eventBridge: { send() {} }, eventBusName }),
      /EVENT_BUS_NAME/,
    );
  }
});

test("retries malformed scalar Order attributes without sending an invalid event", async () => {
  const { createPublisher } = await import(moduleUrl);
  const records = [];
  for (const field of ["id", "eventId", "createdAt", "correlationId"]) {
    for (const value of [
      { N: "7" },
      { S: 7 },
      { S: "" },
      { S: " " },
      { S: "text", N: "7" },
    ]) {
      const item = record(String(records.length + 1));
      item.dynamodb.NewImage[field] = value;
      records.push(item);
    }
  }
  let sends = 0;
  const handler = createPublisher({
    eventBridge: {
      send: async () => {
        sends++;
        return published();
      },
    },
    eventBusName: "treze-commerce",
    logger: { warn() {} },
  });
  assert.deepEqual(await handler({ Records: records }), {
    batchItemFailures: records.map((item) => ({
      itemIdentifier: item.dynamodb.SequenceNumber,
    })),
  });
  assert.equal(sends, 0);
});

test("publishes a persisted Order using PutEventsCommand and a PII-free contract", async () => {
  const { createPublisher } = await import(moduleUrl);
  const commands = [];
  const handler = createPublisher({
    eventBridge: {
      send: async (command) => {
        commands.push(command);
        return published();
      },
    },
    eventBusName: "treze-commerce",
  });
  assert.deepEqual(await handler({ Records: [record()] }), {
    batchItemFailures: [],
  });
  assert.equal(commands.length, 1);
  assert.equal(commands[0].constructor.name, "PutEventsCommand");
  assert.deepEqual(commands[0].input, {
    Entries: [
      {
        EventBusName: "treze-commerce",
        Source: "treze.orders",
        DetailType: "OrderCreated",
        Detail: JSON.stringify({
          eventId: "order.created:order-1:v1",
          schemaVersion: 1,
          orderId: "order-1",
          occurredAt: createdAt,
          correlationId: "correlation-1",
        }),
      },
    ],
  });
});
