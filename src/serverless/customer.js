import { orderNumberFor, serializeOrder } from "./commerce.js";
import { CommerceError, hash } from "./security.js";

export const PAGE_SIZE = 10;
export const ORDER_OWNER_INDEX = "ByOwnerCreatedAt";
export const ORDER_NUMBER_INDEX = "ByOrderNumber";
const orderNumberPattern = /^[A-F0-9]{8}$/;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const orderIdPattern = /^ord_[a-f0-9]{64}$/;
const reviewKeyPattern = /^review#[a-f0-9]{64}$/;
const datePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function parseCursor(raw, valid) {
  if (raw === undefined) return undefined;
  try {
    if (!/^[A-Za-z0-9_-]{1,256}$/.test(raw)) throw new Error();
    const data = Buffer.from(raw, "base64url");
    if (data.toString("base64url") !== raw) throw new Error();
    const value = JSON.parse(data.toString("utf8"));
    if (valid(value)) return value;
  } catch {}
  throw new CommerceError(
    "Página inválida. Atualize a lista.",
    400,
    "INVALID_CURSOR",
  );
}

function cursorFor(value) {
  return value
    ? Buffer.from(JSON.stringify(value)).toString("base64url")
    : null;
}

export async function lookupOrder(store, input) {
  const number = String(input?.number ?? "")
    .replace(/[^0-9a-f]/gi, "")
    .toUpperCase();
  const email = String(input?.email ?? "")
    .trim()
    .toLowerCase();
  if (
    !orderNumberPattern.test(number) ||
    email.length > 254 ||
    !emailPattern.test(email)
  )
    throw new CommerceError(
      "Informe o número do pedido e o e-mail usados na compra.",
      422,
      "INVALID_LOOKUP",
    );
  const ids = await store.findOrdersByNumber(number);
  let match;
  for (const id of new Set(ids)) {
    const order = await store.getOrder(id);
    if (
      order &&
      (order.orderNumber ?? orderNumberFor(order.id)) === number &&
      String(order.customer?.email ?? "")
        .trim()
        .toLowerCase() === email
    ) {
      if (match) {
        match = undefined;
        break;
      }
      match = order;
    }
  }
  if (match) {
    const { customer, cartId, ...summary } = serializeOrder(match);
    return summary;
  }
  throw new CommerceError(
    "Pedido não encontrado para este número e e-mail.",
    404,
    "ORDER_NOT_FOUND",
  );
}

export async function listOrders(store, ownerId, cursor) {
  const after = parseCursor(
    cursor,
    (v) =>
      Array.isArray(v) &&
      v.length === 2 &&
      typeof v[0] === "string" &&
      datePattern.test(v[0]) &&
      typeof v[1] === "string" &&
      orderIdPattern.test(v[1]),
  );
  const page = await store.queryOrders(ownerId, after);
  const orders = await Promise.all(
    page.items.map(async ({ id, status, createdAt, itemCount, totalCents }) => {
      if (itemCount === undefined) {
        const order = await store.getOrder(id);
        if (order?.ownerId !== ownerId) return null;
        itemCount = order.items.reduce((sum, item) => sum + item.quantity, 0);
      }
      return { id, status, createdAt, itemCount, total: totalCents / 100 };
    }),
  );
  return {
    orders: orders.filter(Boolean),
    nextCursor: cursorFor(page.after),
  };
}

const publicReview = ({ rating, comment, createdAt }) => ({
  rating,
  comment,
  createdAt,
});

export async function listReviews(store, productId, cursor) {
  const after = parseCursor(
    cursor,
    (v) => typeof v === "string" && reviewKeyPattern.test(v),
  );
  const [page, summary] = await Promise.all([
    store.queryReviews(productId, after),
    store.getReviewSummary(productId),
  ]);
  const count = summary?.ratingCount ?? 0;
  return {
    summary: {
      count,
      average: count ? Math.round((summary.ratingSum / count) * 10) / 10 : null,
    },
    reviews: page.items.map(publicReview),
    nextCursor: cursorFor(page.after),
  };
}

export async function submitReview(store, ownerId, productId, input, now) {
  const { orderId, rating, comment = "" } = input;
  if (
    typeof orderId !== "string" ||
    !orderIdPattern.test(orderId) ||
    !Number.isInteger(rating) ||
    rating < 1 ||
    rating > 5 ||
    typeof comment !== "string" ||
    comment.trim().length > 280
  )
    throw new CommerceError(
      "Informe uma nota de 1 a 5 e um comentário de até 280 caracteres.",
      422,
      "INVALID_REVIEW",
    );
  const order = await store.getOrder(orderId);
  if (
    order?.ownerId !== ownerId ||
    order.status !== "received" ||
    !order.items.some((item) => item.productId === productId)
  )
    throw new CommerceError(
      "Só é possível avaliar itens de um pedido recebido da sua sessão.",
      403,
      "REVIEW_NOT_ELIGIBLE",
    );
  const review = {
    productId,
    reviewKey: `review#${hash(`${productId}:${ownerId}`)}`,
    rating,
    comment: comment.trim(),
    createdAt: now().toISOString(),
  };
  if (await store.putReviewAndIncrement(review))
    return { created: true, review: publicReview(review) };
  const existing = await store.getReview(productId, review.reviewKey);
  if (existing?.rating === rating && existing.comment === review.comment)
    return { created: false, review: publicReview(existing) };
  throw new CommerceError(
    "Este produto já foi avaliado nesta sessão.",
    409,
    "REVIEW_ALREADY_EXISTS",
  );
}
