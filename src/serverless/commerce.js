import { randomUUID } from "node:crypto";
import { normalizeCustomer } from "../models/order.model.js";
import { validateQuantity } from "../models/cart.model.js";
import { CommerceError, hash } from "./security.js";

const MAX_DISTINCT_ITEMS = 30;
export const cents = (value) => Math.round(value * 100);

export function serializeCart(cart) {
  const items = cart.items.map(({ priceCents, ...item }) => ({
    ...item,
    price: priceCents / 100,
    lineTotal: (priceCents * item.quantity) / 100,
  }));
  const totalCents = cart.items.reduce(
    (sum, item) => sum + item.priceCents * item.quantity,
    0,
  );
  return {
    id: cart.id,
    version: cart.version,
    items,
    itemCount: items.reduce((sum, item) => sum + item.quantity, 0),
    subtotal: totalCents / 100,
    total: totalCents / 100,
    currency: "BRL",
  };
}

export const orderNumberFor = (id) =>
  String(id).replace(/^ord_/, "").slice(0, 8).toUpperCase();

export function serializeOrder(order) {
  const summary = serializeCart({
    id: order.id,
    version: undefined,
    items: order.items,
  });
  delete summary.version;
  return {
    ...summary,
    cartId: order.cartId,
    number: order.orderNumber ?? orderNumberFor(order.id),
    status: order.status,
    customer: structuredClone(order.customer),
    delivery: order.delivery,
    createdAt: order.createdAt,
    history: order.history ?? [],
    ...(order.processedAt ? { processedAt: order.processedAt } : {}),
  };
}

export class CommerceService {
  constructor({
    store,
    catalog,
    now = () => new Date(),
    idFactory = randomUUID,
  }) {
    this.store = store;
    this.catalog = catalog;
    this.now = now;
    this.idFactory = idFactory;
  }
  async createCart(ownerId) {
    const cart = {
      id: this.idFactory(),
      ownerId,
      version: 0,
      items: [],
      expiresAt: Math.floor(this.now().getTime() / 1000) + 7 * 86400,
    };
    await this.store.insertCart(cart);
    return serializeCart(cart);
  }
  async ownedCart(ownerId, id) {
    const cart = await this.store.getCart(id);
    if (
      !cart ||
      cart.ownerId !== ownerId ||
      cart.expiresAt <= Math.floor(this.now().getTime() / 1000)
    ) {
      throw new CommerceError(
        "Carrinho não encontrado.",
        404,
        "CART_NOT_FOUND",
      );
    }
    return cart;
  }
  async getCart(ownerId, id) {
    return serializeCart(await this.ownedCart(ownerId, id));
  }
  async checkout(ownerId, key, input = {}, correlationId = this.idFactory()) {
    if (typeof key !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(key)) {
      throw new CommerceError(
        "Informe uma Idempotency-Key válida.",
        400,
        "IDEMPOTENCY_REQUIRED",
      );
    }
    if (
      typeof input.cartId !== "string" ||
      !input.cartId ||
      input.cartId.length > 128
    ) {
      throw new CommerceError("Carrinho inválido.", 422, "INVALID_CART");
    }
    if (!Number.isSafeInteger(input.cartVersion) || input.cartVersion < 0) {
      throw new CommerceError(
        "Informe a versão do carrinho exibida no checkout.",
        422,
        "INVALID_CART_VERSION",
      );
    }
    if (
      !input.customer ||
      typeof input.customer !== "object" ||
      Array.isArray(input.customer)
    ) {
      throw new CommerceError(
        "Dados do cliente inválidos.",
        422,
        "INVALID_CUSTOMER",
      );
    }
    const customer = normalizeCustomer(input.customer);
    if (customer.email.length > 254)
      throw new CommerceError("E-mail muito longo.", 422, "INVALID_CUSTOMER");
    const requestHash = hash(
      JSON.stringify({
        cartId: input.cartId,
        cartVersion: input.cartVersion,
        customer,
      }),
    );
    const id = `ord_${hash(`${ownerId}:${key}`)}`;
    const existing = await this.store.getOrder(id);
    const replay = (order) => {
      if (order.ownerId !== ownerId || order.requestHash !== requestHash) {
        throw new CommerceError(
          "Chave reutilizada com dados diferentes.",
          409,
          "IDEMPOTENCY_CONFLICT",
        );
      }
      return { created: false, order: serializeOrder(order) };
    };
    if (existing) return replay(existing);
    const cart = await this.ownedCart(ownerId, input.cartId);
    if (cart.version !== input.cartVersion) {
      const concurrent = await this.store.getOrder(id);
      if (concurrent) return replay(concurrent);
      throw new CommerceError(
        "O carrinho mudou. Revise os itens antes de confirmar.",
        409,
        "CART_CHANGED",
      );
    }
    if (!cart.items.length)
      throw new CommerceError(
        "Adicione pelo menos um item ao carrinho.",
        422,
        "EMPTY_CART",
      );
    let priceChanged = false;
    for (const item of cart.items) {
      const product = this.catalog.find((p) => p.id === item.productId);
      if (!product)
        throw new CommerceError(
          "Um produto não está mais disponível.",
          409,
          "PRODUCT_UNAVAILABLE",
        );
      if (item.priceCents !== cents(product.price)) {
        item.priceCents = cents(product.price);
        priceChanged = true;
      }
    }
    if (priceChanged) {
      const previous = cart.version++;
      await this.store.saveCart(cart, previous);
      throw new CommerceError(
        "Os preços mudaram. Revise o carrinho.",
        409,
        "PRICE_CHANGED",
      );
    }
    const createdAt = this.now().toISOString();
    const order = {
      id,
      orderNumber: orderNumberFor(id),
      entityType: "Order",
      ownerId,
      cartId: cart.id,
      cartVersion: cart.version,
      requestHash,
      customer,
      items: structuredClone(cart.items),
      itemCount: cart.items.reduce((sum, item) => sum + item.quantity, 0),
      status: "processing",
      history: [{ status: "processing", at: createdAt }],
      totalCents: cart.items.reduce(
        (sum, item) => sum + item.priceCents * item.quantity,
        0,
      ),
      currency: "BRL",
      delivery: "A combinar com você",
      createdAt,
      eventId: `order.created:${id}:v1`,
      correlationId,
    };
    try {
      await this.store.createOrderAndClearCart(order, input.cartVersion);
    } catch (error) {
      if (error.statusCode === 409) {
        const concurrent = await this.store.getOrder(id);
        if (concurrent) return replay(concurrent);
      }
      throw error;
    }
    return { created: true, order: serializeOrder(order) };
  }
  async getOrder(ownerId, id) {
    const order = await this.store.getOrder(id);
    if (!order || order.ownerId !== ownerId)
      throw new CommerceError("Pedido não encontrado.", 404, "ORDER_NOT_FOUND");
    return serializeOrder(order);
  }
  async mutateCart(ownerId, id, operation, productId, quantity) {
    const cart = await this.ownedCart(ownerId, id);
    const expected = cart.version;
    const index = cart.items.findIndex((item) => item.productId === productId);
    if (operation === "clear") cart.items = [];
    else if (operation === "remove") {
      if (index < 0)
        throw new CommerceError(
          "Item não encontrado no carrinho.",
          404,
          "ITEM_NOT_FOUND",
        );
      cart.items.splice(index, 1);
    } else {
      validateQuantity(quantity);
      if (operation === "add") {
        const product = this.catalog.find((p) => p.id === productId);
        if (!product)
          throw new CommerceError(
            "Produto não encontrado.",
            404,
            "PRODUCT_NOT_FOUND",
          );
        if (index >= 0) {
          validateQuantity(cart.items[index].quantity + quantity);
          cart.items[index].quantity += quantity;
        } else {
          if (cart.items.length >= MAX_DISTINCT_ITEMS)
            throw new CommerceError(
              "Limite de itens distintos atingido.",
              422,
              "CART_LIMIT",
            );
          cart.items.push({
            productId,
            name: product.name,
            image: product.image,
            fallbackImage: product.fallbackImage,
            priceCents: cents(product.price),
            quantity,
          });
        }
      } else if (operation === "update") {
        if (index < 0)
          throw new CommerceError(
            "Item não encontrado no carrinho.",
            404,
            "ITEM_NOT_FOUND",
          );
        cart.items[index].quantity = quantity;
      } else throw new CommerceError("Operação inválida.", 400);
    }
    cart.version += 1;
    await this.store.saveCart(cart, expected);
    return serializeCart(cart);
  }
}
