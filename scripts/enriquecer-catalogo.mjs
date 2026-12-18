// Enriquece o public/products.json com o Amazon Bedrock (Converse API).
//
// Uso:
//   npm run enrich                 só os produtos ainda sem enriquecimento
//   npm run enrich -- --todos      refaz todos
//   npm run enrich -- --id apito   só um produto
//
// O arquivo é regravado no fim. Revise o diff antes do commit: é ele que
// vai para a tabela Products e para a base de conhecimento no deploy.

import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { validateCatalog } from "../src/serverless/catalog-store.js";
import { enrichProduct, isEnriched } from "../src/ai/enrichment.js";

const catalogFile = fileURLToPath(
  new URL("../public/products.json", import.meta.url),
);
const modelId = process.env.TREZE_ENRICH_MODEL ?? "us.amazon.nova-lite-v1:0";

export function createConverse(client, ConverseCommand, model = modelId) {
  return async ({ system, prompt }) => {
    const result = await client.send(
      new ConverseCommand({
        modelId: model,
        system: [{ text: system }],
        messages: [{ role: "user", content: [{ text: prompt }] }],
        inferenceConfig: { maxTokens: 800, temperature: 0.3 },
      }),
    );
    return (
      result.output?.message?.content
        ?.map((part) => part.text ?? "")
        .join("") ?? ""
    );
  };
}

export async function enrichCatalog(
  catalog,
  converse,
  { all = false, id, log = console.log } = {},
) {
  const result = [];
  const failed = [];
  for (const product of catalog) {
    const wanted = id ? product.id === id : all || !isEnriched(product);
    if (!wanted) {
      result.push(product);
      continue;
    }
    try {
      result.push(await enrichProduct(product, converse));
      log(`ok    ${product.id}`);
    } catch (error) {
      result.push(product);
      failed.push(product.id);
      log(`falha ${product.id}: ${error.message}`);
    }
  }
  return { catalog: validateCatalog(result), failed };
}

async function main() {
  const { values } = parseArgs({
    options: { todos: { type: "boolean" }, id: { type: "string" } },
  });
  const { BedrockRuntimeClient, ConverseCommand } =
    await import("@aws-sdk/client-bedrock-runtime");
  const converse = createConverse(
    new BedrockRuntimeClient({}),
    ConverseCommand,
  );
  const catalog = validateCatalog(
    JSON.parse(await readFile(catalogFile, "utf8")),
  );
  const { catalog: enriched, failed } = await enrichCatalog(catalog, converse, {
    all: values.todos,
    id: values.id,
  });
  await writeFile(catalogFile, JSON.stringify(enriched, null, 2) + "\n");
  console.log(
    `${enriched.filter(isEnriched).length} de ${enriched.length} produtos enriquecidos. Modelo: ${modelId}.`,
  );
  if (failed.length) {
    console.log(`Rode de novo para tentar: ${failed.join(", ")}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
