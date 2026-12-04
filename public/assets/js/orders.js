import { apiRequest } from "./api.js";
import { startOrderPolling } from "./order-polling.js";
import {
  formatOrderDate,
  orderItemsLabel,
  orderNumber,
  orderStatusLabel,
  orderStatusTone,
} from "./order-status.js";
import { escapeHtml } from "./sanitize.js";
import { formatCurrency } from "./site.js";

const list = document.querySelector("[data-orders-list]");
const empty = document.querySelector("[data-orders-empty]");
const feedback = document.querySelector("[data-orders-feedback]");
const more = document.querySelector("[data-orders-more]");
let first = [];
let older = [];
let cursor;
let appended = false;
let paging = false;

function renderOrder(order) {
  const card = document.createElement("article");
  card.className = "order-card";
  card.innerHTML = `
    <div class="order-card__main">
      <span class="order-card__status ${orderStatusTone(order.status)}">${escapeHtml(orderStatusLabel(order.status))}</span>
      <h2>Pedido ${escapeHtml(orderNumber(order.id))}</h2>
      <p>${orderItemsLabel(order.itemCount)} · ${formatCurrency(order.total)}</p>
      <p class="order-card__date">${escapeHtml(formatOrderDate(order.createdAt))}</p>
    </div>
    <a class="order-card__link" href="/pedido.html?id=${encodeURIComponent(order.id)}">
      Ver detalhes <span aria-hidden="true">↗</span>
    </a>`;
  list.append(card);
}

function render() {
  const unique = new Map();
  for (const order of [...first, ...older])
    if (!unique.has(order.id)) unique.set(order.id, order);
  list.replaceChildren();
  unique.forEach(renderOrder);
  empty.hidden = unique.size > 0;
  if (more) more.hidden = !cursor;
}

const polling = startOrderPolling({
  load: (signal) => apiRequest("/api/orders", { signal }),
  render: (page) => {
    first = page.orders;
    if (!appended && !paging) cursor = page.nextCursor;
    feedback.hidden = true;
    render();
  },
  isProcessing: (page) =>
    page.orders.some(({ status }) => status === "processing"),
  onError: (error) => {
    if (error.status === 401) {
      first = [];
      older = [];
      cursor = undefined;
      appended = false;
      render();
      empty.hidden = true;
    }
    feedback.textContent = "Não foi possível carregar seus pedidos agora.";
    feedback.hidden = false;
  },
  onLimit: () => {
    feedback.textContent =
      "Há pedidos em processamento. Use Atualizar pedidos para consultar novamente.";
    feedback.hidden = false;
  },
});

document.querySelector("[data-orders-retry]")?.addEventListener("click", () => {
  if (paging) return;
  older = [];
  appended = false;
  cursor = undefined;
  if (more) more.hidden = true;
  polling.refresh();
});
more?.addEventListener("click", async () => {
  if (!cursor || paging) return;
  more.disabled = paging = true;
  try {
    const page = await apiRequest(
      `/api/orders?cursor=${encodeURIComponent(cursor)}`,
    );
    older.push(...page.orders);
    cursor = page.nextCursor;
    appended = true;
    feedback.hidden = true;
    render();
  } catch (error) {
    if (error.status === 401) {
      first = [];
      older = [];
      cursor = undefined;
      appended = false;
      render();
      empty.hidden = true;
    }
    feedback.textContent = "Não foi possível carregar mais pedidos.";
    feedback.hidden = false;
  } finally {
    more.disabled = paging = false;
  }
});

const lookupForm = document.querySelector("[data-lookup-form]");
const lookupFeedback = document.querySelector("[data-lookup-feedback]");

lookupForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!lookupForm.reportValidity()) return;
  const data = new FormData(lookupForm);
  const number = String(data.get("number") ?? "").trim();
  const email = String(data.get("email") ?? "").trim();
  const button = lookupForm.querySelector("button[type=submit]");
  lookupFeedback.hidden = true;
  lookupForm.classList.remove("has-error");
  button.disabled = true;
  button.textContent = "Consultando";
  try {
    const order = await apiRequest("/api/orders/lookup", {
      method: "POST",
      body: JSON.stringify({ number, email }),
    });
    try {
      sessionStorage.setItem(`treze-order:${order.id}`, JSON.stringify(order));
    } catch {}
    window.location.href = `/pedido.html?id=${encodeURIComponent(order.id)}`;
  } catch (error) {
    lookupFeedback.textContent = error.message;
    lookupFeedback.hidden = false;
    lookupForm.classList.add("has-error");
    button.disabled = false;
    button.textContent = "Consultar pedido";
  }
});
