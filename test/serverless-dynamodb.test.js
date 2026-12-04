import test from "node:test";
import assert from "node:assert/strict";
import { createDynamoStore } from "../src/serverless/dynamodb-store.js";

const fixture = (send) =>
  createDynamoStore({
    client: { send },
    cartsTable: "test-carts",
    ordersTable: "test-orders",
    reviewsTable: "test-reviews",
  });
const order = {
  id: "order-1",
  cartId: "cart-1",
  cartVersion: 3,
  ownerId: "owner-a",
  createdAt: "2026-11-11T12:00:00.000Z",
  eventId: "order.created:order-1:v1",
  items: [{ productId: "a", quantity: 1, priceCents: 100 }],
  totalCents: 100,
  status: "processing",
};

test("adapters DynamoDB usam leituras fortes e checkout em uma única transação condicional", async () => {
  const calls = [];
  const store = fixture(async (command) => {
    calls.push(command);
    return {};
  });
  await store.getCart("cart-1");
  await store.getOrder("order-1");
  assert.equal(calls[0].input.ConsistentRead, true);
  assert.equal(calls[1].input.ConsistentRead, true);
  await store.createOrderAndClearCart(order, 3);
  const tx = calls[2];
  assert.equal(tx.constructor.name, "TransactWriteCommand");
  assert.equal(tx.input.TransactItems.length, 2);
  assert.match(
    tx.input.TransactItems[0].Put.ConditionExpression,
    /attribute_not_exists/,
  );
  const update = tx.input.TransactItems[1].Update;
  assert.equal(update.ExpressionAttributeNames["#items"], "items");
  assert.equal(update.TableName, "test-carts");
  assert.equal(update.ExpressionAttributeValues[":expectedVersion"], 3);
  assert.equal(update.ExpressionAttributeValues[":ownerId"], "owner-a");
  assert.match(update.ConditionExpression, /ownerId/);
  assert.match(update.ConditionExpression, /expiresAt/);
  assert.deepEqual(update.ExpressionAttributeValues[":empty"], []);
});

test("CAS do carrinho converte conflito condicional mas não mascara erros operacionais", async () => {
  const store = fixture(async () => {
    throw Object.assign(new Error("conflict"), {
      name: "ConditionalCheckFailedException",
    });
  });
  await assert.rejects(
    store.saveCart(
      { id: "cart-1", version: 2, ownerId: "a", items: [], expiresAt: 99 },
      1,
    ),
    { statusCode: 409 },
  );
  const denied = Object.assign(new Error("denied"), {
    name: "AccessDeniedException",
  });
  await assert.rejects(
    fixture(async () => {
      throw denied;
    }).getOrder("order-1"),
    denied,
  );
});

test("conclusão do pedido é condicional e reentrega idêntica é sucesso sem nova escrita", async () => {
  const calls = [];
  const done = {
    ...order,
    status: "received",
    processedEventId: order.eventId,
    processedAt: "2026-11-11T12:00:02Z",
  };
  const store = fixture(async (command) => {
    calls.push(command);
    if (command.constructor.name === "UpdateCommand")
      throw Object.assign(new Error("done"), {
        name: "ConditionalCheckFailedException",
      });
    return { Item: done };
  });
  const result = await store.completeOrder(
    order.id,
    order.eventId,
    "2026-11-11T12:00:03Z",
  );
  assert.equal(result.processedAt, done.processedAt);
  assert.match(calls[0].input.ConditionExpression, /eventId/);
  assert.equal(
    calls.filter((c) => c.constructor.name === "UpdateCommand").length,
    1,
  );
  await assert.rejects(
    store.completeOrder(order.id, "different-event", "2026-11-11T12:00:03Z"),
    { statusCode: 409 },
  );
});

test("histórico usa índice, partição da sessão e cursor com todas as chaves", async () => {
  const calls = [];
  const store = fixture(async (command) => {
    calls.push(command.input);
    return {
      Items: Array.from({ length: 11 }, (_, i) => ({
        id: `order-${i}`,
        createdAt: order.createdAt,
      })),
    };
  });
  const page = await store.queryOrders("visitor-a", [
    order.createdAt,
    "order-before",
  ]);
  assert.deepEqual(calls[0], {
    TableName: "test-orders",
    IndexName: "ByOwnerCreatedAt",
    KeyConditionExpression: "ownerId = :owner",
    ExpressionAttributeValues: { ":owner": "visitor-a" },
    ScanIndexForward: false,
    Limit: 11,
    ExclusiveStartKey: {
      ownerId: "visitor-a",
      id: "order-before",
      createdAt: order.createdAt,
    },
  });
  assert.equal(page.items.length, 10);
  assert.deepEqual(page.after, [order.createdAt, "order-9"]);
});

test("adapter grava nota com condição e atualiza o agregado na mesma transação", async () => {
  const calls = [];
  let duplicate = false;
  const review = {
    productId: "item-a",
    reviewKey: "review#1",
    rating: 4,
    comment: "Peça bem feita",
    createdAt: order.createdAt,
  };
  const store = fixture(async (command) => {
    calls.push(command);
    if (duplicate && command.constructor.name === "TransactWriteCommand")
      throw Object.assign(new Error(), {
        name: "TransactionCanceledException",
      });
    if (duplicate) return { Item: review };
    return {};
  });
  assert.equal(await store.putReviewAndIncrement(review), true);
  const [put, update] = calls[0].input.TransactItems;
  assert.equal(calls[0].constructor.name, "TransactWriteCommand");
  assert.equal(put.Put.ConditionExpression, "attribute_not_exists(reviewKey)");
  assert.equal(put.Put.TableName, "test-reviews");
  assert.deepEqual(update.Update.Key, {
    productId: "item-a",
    reviewKey: "summary",
  });
  assert.deepEqual(update.Update.ExpressionAttributeValues, {
    ":one": 1,
    ":rating": 4,
  });
  duplicate = true;
  assert.equal(await store.putReviewAndIncrement(review), false);
  assert.equal(calls[2].input.ConsistentRead, true);
});

test("lookup percorre todas as páginas do índice e não depende da ordem dos candidatos", async () => {
  const key = { id: "order-5", orderNumber: "AA00AA00" };
  const calls = [];
  const store = fixture(async ({ input }) => {
    calls.push(input);
    return input.ExclusiveStartKey
      ? { Items: [{ id: "order-6" }] }
      : { Items: [{ id: key.id }], LastEvaluatedKey: key };
  });
  assert.deepEqual(await store.findOrdersByNumber(key.orderNumber), [
    "order-5",
    "order-6",
  ]);
  assert.equal(calls[0].IndexName, "ByOrderNumber");
  assert.deepEqual(calls[1].ExclusiveStartKey, key);
});
