import { addToCart, initializeCart } from "./cart.js";
import { apiRequest } from "./api.js";
import { startOrderPolling } from "./order-polling.js";
import {
  formatOrderDate,
  orderItemsLabel,
  orderNumber,
  orderStatusLabel,
  orderStatusTone,
} from "./order-status.js";
import { buildTimeline } from "./order-timeline.js";
import { escapeHtml } from "./sanitize.js";
import { formatCurrency } from "./site.js";

const content = document.querySelector("[data-order-content]");
const title = document.querySelector("[data-order-title]");
const status = document.querySelector("[data-order-status]");
const feedback = document.querySelector("[data-order-feedback]");
const empty = document.querySelector("[data-order-empty]");
const items = document.querySelector("[data-order-items]");
const itemCount = document.querySelector("[data-order-item-count]");
const customer = document.querySelector("[data-order-customer]");
const email = document.querySelector("[data-order-email]");
const orderId = document.querySelector("[data-order-id]");
const delivery = document.querySelector("[data-order-delivery]");
const totals = document.querySelectorAll("[data-order-total]");
const timeline = document.querySelector("[data-order-timeline]");
const reorderButton = document.querySelector("[data-reorder]");
const retryButton = document.querySelector("[data-order-retry]");
const lookupNotice = document.querySelector("[data-lookup-notice]");
const LOOKUP_KEY = "treze-order:";
let currentOrder;

function showError(message) {
  feedback.textContent = message;
  feedback.hidden = false;
  content.hidden = true;
  empty.hidden = false;
  status.textContent = "Indisponível";
}

function readLookup(id) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(LOOKUP_KEY + id) ?? "null");
    if (saved?.id === id && Array.isArray(saved.items)) return saved;
  } catch {}
  return null;
}

function renderTimeline(order) {
  if (!timeline) return;
  timeline.replaceChildren();
  buildTimeline(order).forEach((step) => {
    const item = document.createElement("li");
    item.className = `order-timeline__step ${step.done ? "is-done" : "is-pending"}`;
    item.innerHTML = `
      <span class="order-timeline__dot" aria-hidden="true"></span>
      <div class="order-timeline__body">
        <strong>${escapeHtml(step.title)}</strong>
        <time>${step.done ? escapeHtml(formatOrderDate(step.at)) : "Aguardando"}</time>
        <p>${escapeHtml(step.description)}</p>
      </div>`;
    timeline.append(item);
  });
}

function renderOrder(order, { lookup = false } = {}) {
  currentOrder = order;
  const numero = orderNumber(order.id);
  document.title = `Pedido ${numero} | Trezê`;
  title.textContent = `Pedido ${numero}`;
  status.textContent = orderStatusLabel(order.status);
  status.dataset.tone = orderStatusTone(order.status);
  itemCount.textContent = orderItemsLabel(order.itemCount);
  const contact = customer.closest?.(".order-customer");
  if (contact) contact.hidden = lookup;
  customer.textContent = order.customer?.name ?? "";
  email.textContent = order.customer?.email ?? "";
  orderId.textContent = numero;
  orderId.title = order.id;
  const full = document.querySelector("[data-order-full]");
  if (full) full.textContent = order.id;
  const createdAt = document.querySelector("[data-order-date]");
  if (createdAt) createdAt.textContent = formatOrderDate(order.createdAt);
  delivery.textContent = order.delivery;

  items.replaceChildren();
  order.items.forEach((item) => {
    const row = document.createElement("div");
    row.className = "order-item";
    const reviewLink =
      !lookup && order.status === "received" && item.productId
        ? `<a class="order-review-link" href="/produto.html?id=${encodeURIComponent(item.productId)}&amp;pedido=${encodeURIComponent(order.id)}#avaliacoes">Avaliar ${escapeHtml(item.name)}</a>`
        : "";
    row.innerHTML = `
      <div>
        <strong>${escapeHtml(item.name)}</strong>
        <span>${item.quantity} ${item.quantity === 1 ? "unidade" : "unidades"}</span>
        ${reviewLink}
      </div>
      <strong>${formatCurrency(item.lineTotal)}</strong>`;
    items.append(row);
  });

  totals.forEach((element) => {
    element.textContent = formatCurrency(order.total);
  });
  renderTimeline(order);
  if (reorderButton) {
    reorderButton.hidden = order.items.length === 0;
    reorderButton.disabled = false;
    reorderButton.textContent = "Repetir pedido";
  }
  content.hidden = false;
  empty.hidden = true;
}

async function reorder() {
  if (!currentOrder || reorderButton?.disabled) return;
  reorderButton.disabled = true;
  reorderButton.textContent = "Adicionando ao carrinho";
  let added = 0;
  let missing = 0;
  try {
    await initializeCart();
    for (const item of currentOrder.items) {
      try {
        await addToCart({ id: item.productId }, item.quantity);
        added += 1;
      } catch {
        missing += 1;
      }
    }
  } catch {
    missing = currentOrder.items.length;
  }
  const partes = [];
  if (added)
    partes.push(
      `${added} ${added === 1 ? "item adicionado" : "itens adicionados"}`,
    );
  if (missing)
    partes.push(
      `${missing} ${missing === 1 ? "item indisponível" : "itens indisponíveis"}`,
    );
  try {
    sessionStorage.setItem("treze-cart-notice", partes.join(" · "));
  } catch {}
  if (added) {
    window.location.href = "/carrinho.html";
    return;
  }
  reorderButton.disabled = false;
  reorderButton.textContent = "Repetir pedido";
  feedback.textContent =
    "Nenhum item deste pedido está disponível no catálogo agora.";
  feedback.hidden = false;
}

reorderButton?.addEventListener("click", reorder);

function init() {
  let selectedId = new URLSearchParams(window.location.search).get("id");
  if (!selectedId) {
    try {
      selectedId = localStorage.getItem("treze-last-order-id");
    } catch {}
  }
  if (!selectedId) {
    showError("Nenhum pedido foi selecionado.");
    return;
  }

  const polling = startOrderPolling({
    load: (signal) =>
      apiRequest(`/api/orders/${encodeURIComponent(selectedId)}`, { signal }),
    render: (order) => {
      feedback.hidden = true;
      if (lookupNotice) lookupNotice.hidden = true;
      renderOrder(order);
    },
    isProcessing: (order) => order.status === "processing",
    onError: (error) => {
      const fallback = readLookup(selectedId);
      if (fallback) {
        feedback.hidden = true;
        if (lookupNotice) lookupNotice.hidden = false;
        if (retryButton) retryButton.hidden = true;
        renderOrder(fallback, { lookup: true });
        return;
      }
      if (!content.hidden && error.status !== 401 && error.status !== 404) {
        feedback.textContent = `${error.message} O pedido permanece registrado; tente atualizar novamente.`;
        feedback.hidden = false;
      } else showError(error.message);
    },
    onLimit: () => {
      feedback.textContent =
        "O pedido continua registrado. Use Atualizar pedido para consultar novamente.";
      feedback.hidden = false;
    },
  });
  retryButton?.addEventListener("click", polling.refresh);
}

init();
