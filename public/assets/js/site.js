import { getCartCount, initializeCart } from "./cart.js";
import { publicApiRequest } from "./api.js";

export function formatCurrency(value) {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(value);
}

export function updateCartIndicators() {
  const count = getCartCount();
  document.querySelectorAll("[data-cart-count]").forEach((element) => {
    element.textContent = count;
    element.hidden = count === 0;
  });
}

export function setupMenu() {
  const menuButton = document.querySelector("[data-menu-toggle]");
  const navigation = document.querySelector("[data-navigation]");

  if (!menuButton || !navigation) return;

  function setOpen(isOpen) {
    navigation.classList.toggle("is-open", isOpen);
    menuButton.setAttribute("aria-expanded", String(isOpen));
  }

  menuButton.addEventListener("click", () => {
    setOpen(!navigation.classList.contains("is-open"));
  });
  menuButton.closest("header")?.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !navigation.classList.contains("is-open"))
      return;
    setOpen(false);
    menuButton.focus();
  });
  navigation.addEventListener("click", (event) => {
    if (event.target.closest("a")) setOpen(false);
  });
}

export function updateActiveNavigation() {
  const currentPath = window.location.pathname;
  const currentHash = window.location.hash;
  const links = document.querySelectorAll("[data-navigation] a");

  links.forEach((link) => {
    const url = new URL(link.href, window.location.origin);
    const isCollection = url.pathname === "/" && url.hash === "#colecao";
    const isHome = url.pathname === "/" && !url.hash;
    const isCurrent =
      currentPath === "/" && currentHash === "#colecao"
        ? isCollection
        : currentPath === "/"
          ? isHome
          : url.pathname === currentPath;

    link.classList.toggle("is-active", isCurrent);
  });
}

const CHAT_FLAG = "treze:chat-disponivel";

// Botão do atendimento. O chat só é baixado no primeiro clique.
// A loja pergunta uma vez por aba se o chat está ligado; sem Bedrock
// (modo local ou deploy com assistant=false) o botão não aparece.
export function setupChatButton() {
  if (document.querySelector("[data-chat-open]")) return;
  if (!document.body || document.body.dataset.chat === "off") return;
  let known = null;
  try {
    known = globalThis.sessionStorage?.getItem(CHAT_FLAG) ?? null;
  } catch {
    // Sem sessionStorage: pergunta de novo.
  }
  if (known === "off") return;
  if (known === "on") return addChatButton();
  publicApiRequest("/api/health")
    .then((health) => {
      try {
        globalThis.sessionStorage?.setItem(
          CHAT_FLAG,
          health.chat ? "on" : "off",
        );
      } catch {
        // Sem sessionStorage: só não guarda a resposta.
      }
      if (health.chat) addChatButton();
    })
    .catch(() => {});
}

function addChatButton() {
  if (document.querySelector("[data-chat-open]")) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "chat-open";
  button.dataset.chatOpen = "";
  button.setAttribute("aria-haspopup", "dialog");
  // No celular o rótulo some pelo CSS, mas o nome acessível continua aqui.
  button.setAttribute("aria-label", "Tirar dúvida");
  button.innerHTML = `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 4h14v9H8l-4 3v-3H3z"></path></svg><span>Tirar dúvida</span>`;
  const open = async () => {
    button.disabled = true;
    try {
      const { openChat } = await import("./chat.js");
      openChat();
    } finally {
      button.disabled = false;
    }
  };
  button.addEventListener("click", open);
  document.body.append(button);
  // Atalhos da página, como o "Falar sobre uma peça" da home, só aparecem com o chat ligado.
  document.querySelectorAll("[data-chat-link]").forEach((link) => {
    link.hidden = false;
    link.addEventListener("click", open);
  });
}

updateActiveNavigation();
window.addEventListener("hashchange", updateActiveNavigation);
setupChatButton();
updateCartIndicators();
window.addEventListener("cart:updated", updateCartIndicators);
setupMenu();
initializeCart()
  .then(updateCartIndicators)
  .catch(() => {});
