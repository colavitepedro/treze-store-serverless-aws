import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { startLocalServer } from "../src/serverless/local-server.js";

let app;
test.before(async () => {
  app = await startLocalServer({ port: 0, autoProcess: false });
});
test.after(() => app.close());

async function visitor() {
  const session = await fetch(`${app.url}/api/session`, {
    method: "POST",
    headers: { origin: app.url, "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(session.status, 200);
  const cookie = session.headers.get("set-cookie").split(";")[0];
  return (path, opts = {}) =>
    fetch(`${app.url}${path}`, {
      ...opts,
      headers: {
        origin: app.url,
        "content-type": "application/json",
        cookie,
        ...opts.headers,
      },
    });
}

test("expõe health check para monitoramento da aplicação", async () => {
  const response = await fetch(`${app.url}/api/health`);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(body, {
    data: { status: "ok", mode: "serverless-local", chat: false },
  });
});

test("publica uma Content-Security-Policy restritiva", async () => {
  const response = await fetch(`${app.url}/`);
  const policy = response.headers.get("content-security-policy");

  assert.equal(response.status, 200);
  assert.match(policy ?? "", /default-src 'self'/);
  assert.match(policy ?? "", /script-src 'self';/);
  assert.match(policy ?? "", /object-src 'none'/);
  assert.doesNotMatch(policy ?? "", /upgrade-insecure-requests/);
});

test("permite criar, atualizar e remover itens de um carrinho pela API", async () => {
  const api = await visitor();
  const createResponse = await api(`/api/carts`, {
    method: "POST",
  });
  const createdCart = await createResponse.json();

  assert.equal(createResponse.status, 201);
  assert.equal(createdCart.data.itemCount, 0);
  assert.equal(createdCart.data.currency, "BRL");

  const addResponse = await api(`/api/carts/${createdCart.data.id}/items`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ productId: "mini-barco-benchy", quantity: 2 }),
  });
  const cartWithItem = await addResponse.json();

  assert.equal(addResponse.status, 201);
  assert.equal(cartWithItem.data.itemCount, 2);
  assert.equal(cartWithItem.data.subtotal, 59.8);

  const updateResponse = await api(
    `/api/carts/${createdCart.data.id}/items/mini-barco-benchy`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ quantity: 3 }),
    },
  );
  const updatedCart = await updateResponse.json();

  assert.equal(updateResponse.status, 200);
  assert.equal(updatedCart.data.itemCount, 3);

  const removeResponse = await api(
    `/api/carts/${createdCart.data.id}/items/mini-barco-benchy`,
    { method: "DELETE" },
  );
  const emptiedCart = await removeResponse.json();

  assert.equal(removeResponse.status, 200);
  assert.equal(emptiedCart.data.items.length, 0);
});

test("retorna erro de validação ao adicionar produto inexistente", async () => {
  const api = await visitor();
  const createResponse = await api(`/api/carts`, {
    method: "POST",
  });
  const { data: cart } = await createResponse.json();
  const response = await api(`/api/carts/${cart.id}/items`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ productId: "nao-existe", quantity: 1 }),
  });
  const body = await response.json();

  assert.equal(response.status, 404);
  assert.equal(body.error, "Produto não encontrado.");
});

test("confirma um pedido, retorna seu número e limpa o carrinho", async () => {
  const api = await visitor();
  const createResponse = await api(`/api/carts`, {
    method: "POST",
  });
  const { data: cart } = await createResponse.json();
  await api(`/api/carts/${cart.id}/items`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ productId: "mini-barco-benchy", quantity: 1 }),
  });

  const { data: reviewed } = await (await api(`/api/carts/${cart.id}`)).json();
  const orderResponse = await api(`/api/orders`, {
    method: "POST",
    headers: { "idempotency-key": "http-integration-checkout-001" },
    body: JSON.stringify({
      cartId: cart.id,
      cartVersion: reviewed.version,
      customer: {
        name: "Pedro Colavite",
        email: "pedro@example.com",
        phone: "11999999999",
      },
    }),
  });
  const orderBody = await orderResponse.json();
  const cartResponse = await api(`/api/carts/${cart.id}`);
  const cartBody = await cartResponse.json();

  assert.equal(orderResponse.status, 201);
  assert.equal(orderBody.data.status, "processing");
  assert.equal(orderBody.data.total, 29.9);
  assert.match(orderBody.data.id, /^ord_[a-f0-9]{64}$/);
  assert.equal(cartResponse.status, 200);
  assert.equal(cartBody.data.itemCount, 0);
});

test("publica a página dedicada para visualizar um pedido", async () => {
  const response = await fetch(`${app.url}/pedido.html`);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(html, /data-order-page/);
  assert.match(html, /assets\/js\/order\.js/);
});

test("publica a página de histórico de pedidos", async () => {
  const response = await fetch(`${app.url}/pedidos.html`);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(html, /data-orders-page/);
  assert.match(html, /assets\/js\/orders\.js/);
});

test("mantém navegação e estados visuais padronizados", async () => {
  const [homeResponse, ordersResponse, siteResponse] = await Promise.all([
    fetch(`${app.url}/`),
    fetch(`${app.url}/pedidos.html`),
    fetch(`${app.url}/assets/js/site.js`),
  ]);
  const home = await homeResponse.text();
  const orders = await ordersResponse.text();
  const site = await siteResponse.text();

  assert.doesNotMatch(home, /class="circle-link"/);
  assert.match(home, /header-action--cart[\s\S]*<svg/);
  assert.doesNotMatch(orders, /empty-state__icon/);
  assert.match(site, /updateActiveNavigation/);
});

test("respeita o atributo hidden nos estados condicionais", async () => {
  const response = await fetch(`${app.url}/assets/css/styles.css`);
  const css = await response.text();

  assert.match(css, /\[hidden\]\s*\{[\s\S]*display:\s*none\s*!important/);
});

test("mantém a tela de pedidos focada apenas em pedidos confirmados", async () => {
  const [htmlResponse, scriptResponse] = await Promise.all([
    fetch(`${app.url}/pedidos.html`),
    fetch(`${app.url}/assets/js/orders.js`),
  ]);
  const html = await htmlResponse.text();
  const script = await scriptResponse.text();

  assert.doesNotMatch(html, /Sua jornada Trezê|Histórico da sessão/);
  assert.match(script, /apiRequest\("\/api\/orders"/);
  assert.doesNotMatch(script, /localStorage/);
  assert.doesNotMatch(script, /renderUnavailable/);
});

test("a documentação pública contém apenas o diagrama e o SVG corresponde à versão do repositório", async () => {
  const response = await fetch(`${app.url}/documentacao.html`);
  assert.equal(response.status, 200);
  const html = await response.text();
  const main = html.match(/<main[^>]*>[\s\S]*?<\/main>/)?.[0];
  assert.match(main, /img[\s\S]*arquitetura-aws\.svg/);
  assert.doesNotMatch(main, /<p\b|<video\b|<iframe\b/);
  const image = await fetch(`${app.url}/assets/images/arquitetura-aws.svg`);
  assert.equal(image.status, 200);
  const svg = await image.text();
  assert.equal(
    svg,
    await readFile(
      new URL("../public/assets/images/arquitetura-aws.svg", import.meta.url),
      "utf8",
    ),
  );
  const viewBox = svg.match(/viewBox="0 0 (\d+) (\d+)"/);
  const dimensions = main.match(/width="(\d+)"[\s\S]*?height="(\d+)"/);
  assert.ok(viewBox && dimensions);
  assert.equal(dimensions[1], viewBox[1]);
  assert.equal(dimensions[2], viewBox[2]);
  const removed = await fetch(`${app.url}/como-fiz`);
  assert.equal(removed.status, 404);
  await removed.arrayBuffer();
});

test("não oferece um vídeo que não pertence ao asset AWS", async () => {
  const response = await fetch(`${app.url}/video/testeVideo.mp4`, {
    method: "HEAD",
  });
  assert.equal(response.status, 404);
});

test("faz o checkout rolar até a confirmação sem reticências ambíguas", async () => {
  const response = await fetch(`${app.url}/assets/js/checkout.js`);
  const script = await response.text();

  assert.equal(response.status, 200);
  assert.match(script, /scrollIntoView/);
  assert.doesNotMatch(script, /Confirmando\.\.\./);
});
