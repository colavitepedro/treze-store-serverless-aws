// Recurso personalizado do deploy: grava os documentos da base de conhecimento
// no bucket e pede ao Bedrock uma nova ingestão.
//
// Roda só quando o catálogo ou o endereço da loja muda, porque o CloudFormation
// só chama o recurso de novo quando as propriedades mudam. Arquivos de produtos
// que saíram do catálogo são apagados do bucket e, na ingestão, do índice.

import { createHash } from "node:crypto";
import { knowledgeFiles } from "./knowledge.js";

const digest = (text) =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

async function listKeys(s3, ListObjectsV2Command, bucket) {
  const keys = [];
  let ContinuationToken;
  do {
    const page = await s3.send(
      new ListObjectsV2Command({ Bucket: bucket, ContinuationToken }),
    );
    keys.push(...(page.Contents ?? []).map((item) => item.Key));
    ContinuationToken = page.NextContinuationToken;
  } while (ContinuationToken);
  return keys;
}

export async function syncKnowledge({
  s3,
  bedrock,
  commands,
  bucket,
  knowledgeBaseId,
  dataSourceId,
  catalog,
  origin,
}) {
  const files = knowledgeFiles(catalog, origin);
  for (const [Key, Body] of files) {
    await s3.send(
      new commands.PutObjectCommand({
        Bucket: bucket,
        Key,
        Body,
        ContentType: Key.endsWith(".json")
          ? "application/json"
          : "text/markdown; charset=utf-8",
      }),
    );
  }
  const stale = (
    await listKeys(s3, commands.ListObjectsV2Command, bucket)
  ).filter((key) => !files.has(key));
  if (stale.length)
    await s3.send(
      new commands.DeleteObjectsCommand({
        Bucket: bucket,
        Delete: { Objects: stale.map((Key) => ({ Key })) },
      }),
    );
  const job = await bedrock.send(
    new commands.StartIngestionJobCommand({ knowledgeBaseId, dataSourceId }),
  );
  return {
    written: files.size,
    removed: stale.length,
    ingestionJobId: job.ingestionJob?.ingestionJobId ?? "",
  };
}

export async function onEvent(event, deps) {
  // Apagar o recurso não apaga a base: ela some junto com a stack.
  if (event.RequestType === "Delete")
    return { PhysicalResourceId: event.PhysicalResourceId };
  const props = event.ResourceProperties;
  const PhysicalResourceId = `conhecimento-${digest(props.Catalog + props.Origin)}`;
  const { s3, bedrock, commands } = deps ?? (await defaultDeps());
  const result = await syncKnowledge({
    s3,
    bedrock,
    commands,
    bucket: props.BucketName,
    knowledgeBaseId: props.KnowledgeBaseId,
    dataSourceId: props.DataSourceId,
    catalog: JSON.parse(props.Catalog),
    origin: props.Origin,
  });
  console.log({ code: "KNOWLEDGE_SYNCED", ...result });
  return {
    PhysicalResourceId,
    Data: { IngestionJobId: result.ingestionJobId },
  };
}

async function defaultDeps() {
  const {
    S3Client,
    PutObjectCommand,
    ListObjectsV2Command,
    DeleteObjectsCommand,
  } = await import("@aws-sdk/client-s3");
  const { BedrockAgentClient, StartIngestionJobCommand } =
    await import("@aws-sdk/client-bedrock-agent");
  return {
    s3: new S3Client({}),
    bedrock: new BedrockAgentClient({}),
    commands: {
      PutObjectCommand,
      ListObjectsV2Command,
      DeleteObjectsCommand,
      StartIngestionJobCommand,
    },
  };
}

export const handler = (event) => onEvent(event);
