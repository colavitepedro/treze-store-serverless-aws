import { createHash } from "node:crypto";
import { toCatalogItems } from "./catalog-store.js";

const BATCH_SIZE = 25;

export function catalogDigest(json) {
  return createHash("sha256").update(json).digest("hex").slice(0, 16);
}

function chunks(list, size) {
  const result = [];
  for (let i = 0; i < list.length; i += size)
    result.push(list.slice(i, i + size));
  return result;
}

async function writeBatches(client, BatchWriteCommand, tableName, requests) {
  for (const batch of chunks(requests, BATCH_SIZE)) {
    let pending = { [tableName]: batch };
    for (let attempt = 0; Object.keys(pending).length; attempt += 1) {
      if (attempt > 8) throw new Error("Gravação do catálogo não concluiu.");
      if (attempt)
        await new Promise((resolve) => setTimeout(resolve, 2 ** attempt * 50));
      const result = await client.send(
        new BatchWriteCommand({ RequestItems: pending }),
      );
      pending = result.UnprocessedItems ?? {};
    }
  }
}

export async function syncCatalog({
  client,
  commands: { ScanCommand, BatchWriteCommand },
  tableName,
  catalog,
}) {
  const items = toCatalogItems(catalog);
  const wanted = new Set(items.map((item) => item.id));
  const existing = [];
  let ExclusiveStartKey;
  do {
    const page = await client.send(
      new ScanCommand({
        TableName: tableName,
        ProjectionExpression: "id",
        ExclusiveStartKey,
      }),
    );
    existing.push(...(page.Items ?? []).map((item) => item.id));
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  const removed = existing.filter((id) => !wanted.has(id));
  await writeBatches(client, BatchWriteCommand, tableName, [
    ...items.map((Item) => ({ PutRequest: { Item } })),
    ...removed.map((id) => ({ DeleteRequest: { Key: { id } } })),
  ]);
  return { written: items.length, removed: removed.length };
}

export async function onEvent(event, deps) {
  const { TableName, Catalog } = event.ResourceProperties;
  const PhysicalResourceId = `catalog-${catalogDigest(Catalog)}`;
  // A tabela é RETAIN: apagar o recurso de seed não apaga o catálogo.
  if (event.RequestType === "Delete")
    return { PhysicalResourceId: event.PhysicalResourceId };
  const { client, commands } = deps ?? (await defaultDeps());
  const result = await syncCatalog({
    client,
    commands,
    tableName: TableName,
    catalog: JSON.parse(Catalog),
  });
  console.log({ code: "CATALOG_SYNCED", ...result });
  return {
    PhysicalResourceId,
    Data: { Written: String(result.written), Removed: String(result.removed) },
  };
}

async function defaultDeps() {
  const { DynamoDBClient } = await import("@aws-sdk/client-dynamodb");
  const { DynamoDBDocumentClient, ScanCommand, BatchWriteCommand } =
    await import("@aws-sdk/lib-dynamodb");
  return {
    client: DynamoDBDocumentClient.from(new DynamoDBClient({})),
    commands: { ScanCommand, BatchWriteCommand },
  };
}

export const handler = (event) => onEvent(event);
