import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import {
  ORDER_NUMBER_INDEX,
  ORDER_OWNER_INDEX,
  PAGE_SIZE,
} from "./customer.js";
import { CommerceError } from "./security.js";

function isConflict(error) {
  return (
    error.name === "ConditionalCheckFailedException" ||
    (error.name === "TransactionCanceledException" &&
      error.CancellationReasons?.some(({ Code }) =>
        ["ConditionalCheckFailed", "TransactionConflict"].includes(Code),
      ))
  );
}
function rethrow(error) {
  if (isConflict(error))
    throw new CommerceError(
      "O recurso foi alterado. Atualize a página.",
      409,
      "VERSION_CONFLICT",
    );
  throw error;
}

export function createDocumentClient() {
  return DynamoDBDocumentClient.from(new DynamoDBClient({}), {
    marshallOptions: { removeUndefinedValues: true },
  });
}

export function createDynamoStore({
  client = createDocumentClient(),
  cartsTable = process.env.CARTS_TABLE,
  ordersTable = process.env.ORDERS_TABLE,
  reviewsTable = process.env.REVIEWS_TABLE,
} = {}) {
  if (!ordersTable) throw new Error("ORDERS_TABLE não configurada.");
  const cartTable = () => {
    if (!cartsTable) throw new Error("CARTS_TABLE não configurada.");
    return cartsTable;
  };
  const reviewTable = () => {
    if (!reviewsTable) throw new Error("REVIEWS_TABLE não configurada.");
    return reviewsTable;
  };
  async function getReview(productId, reviewKey) {
    const { Item } = await client.send(
      new GetCommand({
        TableName: reviewTable(),
        Key: { productId, reviewKey },
        ConsistentRead: true,
      }),
    );
    return Item ?? null;
  }
  return {
    async queryOrders(ownerId, after) {
      const result = await client.send(
        new QueryCommand({
          TableName: ordersTable,
          IndexName: ORDER_OWNER_INDEX,
          KeyConditionExpression: "ownerId = :owner",
          ExpressionAttributeValues: { ":owner": ownerId },
          ScanIndexForward: false,
          Limit: PAGE_SIZE + 1,
          ...(after
            ? {
                ExclusiveStartKey: {
                  ownerId,
                  createdAt: after[0],
                  id: after[1],
                },
              }
            : {}),
        }),
      );
      const items = (result.Items ?? []).slice(0, PAGE_SIZE);
      const last =
        result.Items?.length > PAGE_SIZE
          ? items.at(-1)
          : result.LastEvaluatedKey;
      return { items, after: last ? [last.createdAt, last.id] : undefined };
    },
    async findOrdersByNumber(orderNumber) {
      const ids = [];
      let after;
      do {
        const result = await client.send(
          new QueryCommand({
            TableName: ordersTable,
            IndexName: ORDER_NUMBER_INDEX,
            KeyConditionExpression: "orderNumber = :number",
            ExpressionAttributeValues: { ":number": orderNumber },
            Limit: 5,
            ...(after ? { ExclusiveStartKey: after } : {}),
          }),
        );
        for (const item of result.Items ?? []) ids.push(item.id);
        after = result.LastEvaluatedKey;
      } while (after);
      return ids;
    },
    async queryReviews(productId, after) {
      const result = await client.send(
        new QueryCommand({
          TableName: reviewTable(),
          ConsistentRead: true,
          Limit: PAGE_SIZE + 1,
          KeyConditionExpression:
            "productId = :product AND begins_with(reviewKey, :prefix)",
          ExpressionAttributeValues: {
            ":product": productId,
            ":prefix": "review#",
          },
          ...(after
            ? { ExclusiveStartKey: { productId, reviewKey: after } }
            : {}),
        }),
      );
      const items = (result.Items ?? []).slice(0, PAGE_SIZE);
      return {
        items,
        after:
          result.Items?.length > PAGE_SIZE
            ? items.at(-1).reviewKey
            : result.LastEvaluatedKey?.reviewKey,
      };
    },
    getReview,
    getReviewSummary: (productId) => getReview(productId, "summary"),
    async putReviewAndIncrement(review) {
      const table = reviewTable();
      try {
        await client.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Put: {
                  TableName: table,
                  Item: review,
                  ConditionExpression: "attribute_not_exists(reviewKey)",
                },
              },
              {
                Update: {
                  TableName: table,
                  Key: { productId: review.productId, reviewKey: "summary" },
                  UpdateExpression: "ADD ratingCount :one, ratingSum :rating",
                  ExpressionAttributeValues: {
                    ":one": 1,
                    ":rating": review.rating,
                  },
                },
              },
            ],
          }),
        );
        return true;
      } catch (error) {
        if (
          error.name === "TransactionCanceledException" &&
          (await getReview(review.productId, review.reviewKey))
        )
          return false;
        throw error;
      }
    },
    async insertCart(cart) {
      try {
        await client.send(
          new PutCommand({
            TableName: cartTable(),
            Item: cart,
            ConditionExpression: "attribute_not_exists(id)",
          }),
        );
      } catch (error) {
        rethrow(error);
      }
    },
    async getCart(id) {
      return (
        (
          await client.send(
            new GetCommand({
              TableName: cartTable(),
              Key: { id },
              ConsistentRead: true,
            }),
          )
        ).Item ?? null
      );
    },
    async getOrder(id) {
      return (
        (
          await client.send(
            new GetCommand({
              TableName: ordersTable,
              Key: { id },
              ConsistentRead: true,
            }),
          )
        ).Item ?? null
      );
    },
    async saveCart(cart, expectedVersion) {
      try {
        await client.send(
          new PutCommand({
            TableName: cartTable(),
            Item: cart,
            ConditionExpression:
              "#version = :expectedVersion AND ownerId = :ownerId",
            ExpressionAttributeNames: { "#version": "version" },
            ExpressionAttributeValues: {
              ":expectedVersion": expectedVersion,
              ":ownerId": cart.ownerId,
            },
          }),
        );
      } catch (error) {
        rethrow(error);
      }
    },
    async createOrderAndClearCart(order, expectedVersion) {
      try {
        await client.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Put: {
                  TableName: ordersTable,
                  Item: order,
                  ConditionExpression: "attribute_not_exists(id)",
                },
              },
              {
                Update: {
                  TableName: cartTable(),
                  Key: { id: order.cartId },
                  UpdateExpression:
                    "SET #items = :empty, #version = #version + :one",
                  ConditionExpression:
                    "#version = :expectedVersion AND ownerId = :ownerId AND expiresAt > :now AND size(#items) > :zero",
                  ExpressionAttributeNames: {
                    "#version": "version",
                    "#items": "items",
                  },
                  ExpressionAttributeValues: {
                    ":empty": [],
                    ":one": 1,
                    ":expectedVersion": expectedVersion,
                    ":ownerId": order.ownerId,
                    ":now": Math.floor(Date.parse(order.createdAt) / 1000),
                    ":zero": 0,
                  },
                },
              },
            ],
          }),
        );
      } catch (error) {
        rethrow(error);
      }
    },
    async completeOrder(orderId, eventId, processedAt) {
      try {
        const result = await client.send(
          new UpdateCommand({
            TableName: ordersTable,
            Key: { id: orderId },
            UpdateExpression:
              "SET #status = :received, processedAt = :now, processedEventId = :eventId, #history = list_append(if_not_exists(#history, :empty), :entry)",
            ConditionExpression: "#status = :processing AND eventId = :eventId",
            ExpressionAttributeNames: {
              "#status": "status",
              "#history": "history",
            },
            ExpressionAttributeValues: {
              ":received": "received",
              ":processing": "processing",
              ":now": processedAt,
              ":eventId": eventId,
              ":empty": [],
              ":entry": [{ status: "received", at: processedAt }],
            },
            ReturnValues: "ALL_NEW",
          }),
        );
        return result.Attributes;
      } catch (error) {
        if (!isConflict(error)) throw error;
        const existing = await this.getOrder(orderId);
        if (
          existing?.status === "received" &&
          existing.processedEventId === eventId
        )
          return existing;
        throw new CommerceError(
          "Estado de processamento incompatível.",
          409,
          "ORDER_STATE_CONFLICT",
        );
      }
    },
  };
}
