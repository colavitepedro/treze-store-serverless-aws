import { apiRequest } from "./api.js";
import { orderStatusLabel } from "./order-status.js";
import { escapeHtml } from "./sanitize.js";
import { initializeCart, refreshCart } from "./cart.js";
import { formatCurrency } from "./site.js";

const content = document.querySelector("[data-checkout-content]");
const form = document.querySelector("[data-checkout-form]");
const itemsList = document.querySelector("[data-checkout-items]");
const totals = document.querySelectorAll("[data-checkout-total]");
const status = document.querySelector("[data-checkout-status]");
const success = document.querySelector("[data-checkout-success]");
const orderStatus = document.querySelector("[data-checkout-order-status]");
const empty = document.querySelector("[data-checkout-empty]");
const orderId = document.querySelector("[data-order-id]");
const orderLink = document.querySelector("[data-order-link]");
const submitButton = form.querySelector("[type=submit]");
const review = document.querySelector("[data-checkout-review]");
const reviewItems = document.querySelector("[data-review-items]");
const reviewName = document.querySelector("[data-review-name]");
const reviewEmail = document.querySelector("[data-review-email]");
const reviewPhone = document.querySelector("[data-review-phone]");
const reviewNote = document.querySelector("[data-review-note]");
const reviewNoteRow = document.querySelector("[data-review-note-row]");
const reviewTotal = document.querySelector("[data-review-total]");
const reviewBack = document.querySelector("[data-review-back]");
const formFields = [...form.querySelectorAll("input, textarea")];
const REVIEW_LABEL = 'Confirmar pedido <span aria-hidden="true">↗</span>';
const EDIT_LABEL = 'Continuar para revisão <span aria-hidden="true">↗</span>';
const ATTEMPT_KEY = "treze-order-attempt";
let submitting = false;
let confirmed = false;
let requiresReload = false;
let attempt;
let reviewedCart;
let reviewing = false;
let pendingCustomer = null;
try {
  const saved = JSON.parse(sessionStorage.getItem(ATTEMPT_KEY) ?? "null");
  if (
    saved &&
    typeof saved.key === "string" &&
    typeof saved.requestHash === "string" &&
    typeof saved.cartId === "string" &&
    Number.isSafeInteger(saved.version) &&
    saved.version >= 0
  )
    attempt = saved;
} catch {}

async function hash(value) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

async function prepareAttempt(cart, body) {
  const requestHash = await hash(body);
  if (cart.items.length === 0 && attempt?.cartId === cart.id) {
    if (attempt.requestHash !== requestHash)
      throw new Error(
        "Preencha os mesmos dados da tentativa anterior para recuperar a confirmação.",
      );
    return attempt;
  }
  if (!Number.isSafeInteger(cart.version) || cart.version < 0)
    throw new Error(
      "Não foi possível identificar a versão do carrinho. Recarregue a página.",
    );
  if (
    !attempt ||
    attempt.cartId !== cart.id ||
    attempt.version !== cart.version ||
    attempt.requestHash !== requestHash
  ) {
    attempt = {
      key: crypto.randomUUID(),
      cartId: cart.id,
      version: cart.version,
      requestHash,
    };
    try {
      sessionStorage.setItem(ATTEMPT_KEY, JSON.stringify(attempt));
    } catch {}
  }
  return attempt;
}

function showStatus(message = "") {
  status.textContent = message;
  status.hidden = !message;
}

function rememberOrder(orderId) {
  try {
    localStorage.setItem("treze-last-order-id", orderId);
  } catch {}
}

function clearAttempt() {
  attempt = undefined;
  try {
    sessionStorage.removeItem(ATTEMPT_KEY);
  } catch {}
}

function readCustomer() {
  const fields = Object.fromEntries(new FormData(form));
  return {
    name: String(fields.name ?? "").trim(),
    email: String(fields.email ?? "")
      .trim()
      .toLocaleLowerCase("pt-BR"),
    phone: String(fields.phone ?? "").trim(),
    note: String(fields.note ?? "").trim(),
  };
}

function openReview(customer) {
  if (!reviewedCart) return;
  pendingCustomer = customer;
  reviewItems.replaceChildren();
  reviewedCart.items.forEach((item) => {
    const row = document.createElement("div");
    row.className = "checkout-review__item";
    row.innerHTML = `
      <span>${escapeHtml(item.name)} × ${item.quantity}</span>
      <strong>${formatCurrency(item.lineTotal)}</strong>`;
    reviewItems.append(row);
  });
  reviewName.textContent = customer.name;
  reviewEmail.textContent = customer.email;
  reviewPhone.textContent = customer.phone;
  reviewNote.textContent = customer.note;
  reviewNoteRow.hidden = !customer.note;
  reviewTotal.textContent = formatCurrency(reviewedCart.total);
  review.hidden = false;
  reviewing = true;
  formFields.forEach((field) => {
    field.disabled = true;
  });
  submitButton.innerHTML = REVIEW_LABEL;
  review.scrollIntoView({ behavior: "smooth", block: "center" });
}

function closeReview() {
  reviewing = false;
  pendingCustomer = null;
  if (review) review.hidden = true;
  formFields.forEach((field) => {
    field.disabled = false;
  });
  submitButton.innerHTML = EDIT_LABEL;
}

function renderSummary(cart) {
  reviewedCart = cart;
  itemsList.replaceChildren();
  cart.items.forEach((item) => {
    const row = document.createElement("div");
    row.className = "checkout-item";
    row.innerHTML = `
      <div>
        <strong>${escapeHtml(item.name)}</strong>
        <span>${item.quantity} ${item.quantity === 1 ? "unidade" : "unidades"}</span>
      </div>
      <strong>${formatCurrency(item.lineTotal)}</strong>`;
    itemsList.append(row);
  });

  totals.forEach((element) => {
    element.textContent = formatCurrency(cart.total);
  });
}

async function createOrder(event) {
  event.preventDefault();
  if (submitting || confirmed || requiresReload) return;
  showStatus();

  if (!reviewing && !form.reportValidity()) return;

  const cart = reviewedCart;
  if (!cart) return;
  if (!cart.id || (cart.items.length === 0 && attempt?.cartId !== cart.id)) {
    content.hidden = true;
    empty.hidden = false;
    return;
  }

  if (!reviewing) {
    openReview(readCustomer());
    return;
  }
  const customer = pendingCustomer;
  if (!customer?.name || !customer?.email || !customer?.phone) {
    closeReview();
    showStatus("Confira os dados de contato antes de confirmar.");
    return;
  }

  submitting = true;
  submitButton.disabled = true;
  submitButton.textContent = "Confirmando pedido";

  try {
    const { key, version } = await prepareAttempt(
      cart,
      JSON.stringify({ cartId: cart.id, customer }),
    );
    const order = await apiRequest("/api/orders", {
      method: "POST",
      headers: { "Idempotency-Key": key },
      body: JSON.stringify({ cartId: cart.id, cartVersion: version, customer }),
    });
    confirmed = true;
    rememberOrder(order.id);
    clearAttempt();
    orderId.textContent = `#${order.id.slice(0, 8).toUpperCase()}`;
    orderLink.href = `/pedido.html?id=${encodeURIComponent(order.id)}`;
    content.hidden = true;
    success.hidden = false;
    if (orderStatus) orderStatus.textContent = orderStatusLabel(order.status);
    document.title =
      order.status === "received"
        ? "Pedido recebido | Trezê"
        : "Pedido registrado | Trezê";
    requestAnimationFrame(() => {
      success.scrollIntoView({ behavior: "smooth", block: "start" });
      success.focus({ preventScroll: true });
    });

    refreshCart().catch(() => {});
  } catch (error) {
    if (
      ["PRICE_CHANGED", "CART_CHANGED", "VERSION_CONFLICT"].includes(error.code)
    ) {
      clearAttempt();
      closeReview();
      try {
        const fresh = await refreshCart();
        if (fresh.id !== cart.id) throw new Error();
        renderSummary(fresh);
        if (!fresh.items.length) {
          content.hidden = true;
          empty.hidden = false;
        } else {
          showStatus(
            error.code === "PRICE_CHANGED"
              ? "O preço mudou. Revise o novo total antes de confirmar."
              : "O carrinho mudou. Revise os itens e o total antes de confirmar.",
          );
        }
      } catch {
        requiresReload = true;
        showStatus(
          "Não foi possível atualizar o carrinho. Recarregue a página antes de confirmar.",
        );
      }
    } else {
      showStatus(error.message);
    }
    submitting = false;
    submitButton.disabled = requiresReload;
    submitButton.innerHTML = reviewing ? REVIEW_LABEL : EDIT_LABEL;
  }
}

async function init() {
  try {
    const cart = await initializeCart();
    if (!cart.id || (cart.items.length === 0 && attempt?.cartId !== cart.id)) {
      content.hidden = true;
      empty.hidden = false;
      return;
    }
    renderSummary(cart);
    submitButton.innerHTML = EDIT_LABEL;
    content.hidden = false;
    if (cart.items.length === 0)
      showStatus(
        "Há uma tentativa pendente. Preencha os mesmos dados para recuperar a confirmação sem criar outro pedido.",
      );
  } catch (error) {
    showStatus(error.message);
    content.hidden = true;
  }
}

reviewBack?.addEventListener("click", closeReview);
form.addEventListener("submit", createOrder);
init();
