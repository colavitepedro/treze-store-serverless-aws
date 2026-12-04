import { PAGE_SIZE } from "./customer.js";
import { CommerceError } from "./security.js";

export function createMemoryStore() {
  const carts = new Map();
  const orders = new Map();
  const pendingInserts = [];
  const reviews = new Map();
  const summaries = new Map();
  const copy = (value) => (value == null ? null : structuredClone(value));
  return {
    async insertCart(cart) {
      if (carts.has(cart.id))
        throw new CommerceError(
          "Conflito de carrinho.",
          409,
          "VERSION_CONFLICT",
        );
      carts.set(cart.id, copy(cart));
    },
    async getCart(id) {
      return copy(carts.get(id));
    },
    async getOrder(id) {
      return copy(orders.get(id));
    },
    async findOrdersByNumber(orderNumber) {
      return [...orders.values()]
        .filter((order) => order.orderNumber === orderNumber)
        .map((order) => order.id);
    },
    async queryOrders(ownerId, after) {
      const compare = (a, b) =>
        b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);
      const rows = [...orders.values()]
        .filter(
          (order) =>
            order.ownerId === ownerId &&
            (!after ||
              compare(order, { createdAt: after[0], id: after[1] }) > 0),
        )
        .sort(compare);
      const items = rows.slice(0, PAGE_SIZE);
      const last = items.at(-1);
      return {
        items: items.map(copy),
        after: rows.length > PAGE_SIZE ? [last.createdAt, last.id] : undefined,
      };
    },
    async queryReviews(productId, after) {
      const rows = [...(reviews.get(productId)?.values() ?? [])]
        .filter((r) => !after || r.reviewKey > after)
        .sort((a, b) => a.reviewKey.localeCompare(b.reviewKey));
      const items = rows.slice(0, PAGE_SIZE);
      return {
        items: items.map(copy),
        after: rows.length > PAGE_SIZE ? items.at(-1).reviewKey : undefined,
      };
    },
    async getReviewSummary(productId) {
      return copy(summaries.get(productId));
    },
    async getReview(productId, reviewKey) {
      return copy(reviews.get(productId)?.get(reviewKey));
    },
    async putReviewAndIncrement(review) {
      const { productId, reviewKey, rating } = review;
      if (!reviews.has(productId)) reviews.set(productId, new Map());
      const productReviews = reviews.get(productId);
      if (productReviews.has(reviewKey)) return false;
      const previous = summaries.get(productId) ?? {
        ratingCount: 0,
        ratingSum: 0,
      };
      productReviews.set(reviewKey, copy(review));
      summaries.set(productId, {
        ratingCount: previous.ratingCount + 1,
        ratingSum: previous.ratingSum + rating,
      });
      return true;
    },
    async createOrderAndClearCart(order, expectedVersion) {
      const cart = carts.get(order.cartId);
      if (
        orders.has(order.id) ||
        !cart ||
        cart.ownerId !== order.ownerId ||
        cart.version !== expectedVersion ||
        !cart.items.length
      ) {
        throw new CommerceError(
          "O carrinho foi alterado. Atualize a página.",
          409,
          "VERSION_CONFLICT",
        );
      }

      orders.set(order.id, copy(order));
      carts.set(cart.id, {
        ...copy(cart),
        items: [],
        version: cart.version + 1,
      });
      pendingInserts.push(copy(order));
    },
    takeOrderInserts() {
      return pendingInserts.splice(0).map(copy);
    },
    async completeOrder(orderId, eventId, processedAt) {
      const order = orders.get(orderId);
      if (order?.status === "received" && order.processedEventId === eventId)
        return copy(order);
      if (
        !order ||
        order.status !== "processing" ||
        order.eventId !== eventId
      ) {
        throw new CommerceError(
          "Estado de processamento incompatível.",
          409,
          "ORDER_STATE_CONFLICT",
        );
      }
      const completed = {
        ...order,
        status: "received",
        processedEventId: eventId,
        processedAt,
        history: [
          ...(order.history ?? []),
          { status: "received", at: processedAt },
        ],
      };
      orders.set(orderId, completed);
      return copy(completed);
    },
    async saveCart(cart, expectedVersion) {
      const current = carts.get(cart.id);
      if (
        !current ||
        current.version !== expectedVersion ||
        current.ownerId !== cart.ownerId
      ) {
        throw new CommerceError(
          "O carrinho foi alterado. Atualize a página.",
          409,
          "VERSION_CONFLICT",
        );
      }
      carts.set(cart.id, copy(cart));
    },
  };
}
