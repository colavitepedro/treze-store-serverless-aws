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
  sleep,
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
  const started = await bedrock.send(
    new commands.StartIngestionJobCommand({ knowledgeBaseId, dataSourceId }),
  );
  const ingestionJobId = started.ingestionJob?.ingestionJobId ?? "";
  const job = await waitForIngestion({
    bedrock,
    commands,
    knowledgeBaseId,
    dataSourceId,
    ingestionJobId,
    sleep,
  });
  return {
    written: files.size,
    removed: stale.length,
    ingestionJobId,
    indexed: job.statistics?.numberOfNewDocumentsIndexed ?? 0,
  };
}

async function waitForIngestion({
  bedrock,
  commands,
  knowledgeBaseId,
  dataSourceId,
  ingestionJobId,
  sleep,
}) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const { ingestionJob } = await bedrock.send(
      new commands.GetIngestionJobCommand({
        knowledgeBaseId,
        dataSourceId,
        ingestionJobId,
      }),
    );
    if (ingestionJob.status === "COMPLETE") return ingestionJob;
    if (ingestionJob.status === "FAILED" || ingestionJob.status === "STOPPED")
      throw new Error(
        `Ingestão ${ingestionJobId} terminou como ${ingestionJob.status}: ${(ingestionJob.failureReasons ?? []).join("; ")}`,
      );
    await sleep(10_000);
  }
  throw new Error(`Ingestão ${ingestionJobId} não terminou em 8 minutos.`);
}

export async function onEvent(event, deps) {
  if (event.RequestType === "Delete")
    return { PhysicalResourceId: event.PhysicalResourceId };
  const props = event.ResourceProperties;
  const PhysicalResourceId = `conhecimento-${digest(props.Catalog + props.Origin)}`;
  const { s3, bedrock, commands, sleep } = deps ?? (await defaultDeps());
  const result = await syncKnowledge({
    s3,
    bedrock,
    commands,
    bucket: props.BucketName,
    knowledgeBaseId: props.KnowledgeBaseId,
    dataSourceId: props.DataSourceId,
    catalog: JSON.parse(props.Catalog),
    origin: props.Origin,
    sleep,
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
  const {
    BedrockAgentClient,
    StartIngestionJobCommand,
    GetIngestionJobCommand,
  } = await import("@aws-sdk/client-bedrock-agent");
  return {
    s3: new S3Client({}),
    bedrock: new BedrockAgentClient({}),
    commands: {
      PutObjectCommand,
      ListObjectsV2Command,
      DeleteObjectsCommand,
      StartIngestionJobCommand,
      GetIngestionJobCommand,
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

export const handler = (event) => onEvent(event);
