import test from "node:test";
import assert from "node:assert/strict";
import { buildTimeline } from "../public/assets/js/order-timeline.js";

test("mostra o registro concluído e o recebimento pendente", () => {
  const steps = buildTimeline({
    status: "processing",
    createdAt: "2026-11-27T18:35:00.000Z",
    history: [{ status: "processing", at: "2026-11-27T18:35:00.000Z" }],
  });
  assert.deepEqual(
    steps.map(({ status, done, at }) => ({ status, done, at })),
    [
      {
        status: "processing",
        done: true,
        at: "2026-11-27T18:35:00.000Z",
      },
      { status: "received", done: false, at: null },
    ],
  );
});

test("usa o histórico completo quando o pedido foi recebido", () => {
  const steps = buildTimeline({
    status: "received",
    createdAt: "2026-11-27T18:35:00.000Z",
    processedAt: "2026-11-27T18:36:10.000Z",
    history: [
      { status: "processing", at: "2026-11-27T18:35:00.000Z" },
      { status: "received", at: "2026-11-27T18:36:10.000Z" },
    ],
  });
  assert.ok(steps.every((step) => step.done));
  assert.equal(steps[1].at, "2026-11-27T18:36:10.000Z");
});

test("cobre pedidos antigos sem histórico gravado", () => {
  const steps = buildTimeline({
    status: "received",
    createdAt: "2026-11-27T18:35:00.000Z",
    processedAt: "2026-11-27T18:36:10.000Z",
  });
  assert.equal(steps[0].done, true);
  assert.equal(steps[1].done, true);
});
