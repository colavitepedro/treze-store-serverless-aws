// Janela de atendimento. O site.js só carrega este arquivo quando o cliente
// clica no botão, então quem não usa o chat não baixa nada daqui.
//
// A conversa fica no sessionStorage: sobrevive à troca de página e some quando
// a aba fecha. O id da conversa vem do Bedrock na primeira resposta.

import { apiRequest } from "./api.js";
import { productPath } from "./product-jsonld.js";
import { formatCurrency } from "./site.js";

const STORAGE_KEY = "treze:chat";
const MAX_MESSAGES = 20;
const MAX_LENGTH = 500;
const WELCOME =
  "Oi! Posso ajudar a escolher uma peça ou tirar dúvidas sobre preço, prazo e pedido.";
const SUGGESTIONS = [
  "Presente até R$ 60",
  "Algo para mesa de escritório",
  "Quanto tempo demora a entrega?",
];

function readState(storage) {
  try {
    const saved = JSON.parse(storage?.getItem(STORAGE_KEY) ?? "null");
    if (saved && Array.isArray(saved.messages)) return saved;
  } catch {
    // Armazenamento bloqueado ou corrompido: começa do zero.
  }
  return { sessionId: undefined, messages: [] };
}

function saveState(storage, state) {
  try {
    storage?.setItem(
      STORAGE_KEY,
      JSON.stringify({
        sessionId: state.sessionId,
        messages: state.messages.slice(-MAX_MESSAGES),
      }),
    );
  } catch {
    // Sem armazenamento a conversa só vale até trocar de página.
  }
}

function productLinks(products) {
  const list = document.createElement("ul");
  list.className = "chat__products";
  for (const product of products) {
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.href = productPath(product);
    const name = document.createElement("span");
    name.textContent = product.name;
    const price = document.createElement("strong");
    price.textContent = formatCurrency(product.price);
    link.append(name, price);
    item.append(link);
    list.append(item);
  }
  return list;
}

function messageElement({ from, text, products = [] }) {
  const item = document.createElement("li");
  item.className = `chat__message chat__message--${from}`;
  const bubble = document.createElement("p");
  bubble.textContent = text;
  item.append(bubble);
  if (products.length) item.append(productLinks(products));
  return item;
}

export function openChat({ storage = globalThis.sessionStorage } = {}) {
  const existing = document.querySelector("[data-chat]");
  if (existing) {
    existing.hidden = false;
    existing.querySelector("textarea")?.focus();
    return existing;
  }

  const state = readState(storage);
  const panel = document.createElement("section");
  panel.className = "chat";
  panel.dataset.chat = "";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-labelledby", "chat-title");
  panel.innerHTML = `
    <header class="chat__header">
      <div>
        <h2 id="chat-title">Atendimento</h2>
        <p>Respostas automáticas com base no catálogo.</p>
      </div>
      <button type="button" class="chat__close" data-chat-close aria-label="Fechar atendimento">×</button>
    </header>
    <ol class="chat__log" data-chat-log aria-live="polite"></ol>
    <div class="chat__suggestions" data-chat-suggestions></div>
    <form class="chat__form" data-chat-form>
      <label class="sr-only" for="chat-message">Sua pergunta</label>
      <textarea id="chat-message" rows="2" maxlength="${MAX_LENGTH}" placeholder="Escreva sua pergunta" required></textarea>
      <button type="submit" class="button button--primary">Enviar</button>
    </form>`;

  const log = panel.querySelector("[data-chat-log]");
  const form = panel.querySelector("[data-chat-form]");
  const input = panel.querySelector("textarea");
  const send = form.querySelector("button");
  const suggestions = panel.querySelector("[data-chat-suggestions]");

  log.append(messageElement({ from: "loja", text: WELCOME }));
  for (const message of state.messages) log.append(messageElement(message));

  function renderSuggestions() {
    suggestions.replaceChildren();
    suggestions.hidden = state.messages.length > 0;
    for (const text of SUGGESTIONS) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "chip chip--ghost";
      button.textContent = text;
      button.addEventListener("click", () => ask(text));
      suggestions.append(button);
    }
  }

  function add(message, { keep = true } = {}) {
    const element = messageElement(message);
    log.append(element);
    log.scrollTop = log.scrollHeight;
    if (keep) {
      state.messages.push(message);
      saveState(storage, state);
    }
    return element;
  }

  let busy = false;
  async function ask(text) {
    const message = text.trim();
    if (!message || busy) return;
    busy = true;
    send.disabled = true;
    input.value = "";
    suggestions.hidden = true;
    add({ from: "cliente", text: message });
    const waiting = add({ from: "loja", text: "Procurando…" }, { keep: false });
    waiting.classList.add("is-waiting");
    try {
      const reply = await apiRequest("/api/chat", {
        method: "POST",
        body: JSON.stringify({ sessionId: state.sessionId, message }),
      });
      waiting.remove();
      state.sessionId = reply.sessionId;
      add({
        from: "loja",
        text: reply.answer || "Não consegui responder agora.",
        products: (reply.products ?? []).map(({ id, name, price }) => ({
          id,
          name,
          price,
        })),
      });
    } catch (error) {
      waiting.remove();
      add(
        {
          from: "loja",
          text:
            error.status === 429
              ? "Muitas perguntas seguidas. Espere alguns segundos e tente de novo."
              : error.message,
        },
        { keep: false },
      ).classList.add("is-error");
    } finally {
      busy = false;
      send.disabled = false;
      input.focus();
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    ask(input.value);
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      ask(input.value);
    }
  });
  function close() {
    panel.hidden = true;
    document.querySelector("[data-chat-open]")?.focus();
  }
  panel.querySelector("[data-chat-close]").addEventListener("click", close);
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
  });

  renderSuggestions();
  document.body.append(panel);
  log.scrollTop = log.scrollHeight;
  input.focus();
  return panel;
}
