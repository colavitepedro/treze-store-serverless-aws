export function createPublisher({
  eventBridge,
  eventBusName,
  logger = console,
}) {
  if (typeof eventBusName !== "string" || !eventBusName.trim()) {
    throw new Error("EVENT_BUS_NAME_REQUIRED");
  }
  return async function publishOrderCreated(event) {
    const { PutEventsCommand } = await import("@aws-sdk/client-eventbridge");
    const batchItemFailures = [];
    for (const record of event.Records) {
      const image = record.dynamodb?.NewImage;
      if (record.eventName !== "INSERT" || image?.entityType?.S !== "Order")
        continue;
      try {
        for (const key of ["id", "eventId", "createdAt", "correlationId"]) {
          const attribute = image[key];
          if (
            typeof attribute?.S !== "string" ||
            !attribute.S.trim() ||
            Object.keys(attribute).length !== 1
          )
            throw new Error("INVALID_ORDER_IMAGE");
        }
        const result = await eventBridge.send(
          new PutEventsCommand({
            Entries: [
              {
                EventBusName: eventBusName,
                Source: "treze.orders",
                DetailType: "OrderCreated",
                Detail: JSON.stringify({
                  eventId: image.eventId.S,
                  schemaVersion: 1,
                  orderId: image.id.S,
                  occurredAt: image.createdAt.S,
                  correlationId: image.correlationId.S,
                }),
              },
            ],
          }),
        );
        const entry = result?.Entries?.[0];
        if (
          result?.FailedEntryCount !== 0 ||
          !Array.isArray(result?.Entries) ||
          result.Entries.length !== 1 ||
          typeof entry?.EventId !== "string" ||
          !entry.EventId.trim() ||
          entry.ErrorCode !== undefined ||
          entry.ErrorMessage !== undefined
        )
          throw new Error("PUBLICATION_FAILED");
        logger.info?.({
          code: "ORDER_EVENT_PUBLISHED",
          orderId: image.id.S,
          eventId: image.eventId.S,
          correlationId: image.correlationId.S,
        });
      } catch {
        logger.warn?.({ code: "PUBLICATION_FAILED" });
        batchItemFailures.push({
          itemIdentifier: record.dynamodb.SequenceNumber,
        });
      }
    }
    return { batchItemFailures };
  };
}

let runtime;
export async function handler(event) {
  if (!runtime) {
    const { EventBridgeClient } = await import("@aws-sdk/client-eventbridge");
    runtime = createPublisher({
      eventBridge: new EventBridgeClient({}),
      eventBusName: process.env.EVENT_BUS_NAME,
    });
  }
  return runtime(event);
}
