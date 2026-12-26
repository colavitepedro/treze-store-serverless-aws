import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { format } from "prettier";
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
  await writeFile(
    catalogFile,
    await format(JSON.stringify(enriched), { parser: "json" }),
  );
  console.log(
    `${enriched.filter(isEnriched).length} de ${enriched.length} produtos enriquecidos. Modelo: ${modelId}.`,
  );
  if (failed.length) {
    console.log(`Rode de novo para tentar: ${failed.join(", ")}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
