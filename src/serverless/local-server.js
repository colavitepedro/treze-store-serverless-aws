import { createServer } from "node:http";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createSiteHandler } from "./site.js";
import { createHttpHandler } from "./http.js";
import { createMemoryStore } from "./memory-store.js";
import { createPublisher } from "./events/publish-order-created.js";
import { createProcessor } from "./events/process-order.js";

const BODY_MAX = 100 * 1024;

function json(res, status, error, code) {
  res.writeHead(status, {
    "cache-control": "no-store",
    "content-type": "application/json; charset=utf-8",
  });
  res.end(JSON.stringify({ error, code }));
}

async function apiRequest(req, res, url, httpHandler) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > BODY_MAX) {
      req.resume();
      return json(
        res,
        413,
        "Corpo da requisição muito grande.",
        "BODY_TOO_LARGE",
      );
    }
    chunks.push(chunk);
  }
  const result = await httpHandler({
    version: "2.0",
    rawPath: url.pathname,
    queryStringParameters: Object.fromEntries(url.searchParams),
    headers: Object.fromEntries(
      Object.entries(req.headers).map(([k, v]) => [
        k,
        Array.isArray(v) ? v.join(",") : v,
      ]),
    ),
    cookies: req.headers.cookie ? [req.headers.cookie] : [],
    body: bytes ? Buffer.concat(chunks).toString("utf8") : undefined,
    requestContext: { http: { method: req.method }, requestId: randomUUID() },
  });
  if (result.cookies) res.setHeader("set-cookie", result.cookies);
  res.writeHead(result.statusCode, result.headers);
  res.end(req.method === "HEAD" ? undefined : result.body);
}

export async function startLocalServer({
  port = 43100,
  autoProcess = true,
  logger = console,
  assistant,
} = {}) {
  const store = createMemoryStore();
  const catalog = JSON.parse(
    await readFile(
      new URL("../../public/products.json", import.meta.url),
      "utf8",
    ),
  );
  const queue = [];
  const failedMessages = [];
  const streamPending = [];
  let sequence = 0;
  let busy;
  const publisher = createPublisher({
    eventBusName: "local-emulated-bus",
    logger,
    eventBridge: {
      async send(command) {
        const entries = command.input.Entries;
        for (const entry of entries) {
          queue.push({
            messageId: `local-${randomUUID()}`,
            body: JSON.stringify({
              source: entry.Source,
              "detail-type": entry.DetailType,
              detail: JSON.parse(entry.Detail),
            }),
            attempts: 0,
          });
        }
        return {
          FailedEntryCount: 0,
          Entries: entries.map(() => ({ EventId: `local-${randomUUID()}` })),
        };
      },
    },
  });
  const processor = createProcessor({ store, logger });
  async function drain() {
    const inserts = store.takeOrderInserts();
    streamPending.push(
      ...inserts.map((order) => ({
        eventName: "INSERT",
        dynamodb: {
          SequenceNumber: String(++sequence),
          NewImage: Object.fromEntries(
            ["id", "entityType", "eventId", "createdAt", "correlationId"].map(
              (key) => [key, { S: order[key] }],
            ),
          ),
        },
      })),
    );
    const records = streamPending.splice(0);
    const publication = await publisher({ Records: records });
    const failedSequences = new Set(
      publication.batchItemFailures.map((r) => r.itemIdentifier),
    );
    streamPending.push(
      ...records.filter((r) => failedSequences.has(r.dynamodb.SequenceNumber)),
    );
    const messages = queue.splice(0);
    const result = await processor({ Records: messages });
    const failedIds = new Set(
      result.batchItemFailures.map((r) => r.itemIdentifier),
    );
    for (const message of messages.filter((m) => failedIds.has(m.messageId))) {
      message.attempts += 1;
      (message.attempts >= 5 ? failedMessages : queue).push(message);
    }
    return {
      published: records.length - failedSequences.size,
      processed: messages.length - failedIds.size,
      pending: queue.length + streamPending.length,
      failed: failedMessages.length,
    };
  }
  const drainEvents = () =>
    (busy ??= drain().finally(() => {
      busy = undefined;
    }));
  const publicDir = await realpath(
    fileURLToPath(new URL("../../public/", import.meta.url)),
  );
  const siteHandler = createSiteHandler({
    https: false,
    logger,
    async getObject(key) {
      try {
        const file = await realpath(path.join(publicDir, key));
        if (file.startsWith(publicDir + path.sep)) return await readFile(file);
      } catch (error) {
        if (!["ENOENT", "ENOTDIR", "EISDIR"].includes(error.code)) throw error;
      }
    },
  });
  let httpHandler;
  const server = createServer((req, res) => {
    (async () => {
      const url = new URL(req.url, "http://localhost");
      if (url.pathname === "/api" || url.pathname.startsWith("/api/"))
        await apiRequest(req, res, url, httpHandler);
      else {
        const result = await siteHandler({
          rawPath: url.pathname,
          requestContext: { http: { method: req.method } },
        });
        res.writeHead(result.statusCode, result.headers);
        res.end(
          Buffer.from(result.body, result.isBase64Encoded ? "base64" : "utf8"),
        );
      }
    })().catch((error) => {
      if (res.headersSent) return res.destroy();
      if (error instanceof URIError || error.code === "ERR_INVALID_URL")
        return json(res, 400, "Endereço inválido.", "INVALID_URL");
      logger.error?.({ code: "LOCAL_HTTP_FAILURE" });
      json(res, 500, "Falha no servidor local.", "LOCAL_HTTP_FAILURE");
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const actualPort = server.address().port;
  const url = `http://127.0.0.1:${actualPort}`;
  httpHandler = createHttpHandler({
    store,
    catalog,
    secure: false,
    allowedOrigins: [url, `http://localhost:${actualPort}`],
    mode: "serverless-local",
    logger,
    ...(assistant ? { assistant } : {}),
  });
  const timer = autoProcess
    ? setInterval(() => {
        drainEvents().catch(() =>
          logger.error?.({ code: "LOCAL_EVENT_FAILURE" }),
        );
      }, 500)
    : undefined;
  timer?.unref();
  return {
    url,
    drainEvents,
    async close() {
      clearInterval(timer);
      if (busy) await busy;
      server.closeIdleConnections();
      await new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}
