import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

async function waitFor(predicate) {
  const deadline = Date.now() + 3000;
  while (!predicate() && Date.now() < deadline) await delay(5);
  assert.ok(predicate(), "async browser condition did not become true");
}

function storage(initial = {}, blocked = false) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem(key) {
      if (blocked) throw new Error("Storage blocked");
      return values.get(key) ?? null;
    },
    setItem(key, value) {
      if (blocked) throw new Error("Storage blocked");
      values.set(key, String(value));
    },
    removeItem(key) {
      if (blocked) throw new Error("Storage blocked");
      values.delete(key);
    },
  };
}

class Element extends EventTarget {
  constructor() {
    super();
    this.hidden = true;
    this.textContent = "";
    this.innerHTML = "";
    this.children = [];
    this.dataset = {};
    this.classList = { toggle() {} };
  }
  append(...children) {
    this.children.push(...children);
  }
  after(element) {
    this.sibling = element;
  }
  replaceChildren(...children) {
    this.children = children;
  }
  querySelectorAll() {
    return [];
  }
  setAttribute(name, value) {
    this[name] = value;
  }
  removeAttribute(name) {
    delete this[name];
  }
  querySelector(selector) {
    return this.selectors?.[selector] ?? null;
  }
  reportValidity() {
    return true;
  }
  scrollIntoView() {}
  focus() {}
}

const reply = (data, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => (status >= 400 ? data : { data }),
});
const cart = (overrides = {}) => ({
  id: "cart-1",
  version: 1,
  itemCount: 1,
  total: 20,
  items: [
    { productId: "piece", name: "Peça", quantity: 1, price: 20, lineTotal: 20 },
  ],
  ...overrides,
});
const order = (status = "processing") => ({
  id: "order-123456",
  status,
  itemCount: 1,
  total: 20,
  items: cart().items,
  customer: { name: "Pessoa Teste", email: "test@example.com" },
  delivery: "A combinar",
});
const settle = async () => {
  for (let i = 0; i < 12; i++) {
    await new Promise(setImmediate);
    await delay(1);
  }
  for (let i = 0; i < 12; i++) await new Promise(setImmediate);
};

function browser(
  t,
  { initial = {}, blocked = false, selectors = [], search = "" } = {},
) {
  const elements = Object.fromEntries(
    selectors.map((name) => [name, new Element()]),
  );
  const timers = new Map();
  const window = new EventTarget();
  window.location = {
    pathname: "/",
    search,
    hash: "",
    origin: "https://store.example",
  };
  const local = storage(initial, blocked);
  const session = storage({}, blocked);
  const globals = {
    window,
    document: {
      title: "Trezê",
      querySelector: (selector) => elements[selector] ?? null,
      querySelectorAll: (selector) =>
        elements[selector] ? [elements[selector]] : [],
      createElement: () => new Element(),
    },
    localStorage: local,
    sessionStorage: session,
    requestAnimationFrame: (fn) => fn(),
    FormData: class {
      *[Symbol.iterator]() {
        yield* Object.entries({
          name: "Pessoa Teste",
          email: "test@example.com",
          phone: "11999999999",
          note: "",
        });
      }
    },
    setTimeout: (fn) => {
      const id = Symbol();
      timers.set(id, fn);
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
  };
  const saved = Object.fromEntries(
    [...Object.keys(globals), "fetch"].map((key) => [key, globalThis[key]]),
  );
  Object.assign(globalThis, globals);
  t.after(() => Object.assign(globalThis, saved));
  const urls = new Map();
  const nonce = Math.random();
  async function moduleUrl(name) {
    if (urls.has(name)) return urls.get(name);
    let source = await readFile(
      new URL(`../public/assets/js/${name}`, import.meta.url),
      "utf8",
    );
    for (const match of [...source.matchAll(/from\s+["']\.\/([^"']+)["']/g)]) {
      const dependency = await moduleUrl(match[1]);
      source = source.replace(match[0], `from ${JSON.stringify(dependency)}`);
    }
    const url = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}#${nonce}/${name}`;
    urls.set(name, url);
    return url;
  }
  return {
    elements,
    local,
    session,
    timers,
    window,
    load: async (name) => import(await moduleUrl(name)),
    async tick() {
      const callbacks = [...timers.values()];
      timers.clear();
      for (const callback of callbacks) await callback();
      await settle();
    },
  };
}

const checkoutSelectors = [
  "[data-checkout-content]",
  "[data-checkout-form]",
  "[data-checkout-items]",
  "[data-checkout-total]",
  "[data-checkout-status]",
  "[data-checkout-success]",
  "[data-checkout-empty]",
  "[data-order-id]",
  "[data-order-link]",
  "[data-checkout-order-status]",
  "[data-checkout-review]",
  "[data-review-items]",
  "[data-review-name]",
  "[data-review-email]",
  "[data-review-phone]",
  "[data-review-note]",
  "[data-review-note-row]",
  "[data-review-total]",
  "[data-review-back]",
];

function checkoutBrowser(t, options = {}) {
  const env = browser(t, {
    selectors: checkoutSelectors,
    initial: { "treze-cart-id": "cart-1" },
    ...options,
  });
  env.elements["[data-checkout-form]"].selectors = {
    "[type=submit]": new Element(),
  };
  env.submit = () =>
    env.elements["[data-checkout-form]"].dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
  env.confirm = () => {
    env.submit();
    env.submit();
  };
  return env;
}

test("o carrinho continua funcionando quando o navegador bloqueia o armazenamento", async (t) => {
  const env = browser(t, { blocked: true });
  globalThis.fetch = async (path) =>
    path === "/api/session" ? reply({}) : reply(cart());
  const module = await env.load("cart.js");
  await module.addToCart({ id: "piece" });
  assert.equal(module.getCartSummary().id, "cart-1");
});

test("o carrinho abre uma sessão por cookie e devolve os erros estruturados", async (t) => {
  const env = browser(t);
  const calls = [];
  globalThis.fetch = async (path, options) => {
    calls.push({ path, ...options });
    if (path === "/api/session") return reply({});
    if (path === "/api/carts") return reply(cart({ items: [] }), 201);
    return reply({ error: "Conflito de versão.", code: "CART_CONFLICT" }, 409);
  };
  const module = await env.load("cart.js");
  await assert.rejects(module.addToCart({ id: "piece" }), (error) => {
    assert.equal(error.message, "Conflito de versão.");
    assert.equal(error.status, 409);
    assert.equal(error.code, "CART_CONFLICT");
    return true;
  });
  assert.equal(calls[0].path, "/api/session");
  assert.equal(calls[0].body, "{}");
  assert.equal(calls.filter(({ path }) => path === "/api/session").length, 1);
  assert.ok(calls.every((call) => call.credentials === "same-origin"));
});

test("alterações simultâneas criam um só carrinho remoto e não reaproveitam o cache da tela", async (t) => {
  const env = browser(t, {
    initial: {
      "treze-cart-cache": JSON.stringify(cart({ id: "stale-owner" })),
    },
  });
  const calls = [];
  let active = 0;
  let maximumActive = 0;
  globalThis.fetch = async (path, options) => {
    calls.push({ path, ...options });
    if (path === "/api/session") return reply({});
    active++;
    maximumActive = Math.max(maximumActive, active);
    await settle();
    active--;
    return reply(cart({ id: "new-cart" }));
  };
  const module = await env.load("cart.js");
  await Promise.all([
    module.addToCart({ id: "a" }),
    module.addToCart({ id: "b" }),
  ]);
  assert.equal(calls.filter(({ path }) => path === "/api/carts").length, 1);
  assert.equal(maximumActive, 1);
  assert.deepEqual(
    calls
      .filter(({ path }) => path.endsWith("/items"))
      .map(({ body }) => JSON.parse(body).productId),
    ["a", "b"],
  );
  assert.equal(module.getCartSummary().id, "new-cart");
});

test("carrinho de outra sessão limpa os itens antigos e cancela as alterações na fila", async (t) => {
  const env = browser(t, { initial: { "treze-cart-id": "cart-1" } });
  let writes = 0;
  globalThis.fetch = async (path, options = {}) => {
    if (path === "/api/session") return reply({});
    if (!options.method) return reply(cart());
    writes++;
    return reply({ error: "Sessão expirada.", code: "SESSION_REQUIRED" }, 401);
  };
  const module = await env.load("cart.js");
  await module.initializeCart();
  const results = await Promise.allSettled([
    module.addToCart({ id: "a" }),
    module.addToCart({ id: "b" }),
  ]);
  assert.ok(results.every(({ status }) => status === "rejected"));
  assert.equal(writes, 1);
  assert.equal(module.getCart().length, 0);
  assert.equal(env.local.getItem("treze-cart-id"), null);
});

test("carrinho inexistente é descartado sem restaurar os itens do cache", async (t) => {
  const env = browser(t, {
    initial: {
      "treze-cart-id": "lost",
      "treze-cart-cache": JSON.stringify(cart()),
    },
  });
  globalThis.fetch = async (path) =>
    path === "/api/session"
      ? reply({})
      : reply({ error: "Recurso indisponível", code: "CART_NOT_FOUND" }, 404);
  const module = await env.load("cart.js");
  assert.deepEqual((await module.initializeCart()).items, []);
  assert.equal(env.local.getItem("treze-cart-id"), null);
});

test("item ausente recarrega o carrinho sem descartar o identificador", async (t) => {
  const env = browser(t, { initial: { "treze-cart-id": "cart-1" } });
  let reads = 0;
  globalThis.fetch = async (path, options = {}) => {
    if (path === "/api/session") return reply({});
    if (!options.method) return reply(cart({ version: ++reads }));
    return reply(
      { error: "Item não encontrado no carrinho.", code: "ITEM_NOT_FOUND" },
      404,
    );
  };
  const module = await env.load("cart.js");
  await module.initializeCart();
  await assert.rejects(module.removeFromCart("piece"), {
    status: 404,
    code: "ITEM_NOT_FOUND",
  });
  assert.equal(env.local.getItem("treze-cart-id"), "cart-1");
  assert.equal(module.getCartSummary().version, 2);
});

test("imagem reserva substitui a versão responsiva que falhou", async (t) => {
  const env = browser(t);
  const image = new Element();
  image.src = "/assets/images/products/piece-400.webp";
  image.srcset = "/assets/images/products/piece-320.webp 320w";
  image.sizes = "25vw";
  const { attachImageFallback } = await env.load("catalog.js");
  attachImageFallback(image, "/assets/images/produto-fallback.svg");
  image.dispatchEvent(new Event("error"));
  assert.equal(image.src, "/assets/images/produto-fallback.svg");
  assert.equal(image.srcset, undefined);
  assert.equal(image.sizes, undefined);
});

test("catálogo indisponível mostra erro e recarrega sem duplicar categorias", async (t) => {
  const env = browser(t, {
    selectors: [
      "[data-product-grid]",
      "[data-result-count]",
      "[data-search]",
      "[data-category]",
      "[data-catalog-status]",
      "[data-catalog-retry]",
    ],
  });
  const products = [
    {
      id: "a",
      name: "Peça A",
      description: "Primeira",
      category: "Vasos",
      price: 10,
      image: "/a.webp",
      imageSmall: "/a-320.webp",
      imageMedium: "/a-400.webp",
      fallbackImage: "/f.svg",
      tag: "Novo",
      alt: "Peça A",
    },
    {
      id: "b",
      name: "Peça B",
      description: "Segunda",
      category: "Luminárias",
      price: 20,
      image: "/b.webp",
      imageSmall: "/b-320.webp",
      imageMedium: "/b-400.webp",
      fallbackImage: "/f.svg",
      tag: "Novo",
      alt: "Peça B",
    },
  ];
  let offline = true;
  globalThis.fetch = async () => {
    if (offline) return { ok: false, status: 503, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => products };
  };
  await env.load("home.js");
  await settle();
  const status = env.elements["[data-catalog-status]"];
  const retry = env.elements["[data-catalog-retry]"];
  assert.equal(status.hidden, false);
  assert.equal(status.textContent, "Não foi possível carregar o catálogo.");
  assert.equal(retry.hidden, false);
  assert.equal(env.elements["[data-product-grid]"].children.length, 0);
  offline = false;
  retry.dispatchEvent(new Event("click"));
  await waitFor(
    () => env.elements["[data-product-grid]"].children.length === 2,
  );
  assert.equal(env.elements["[data-category]"].children.length, 3);
  assert.equal(retry.hidden, true);
  assert.equal(
    env.elements["[data-result-count]"].textContent,
    "2 peças encontradas",
  );
  retry.dispatchEvent(new Event("click"));
  await settle();
  assert.equal(env.elements["[data-category]"].children.length, 3);
  assert.equal(env.elements["[data-product-grid]"].children.length, 2);
});

test("conflito no carrinho recarrega o estado do servidor sem repetir a alteração", async (t) => {
  const env = browser(t, { initial: { "treze-cart-id": "cart-1" } });
  let reads = 0;
  let writes = 0;
  globalThis.fetch = async (path, options = {}) => {
    if (path === "/api/session") return reply({});
    if (!options.method) return reply(cart({ version: ++reads }));
    writes++;
    return reply({ error: "Revise seu carrinho.", code: "CART_CONFLICT" }, 409);
  };
  const module = await env.load("cart.js");
  await assert.rejects(module.updateCartItem("piece", 2), {
    status: 409,
    message: "Revise seu carrinho.",
  });
  assert.equal(module.getCartSummary().version, 2);
  assert.equal(writes, 1);
});

test("o checkout mantém o pedido confirmado mesmo se a atualização do carrinho falhar", async (t) => {
  const env = checkoutBrowser(t);
  let reads = 0;
  globalThis.fetch = async (path) => {
    if (path === "/api/session") return reply({});
    if (path === "/api/orders") return reply(order(), 201);
    if (++reads > 1)
      return reply(
        { error: "Carrinho temporariamente indisponível", code: "UNAVAILABLE" },
        500,
      );
    return reply(cart());
  };
  await env.load("checkout.js");
  await waitFor(
    () => env.elements["[data-checkout-items]"].children.length > 0,
  );
  env.confirm();
  await waitFor(() => env.elements["[data-checkout-success]"].hidden === false);
  assert.equal(env.elements["[data-checkout-success]"].hidden, false);
  assert.equal(env.elements["[data-checkout-content]"].hidden, true);
  assert.equal(env.local.getItem("treze-last-order-id"), order().id);
  assert.match(env.elements["[data-order-link]"].href, /order-123456/);
});

test("o checkout bloqueia envio duplicado e reusa a Idempotency-Key após timeout sem guardar dado pessoal", async (t) => {
  const env = checkoutBrowser(t);
  const attempts = [];
  globalThis.fetch = async (path, options = {}) => {
    if (path === "/api/session") return reply({});
    if (path !== "/api/orders") return reply(cart());
    attempts.push(options);
    if (attempts.length === 1) throw new TypeError("Failed to fetch");
    return reply(order(), 200);
  };
  await env.load("checkout.js");
  await settle();
  env.submit();
  env.submit();
  await waitFor(() => attempts.length === 1);
  assert.equal(attempts.length, 1);
  const stored = JSON.stringify([...env.session.values, ...env.local.values]);
  assert.doesNotMatch(stored, /Pessoa Teste|test@example|11999999999|customer/);
  env.submit();
  await waitFor(() => attempts.length === 2);
  assert.equal(attempts.length, 2);
  assert.ok(attempts[0].headers["Idempotency-Key"]);
  assert.equal(
    attempts[0].headers["Idempotency-Key"],
    attempts[1].headers["Idempotency-Key"],
  );
  assert.equal(attempts[0].body, attempts[1].body);
  assert.equal(env.elements["[data-checkout-success]"].hidden, false);
});

const orderSelectors = [
  "[data-order-page]",
  "[data-order-content]",
  "[data-order-title]",
  "[data-order-status]",
  "[data-order-feedback]",
  "[data-order-empty]",
  "[data-order-items]",
  "[data-order-item-count]",
  "[data-order-customer]",
  "[data-order-email]",
  "[data-order-id]",
  "[data-order-delivery]",
  "[data-order-total]",
  "[data-order-retry]",
];

test("a página do pedido mostra processando até a consulta voltar recebido", async (t) => {
  const env = browser(t, {
    selectors: orderSelectors,
    search: "?id=order-123456",
  });
  let reads = 0;
  const calls = [];
  globalThis.fetch = async (path, options) => {
    calls.push({ path, ...options });
    if (path === "/api/session") return reply({});
    return reply(order(++reads === 1 ? "processing" : "received"));
  };
  await env.load("order.js");
  await waitFor(() =>
    /processamento em andamento/i.test(
      env.elements["[data-order-status]"].textContent,
    ),
  );
  assert.match(
    env.elements["[data-order-status]"].textContent,
    /processamento em andamento/i,
  );
  assert.equal(calls[0].path, "/api/session");
  assert.equal(env.elements["[data-order-id]"].href, undefined);
  await env.tick();
  assert.equal(
    env.elements["[data-order-status]"].textContent,
    "Pedido recebido",
  );
  assert.equal(env.timers.size, 0);
});

test("a consulta do pedido tem limite, pode ser repetida e para ao sair da página", async (t) => {
  const env = browser(t, {
    selectors: orderSelectors,
    search: "?id=order-123456",
  });
  let reads = 0;
  globalThis.fetch = async (path) => {
    if (path === "/api/session") return reply({});
    reads++;
    return reply(order());
  };
  await env.load("order.js");
  await settle();
  for (let i = 0; i < 20; i++) await env.tick();
  assert.equal(reads, 10);
  assert.equal(env.timers.size, 0);
  env.elements["[data-order-retry]"].dispatchEvent(new Event("click"));
  await settle();
  assert.equal(reads, 11);
  assert.equal(env.timers.size, 1);
  env.window.dispatchEvent(new Event("pagehide"));
  assert.equal(env.timers.size, 0);
  await env.tick();
  assert.equal(reads, 11);
});

const historySelectors = [
  "[data-orders-list]",
  "[data-orders-empty]",
  "[data-orders-feedback]",
  "[data-orders-retry]",
];

test("history preserves IDs after 500 and allows a manual retry", async (t) => {
  const initial = {
    "treze-order-history": JSON.stringify(["order-123456"]),
    "treze-last-order-id": "order-123456",
  };
  const env = browser(t, { initial, selectors: historySelectors });
  let available = false;
  globalThis.fetch = async (path) => {
    if (path === "/api/session") return reply({});
    return available
      ? reply({ orders: [order("received")], nextCursor: null })
      : reply({ error: "Tente mais tarde", code: "UNAVAILABLE" }, 500);
  };
  await env.load("orders.js");
  await settle();
  assert.equal(
    env.local.getItem("treze-order-history"),
    initial["treze-order-history"],
  );
  assert.equal(env.local.getItem("treze-last-order-id"), "order-123456");
  assert.equal(env.elements["[data-orders-feedback]"].hidden, false);
  available = true;
  env.elements["[data-orders-retry]"].dispatchEvent(new Event("click"));
  await settle();
  assert.equal(env.elements["[data-orders-list]"].children.length, 1);
});

test("o histórico mostra o status real e consulta até recebido sem duplicar cartões", async (t) => {
  const env = browser(t, {
    initial: {
      "treze-order-history": JSON.stringify([
        "order-123456",
        "order-123456",
        42,
      ]),
    },
    selectors: historySelectors,
  });
  let reads = 0;
  globalThis.fetch = async (path) => {
    if (path === "/api/session") return reply({});
    assert.equal(path, "/api/orders");
    return reply({
      orders: [order(++reads === 1 ? "processing" : "received")],
      nextCursor: null,
    });
  };
  await env.load("orders.js");
  await settle();
  assert.equal(env.elements["[data-orders-list]"].children.length, 1);
  assert.match(
    env.elements["[data-orders-list]"].children[0].innerHTML,
    /processamento em andamento/,
  );
  await env.tick();
  assert.equal(env.elements["[data-orders-list]"].children.length, 1);
  assert.match(
    env.elements["[data-orders-list]"].children[0].innerHTML,
    /Pedido recebido/,
  );
  assert.equal(env.timers.size, 0);
});

test("order HTML exposes accessible retry controls and uses text instead of a raw JSON link", async () => {
  const details = await readFile(
    new URL("../public/pedido.html", import.meta.url),
    "utf8",
  );
  const history = await readFile(
    new URL("../public/pedidos.html", import.meta.url),
    "utf8",
  );
  assert.match(details, /<button[^>]*data-order-retry[^>]*>/);
  assert.match(history, /<button[^>]*data-orders-retry[^>]*>/);
  assert.match(details, /<span[^>]*data-order-id[^>]*>/);
  assert.doesNotMatch(details, /Confirmação enviada para/);
});

test("checkout can recover a timed-out committed attempt after reload with an emptied cart", async (t) => {
  const env = checkoutBrowser(t);
  const body = JSON.stringify({
    cartId: "cart-1",
    customer: {
      name: "Pessoa Teste",
      email: "test@example.com",
      phone: "11999999999",
      note: "",
    },
  });
  env.session.setItem(
    "treze-order-attempt",
    JSON.stringify({
      key: "36b146d2-718c-4eae-bd55-99227a8b9ef8",
      cartId: "cart-1",
      version: 1,
      requestHash: createHash("sha256").update(body).digest("hex"),
    }),
  );
  const attempts = [];
  globalThis.fetch = async (path, options) => {
    if (path === "/api/session") return reply({});
    if (path === "/api/orders") {
      attempts.push(options);
      return reply(order(), 200);
    }
    return reply(cart({ items: [], itemCount: 0, total: 0, version: 2 }));
  };
  await env.load("checkout.js");
  await settle();
  env.confirm();
  await waitFor(() => attempts.length === 1);
  await waitFor(() => env.elements["[data-checkout-success]"].hidden === false);
  assert.equal(attempts.length, 1);
  assert.equal(
    attempts[0].headers["Idempotency-Key"],
    "36b146d2-718c-4eae-bd55-99227a8b9ef8",
  );
  assert.equal(env.elements["[data-checkout-success]"].hidden, false);
});

test("API timeout still aborts requests carrying a polling cancellation signal", async (t) => {
  const env = browser(t);
  let requestSignal;
  globalThis.fetch = async (path, options) => {
    if (path === "/api/session") return reply({});
    requestSignal = options.signal;
    return new Promise((resolve, reject) =>
      options.signal.addEventListener(
        "abort",
        () => reject(new DOMException("Aborted", "AbortError")),
        { once: true },
      ),
    );
  };
  const api = await env.load("api.js");
  const pending = api
    .apiRequest("/api/orders/example", { signal: new AbortController().signal })
    .catch((error) => error);
  await settle();
  await env.tick();
  assert.equal(requestSignal.aborted, true);
  assert.equal((await pending).name, "AbortError");
});

test("order polling preserves the confirmed snapshot on a transient refresh failure", async (t) => {
  const env = browser(t, {
    selectors: orderSelectors,
    search: "?id=order-123456",
  });
  let reads = 0;
  globalThis.fetch = async (path) => {
    if (path === "/api/session") return reply({});
    return ++reads === 1
      ? reply(order())
      : reply({ error: "Serviço indisponível", code: "UNAVAILABLE" }, 500);
  };
  await env.load("order.js");
  await settle();
  await env.tick();
  assert.equal(env.elements["[data-order-content]"].hidden, false);
  assert.match(
    env.elements["[data-order-status]"].textContent,
    /processamento/,
  );
  assert.equal(env.elements["[data-order-feedback]"].hidden, false);
  assert.equal(env.elements["[data-order-empty]"].hidden, true);
});

test("checkout confirmation accurately labels a processing order", async (t) => {
  const env = checkoutBrowser(t);
  globalThis.fetch = async (path) =>
    path === "/api/session"
      ? reply({})
      : path === "/api/orders"
        ? reply(order(), 201)
        : reply(cart());
  await env.load("checkout.js");
  await waitFor(
    () => env.elements["[data-checkout-items]"].children.length > 0,
  );
  env.confirm();
  await waitFor(() =>
    /processamento em andamento/.test(
      env.elements["[data-checkout-order-status]"].textContent,
    ),
  );
  assert.match(
    env.elements["[data-checkout-order-status]"].textContent,
    /processamento em andamento/,
  );
  assert.equal(document.title, "Pedido registrado | Trezê");
});

for (const failure of [401, "timeout"]) {
  test(`history retains IDs after ${failure}`, async (t) => {
    const initial = {
      "treze-order-history": JSON.stringify(["order-123456"]),
      "treze-last-order-id": "order-123456",
    };
    const env = browser(t, { initial, selectors: historySelectors });
    globalThis.fetch = async (path) => {
      if (path === "/api/session") return reply({});
      if (failure === "timeout")
        throw new DOMException("Timed out", "AbortError");
      return reply(
        { error: "Sessão indisponível", code: "SESSION_REQUIRED" },
        failure,
      );
    };
    await env.load("orders.js");
    await settle();
    assert.equal(
      env.local.getItem("treze-order-history"),
      initial["treze-order-history"],
    );
    assert.equal(env.local.getItem("treze-last-order-id"), "order-123456");
    assert.equal(env.elements["[data-orders-feedback]"].hidden, false);
    assert.equal(env.timers.size, 0);
  });
}

test("a abertura da sessão aceita só o 404 antigo e repete as outras falhas", async (t) => {
  const env = browser(t);
  let bootstrapStatus = 500;
  let privateCalls = 0;
  globalThis.fetch = async (path) => {
    if (path === "/api/session")
      return reply(
        { error: "Serviço indisponível", code: "SESSION_FAILED" },
        bootstrapStatus,
      );
    privateCalls++;
    return reply(order("received"));
  };
  const api = await env.load("api.js");
  await assert.rejects(api.apiRequest("/api/orders/example"), {
    status: 500,
    code: "SESSION_FAILED",
  });
  assert.equal(privateCalls, 0);
  bootstrapStatus = 404;
  assert.equal(
    (await api.apiRequest("/api/orders/example")).status,
    "received",
  );
  assert.equal(privateCalls, 1);
});

test("an order URL still loads with storage blocked and no private data is cached", async (t) => {
  const env = browser(t, {
    blocked: true,
    selectors: orderSelectors,
    search: "?id=order-123456",
  });
  globalThis.fetch = async (path) =>
    path === "/api/session" ? reply({}) : reply(order("received"));
  await env.load("order.js");
  await settle();
  assert.equal(env.elements["[data-order-content]"].hidden, false);
  assert.equal(
    env.elements["[data-order-customer]"].textContent,
    "Pessoa Teste",
  );
  assert.equal(env.local.values.size, 0);
  assert.equal(env.session.values.size, 0);
});
