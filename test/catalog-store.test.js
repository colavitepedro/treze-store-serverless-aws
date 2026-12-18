import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  catalogTtlSeconds,
  fromCatalogItems,
  scanCatalog,
  toCatalogItems,
  validateCatalog,
} from "../src/serverless/catalog-store.js";
import {
  catalogDigest,
  onEvent,
  syncCatalog,
} from "../src/serverless/seed-catalog.js";
import { createCatalogRuntime } from "../src/serverless/http.js";

const catalog = JSON.parse(
  await readFile(new URL("../public/products.json", import.meta.url), "utf8"),
);

class Command {
  constructor(input) {
    this.input = input;
  }
}
class ScanCommand extends Command {}
class BatchWriteCommand extends Command {}

function fakeTable(
  initial = [],
  { pageSize = 10, unprocessedOnce = false } = {},
) {
  const rows = new Map(initial.map((item) => [item.id, item]));
  const calls = [];
  let failedOnce = false;
  return {
    rows,
    calls,
    async send(command) {
      calls.push(command);
      if (command instanceof ScanCommand) {
        const all = [...rows.values()].sort((a, b) => a.id.localeCompare(b.id));
        const start = command.input.ExclusiveStartKey
          ? all.findIndex((r) => r.id === command.input.ExclusiveStartKey.id) +
            1
          : 0;
        const page = all.slice(start, start + pageSize);
        const more = start + pageSize < all.length;
        return {
          Items:
            command.input.ProjectionExpression === "id"
              ? page.map(({ id }) => ({ id }))
              : page,
          LastEvaluatedKey: more ? { id: page.at(-1).id } : undefined,
        };
      }
      const [[table, requests]] = Object.entries(command.input.RequestItems);
      assert.ok(requests.length <= 25, "BatchWrite aceita no máximo 25 itens");
      let applied = requests;
      let UnprocessedItems = {};
      if (unprocessedOnce && !failedOnce) {
        failedOnce = true;
        applied = requests.slice(0, -1);
        UnprocessedItems = { [table]: requests.slice(-1) };
      }
      for (const r of applied) {
        if (r.PutRequest) rows.set(r.PutRequest.Item.id, r.PutRequest.Item);
        else rows.delete(r.DeleteRequest.Key.id);
      }
      return { UnprocessedItems };
    },
  };
}

const commands = { ScanCommand, BatchWriteCommand };

test("catálogo publicado é válido, com ids únicos e preços em centavos", () => {
  assert.equal(validateCatalog(catalog), catalog);
  assert.throws(() => validateCatalog([]), /vazio/);
  assert.throws(() => validateCatalog([catalog[0], catalog[0]]), /repetido/);
  assert.throws(
    () => validateCatalog([{ ...catalog[0], id: "Com Espaço" }]),
    /inválido/,
  );
});

test("a ordem da vitrine sobrevive à ida e volta pela tabela", () => {
  const items = toCatalogItems(catalog).reverse();
  assert.deepEqual(fromCatalogItems(items), catalog);
});

test("scan pagina até o fim e devolve o catálogo na ordem original", async () => {
  const table = fakeTable(toCatalogItems(catalog), { pageSize: 4 });
  const loaded = await scanCatalog({
    client: table,
    tableName: "P",
    ScanCommand,
  });
  assert.deepEqual(loaded, catalog);
  assert.ok(table.calls.length > 1);
  await assert.rejects(
    scanCatalog({ client: table, tableName: "", ScanCommand }),
    /PRODUCTS_TABLE/,
  );
});

test("seed grava em lotes de 25, repete não processados e remove produtos retirados", async () => {
  const table = fakeTable([{ id: "produto-retirado", sortOrder: 99 }], {
    unprocessedOnce: true,
  });
  const result = await syncCatalog({
    client: table,
    commands,
    tableName: "P",
    catalog,
  });
  assert.equal(result.written, catalog.length);
  assert.equal(result.removed, 1);
  assert.equal(table.rows.has("produto-retirado"), false);
  assert.deepEqual(
    await scanCatalog({ client: table, tableName: "P", ScanCommand }),
    catalog,
  );
  const again = await syncCatalog({
    client: table,
    commands,
    tableName: "P",
    catalog,
  });
  assert.equal(again.removed, 0);
});

test("recurso de seed muda de id físico só quando o catálogo muda e não apaga dados no Delete", async () => {
  const json = JSON.stringify(catalog);
  const table = fakeTable();
  const deps = { client: table, commands };
  const created = await onEvent(
    {
      RequestType: "Create",
      ResourceProperties: { TableName: "P", Catalog: json },
    },
    deps,
  );
  assert.equal(created.PhysicalResourceId, `catalog-${catalogDigest(json)}`);
  const changed = JSON.stringify([
    { ...catalog[0], price: 1 },
    ...catalog.slice(1),
  ]);
  assert.notEqual(catalogDigest(changed), catalogDigest(json));
  const before = table.calls.length;
  const deleted = await onEvent(
    {
      RequestType: "Delete",
      PhysicalResourceId: "x",
      ResourceProperties: { TableName: "P", Catalog: json },
    },
    deps,
  );
  assert.equal(deleted.PhysicalResourceId, "x");
  assert.equal(table.calls.length, before);
  assert.equal(table.rows.size, catalog.length);
  await assert.rejects(
    onEvent(
      {
        RequestType: "Update",
        ResourceProperties: { TableName: "P", Catalog: "[]" },
      },
      deps,
    ),
    /vazio/,
  );
});

test("runtime guarda o catálogo por TTL, recarrega depois e mantém o último válido em falha", async () => {
  let clock = 0;
  let loads = 0;
  let fail = false;
  const runtime = createCatalogRuntime({
    ttlSeconds: 60,
    now: () => clock,
    logger: { error() {} },
    loadCatalog: async () => {
      loads += 1;
      if (fail) throw new Error("dynamo fora");
      return [`v${loads}`];
    },
    createHandler: (c) => () => c[0],
  });
  assert.equal((await runtime())(), "v1");
  clock = 59_000;
  assert.equal((await runtime())(), "v1");
  assert.equal(loads, 1);
  clock = 61_000;
  assert.equal((await runtime())(), "v2");
  fail = true;
  clock = 200_000;
  assert.equal((await runtime())(), "v2");
  assert.equal(loads, 3);
});

test("runtime sem catálogo carregado propaga a falha e não cacheia o erro", async () => {
  let fail = true;
  const runtime = createCatalogRuntime({
    loadCatalog: async () => {
      if (fail) throw new Error("dynamo fora");
      return ["ok"];
    },
    createHandler: (c) => () => c[0],
  });
  await assert.rejects(runtime(), /dynamo fora/);
  fail = false;
  assert.equal((await runtime())(), "ok");
});

test("chamadas simultâneas compartilham uma única leitura", async () => {
  let loads = 0;
  const runtime = createCatalogRuntime({
    loadCatalog: async () => {
      loads += 1;
      await new Promise((r) => setTimeout(r, 5));
      return ["x"];
    },
    createHandler: (c) => () => c[0],
  });
  await Promise.all([runtime(), runtime(), runtime()]);
  assert.equal(loads, 1);
});

test("TTL inválido cai no padrão de 60 s; zero é permitido", () => {
  assert.equal(catalogTtlSeconds(undefined), 60);
  assert.equal(catalogTtlSeconds("abc"), 60);
  assert.equal(catalogTtlSeconds("-1"), 60);
  assert.equal(catalogTtlSeconds("0"), 0);
  assert.equal(catalogTtlSeconds("15"), 15);
});
