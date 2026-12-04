import { apiRequest } from "./api.js";

const CART_ID_KEY = "treze-cart-id";
const CART_CACHE_KEY = "treze-cart-cache";

let cartState = { ...readCachedCart(), id: null };
let remoteId;
try {
  remoteId = localStorage.getItem(CART_ID_KEY);
} catch {}
let initializationPromise;
let creationPromise;
let ownershipEpoch = 0;
let operationQueue = Promise.resolve();

function forgetCart() {
  ownershipEpoch++;
  initializationPromise = undefined;
  saveCart(emptyCart());
}

function serialize(operation) {
  const result = operationQueue.then(operation);
  operationQueue = result.catch(() => {});
  return result;
}

function emptyCart(id = null) {
  return {
    id,
    items: [],
    itemCount: 0,
    subtotal: 0,
    total: 0,
    currency: "BRL",
  };
}

function readCachedCart() {
  try {
    const cachedCart = JSON.parse(
      localStorage.getItem(CART_CACHE_KEY) ?? "null",
    );
    if (cachedCart && Array.isArray(cachedCart.items)) return cachedCart;

    const legacyItems = JSON.parse(localStorage.getItem("treze-cart") ?? "[]");
    if (!Array.isArray(legacyItems)) return emptyCart();

    return {
      ...emptyCart(),
      items: legacyItems.map((item) => ({
        productId: item.productId ?? item.id,
        name: item.name,
        price: item.price,
        image: item.image,
        fallbackImage: item.fallbackImage,
        quantity: item.quantity,
        lineTotal: item.price * item.quantity,
      })),
      itemCount: legacyItems.reduce(
        (total, item) => total + Number(item.quantity || 0),
        0,
      ),
      subtotal: legacyItems.reduce(
        (total, item) => total + item.price * item.quantity,
        0,
      ),
      total: legacyItems.reduce(
        (total, item) => total + item.price * item.quantity,
        0,
      ),
    };
  } catch {
    return emptyCart();
  }
}

function saveCart(cart) {
  cartState = cart;
  remoteId = cart.id;
  try {
    if (cart.id) localStorage.setItem(CART_ID_KEY, cart.id);
    else localStorage.removeItem(CART_ID_KEY);
    localStorage.setItem(CART_CACHE_KEY, JSON.stringify(cart));
    localStorage.removeItem("treze-cart");
  } catch {}
  window.dispatchEvent(new CustomEvent("cart:updated", { detail: cart }));
}

function createRemoteCart() {
  creationPromise ??= apiRequest("/api/carts", { method: "POST", body: "{}" })
    .then((cart) => {
      saveCart(cart);
      return cart;
    })
    .finally(() => {
      creationPromise = undefined;
    });
  return creationPromise;
}

async function getRemoteCart() {
  if (!remoteId) {
    const cart = emptyCart();
    saveCart(cart);
    return cart;
  }
  try {
    const cart = await apiRequest(`/api/carts/${encodeURIComponent(remoteId)}`);
    saveCart(cart);
    return cart;
  } catch (error) {
    if (error.status === 401 || error.code === "CART_NOT_FOUND") forgetCart();
    if (error.code === "CART_NOT_FOUND") return cartState;
    throw error;
  }
}

export function initializeCart() {
  initializationPromise ??= serialize(getRemoteCart).catch((error) => {
    initializationPromise = undefined;
    throw error;
  });
  return initializationPromise;
}

export function refreshCart() {
  initializationPromise = serialize(getRemoteCart).catch((error) => {
    initializationPromise = undefined;
    throw error;
  });
  return initializationPromise;
}

export function getCart() {
  return cartState.items;
}

export function getCartSummary() {
  return cartState;
}

async function mutateCart(method, suffix = "", body, create = true) {
  const epoch = ownershipEpoch;
  await initializeCart();
  return serialize(async () => {
    if (epoch !== ownershipEpoch) {
      const error = new Error("O carrinho mudou de sessão. Tente novamente.");
      error.status = 401;
      error.code = "CART_SESSION_CHANGED";
      throw error;
    }
    try {
      if (!remoteId && !create) return cartState;
      const cartId = remoteId ?? (await createRemoteCart()).id;
      const cart = await apiRequest(
        `/api/carts/${encodeURIComponent(cartId)}${suffix}`,
        {
          method,
          ...(body ? { body: JSON.stringify(body) } : {}),
        },
      );
      saveCart(cart);
      return cart;
    } catch (error) {
      if (error.status === 401 || error.code === "CART_NOT_FOUND") forgetCart();
      if (
        error.status === 409 ||
        (error.status === 404 && !error.code?.startsWith("CART_"))
      ) {
        await getRemoteCart().catch(() => {});
      }
      throw error;
    }
  });
}

export function addToCart(product, quantity = 1) {
  return mutateCart("POST", "/items", { productId: product.id, quantity });
}

export function updateCartItem(id, quantity) {
  return mutateCart("PATCH", `/items/${encodeURIComponent(id)}`, { quantity });
}

export function removeFromCart(id) {
  return mutateCart("DELETE", `/items/${encodeURIComponent(id)}`);
}

export function clearCart() {
  return mutateCart("DELETE", "", undefined, false);
}

export function getCartCount(cart = cartState.items) {
  return cart.reduce((total, item) => total + item.quantity, 0);
}

export function getCartTotal(cart = cartState.items) {
  return cart.reduce((total, item) => total + item.price * item.quantity, 0);
}
