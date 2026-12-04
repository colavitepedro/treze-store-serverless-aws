function nonemptyString(value) {
  return (
    typeof value === "string" && value.length > 0 && value.trim() === value
  );
}

function validDetail(envelope) {
  const detail = envelope?.detail;
  return (
    envelope?.source === "treze.orders" &&
    envelope["detail-type"] === "OrderCreated" &&
    detail?.schemaVersion === 1 &&
    nonemptyString(detail.orderId) &&
    detail.eventId === `order.created:${detail.orderId}:v1` &&
    nonemptyString(detail.correlationId) &&
    typeof detail.occurredAt === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
      detail.occurredAt,
    ) &&
    Number.isFinite(Date.parse(detail.occurredAt)) &&
    new Date(`${detail.occurredAt.slice(0, 10)}T00:00:00.000Z`)
      .toISOString()
      .slice(0, 10) === detail.occurredAt.slice(0, 10)
  );
}

function validSnapshot(order, detail) {
  if (
    !order ||
    order.id !== detail.orderId ||
    order.eventId !== detail.eventId ||
    order.currency !== "BRL" ||
    !Number.isSafeInteger(order.totalCents) ||
    order.totalCents < 0 ||
    !Array.isArray(order.items) ||
    order.items.length === 0
  )
    return false;
  let total = 0;
  let quantity = 0;
  for (const item of order.items) {
    if (
      !item ||
      !Number.isSafeInteger(item.priceCents) ||
      item.priceCents < 0 ||
      !Number.isInteger(item.quantity) ||
      item.quantity < 1 ||
      item.quantity > 99
    )
      return false;
    const lineTotal = item.priceCents * item.quantity;
    if (
      !Number.isSafeInteger(lineTotal) ||
      (item.lineTotalCents !== undefined && item.lineTotalCents !== lineTotal)
    )
      return false;
    total += lineTotal;
    quantity += item.quantity;
    if (!Number.isSafeInteger(total)) return false;
  }
  return (
    order.totalCents === total &&
    (order.subtotalCents === undefined || order.subtotalCents === total) &&
    (order.itemCount === undefined || order.itemCount === quantity)
  );
}

export function createProcessor({
  store,
  now = () => new Date().toISOString(),
  logger = console,
}) {
  return async function processOrder(event) {
    const batchItemFailures = [];
    for (const record of event.Records) {
      try {
        const envelope = JSON.parse(record.body);
        if (!validDetail(envelope)) throw new Error("INVALID_EVENT");
        const { detail } = envelope;
        const order = await store.getOrder(detail.orderId);
        if (!validSnapshot(order, detail))
          throw new Error("INVALID_ORDER_SNAPSHOT");
        if (
          order.status === "received" &&
          order.processedEventId === detail.eventId
        )
          continue;
        if (order.status !== "processing")
          throw new Error("INVALID_ORDER_STATE");

        const processedAt = new Date(now()).toISOString();
        await store.completeOrder(detail.orderId, detail.eventId, processedAt);
        logger.info?.({
          code: "ORDER_PROCESSED",
          orderId: detail.orderId,
          eventId: detail.eventId,
          correlationId: order.correlationId ?? detail.correlationId,
        });
      } catch {
        logger.warn?.({ code: "ORDER_PROCESSING_FAILED" });
        batchItemFailures.push({ itemIdentifier: record.messageId });
      }
    }
    return { batchItemFailures };
  };
}

let runtime;
export async function handler(event) {
  if (!runtime) {
    const { createDynamoStore } = await import("../dynamodb-store.js");
    runtime = createProcessor({ store: await createDynamoStore() });
  }
  return runtime(event);
}
