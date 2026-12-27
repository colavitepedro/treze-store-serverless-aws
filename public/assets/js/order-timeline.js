export const TIMELINE_STEPS = [
  {
    status: "processing",
    title: "Pedido registrado",
    description: "Seu pedido chegou e está sendo conferido.",
  },
  {
    status: "received",
    title: "Pedido recebido",
    description:
      "Pedido confirmado. A loja combina pagamento e entrega com você.",
  },
];

export function buildTimeline(order) {
  const history = Array.isArray(order?.history) ? order.history : [];
  const times = new Map(
    history
      .filter((entry) => entry && typeof entry.status === "string")
      .map((entry) => [entry.status, entry.at ?? null]),
  );
  if (!times.has("processing") && order?.createdAt)
    times.set("processing", order.createdAt);
  if (!times.has("received") && order?.processedAt)
    times.set("received", order.processedAt);
  return TIMELINE_STEPS.map((step) => ({
    ...step,
    at: times.get(step.status) ?? null,
    done: times.has(step.status),
  }));
}
