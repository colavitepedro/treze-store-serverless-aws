import { test, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  ate,
  categorias,
  porCategoria,
  primeiraSugerida,
  total,
} from "./catalogo.js";

test.beforeEach(async ({ context }) => {
  await context.route("https://**/*", (route) => route.abort());
});

async function prepareCheckout(page) {
  await page.goto("/produto.html?id=vasos-esculturais");
  await page.locator("[data-add-product]").click();
  await expect(page.locator("[data-add-product]")).toContainText("Adicionado");
  await page.goto("/carrinho.html");
  await expect(page.locator("[data-cart-summary]")).toBeVisible();
  await page.getByRole("link", { name: /Finalizar pedido/ }).click();
  await expect(page.locator("[data-checkout-content]")).toBeVisible();
  await page.locator('[name="name"]').fill("Cliente de Teste");
  await page.locator('[name="email"]').fill("cliente@example.test");
  await page.locator('[name="phone"]').fill("11999999999");
}

async function confirmOrder(page) {
  await page.getByRole("button", { name: /Continuar para revisão/ }).click();
  await expect(page.locator("[data-checkout-review]")).toBeVisible();
  await page.getByRole("button", { name: /Confirmar pedido/ }).click();
}

test("compra completa usa cookie HttpOnly e observa o pedido processado pelos handlers reais", async ({
  page,
  context,
}) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepareCheckout(page);
  const post = page.waitForResponse(
    (r) => r.url().endsWith("/api/orders") && r.request().method() === "POST",
  );
  await confirmOrder(page);
  const result = await (await post).json();
  expect(result.data.status).toBe("processing");
  expect(result.data.total).toBe(89.9);
  await expect(page.locator("[data-checkout-success]")).toBeVisible();
  const cookie = (await context.cookies()).find(
    (c) => c.name === "treze-session",
  );
  expect(cookie.httpOnly).toBe(true);
  expect(cookie.sameSite).toBe("Lax");
  await page.locator("[data-order-link]").click();
  await expect(page.locator("[data-order-status]")).toHaveText(
    "Pedido recebido",
    { timeout: 12000 },
  );
  await expect(page.locator("[data-order-customer]")).toHaveText(
    "Cliente de Teste",
  );
  await page.evaluate(() => localStorage.clear());
  await page.goto("/pedidos.html");
  await expect(page.locator("[data-orders-list] .order-card")).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("pedido recebido habilita avaliação pública, persistente e sem dados da sessão", async ({
  page,
  browser,
}) => {
  const comment = `Acabamento excelente <3 · ${randomUUID()}`;
  await page.setViewportSize({ width: 390, height: 844 });
  await prepareCheckout(page);
  await confirmOrder(page);
  await page.locator("[data-order-link]").click();
  await page.getByRole("link", { name: /Avaliar Vasos Esculturais/ }).click();
  await expect(page).toHaveURL(/#avaliacoes$/);
  await expect(page.locator("#review-title")).toBeInViewport();
  await page.getByLabel("Nota").selectOption("5");
  await page.getByLabel("Comentário público").fill(comment);
  await page.getByRole("button", { name: "Publicar avaliação" }).click();
  await expect(page.getByText("Avaliação publicada.")).toBeVisible();
  await page.reload();
  await expect(page.getByText(comment, { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
  const visitor = await browser.newContext();
  try {
    await visitor.route("https://**/*", (route) => route.abort());
    const publicPage = await visitor.newPage();
    await publicPage.goto(
      new URL("/produto.html?id=vasos-esculturais", page.url()).href,
    );
    await expect(publicPage.getByText(comment, { exact: true })).toBeVisible();
    await expect(publicPage.getByText("Cliente de Teste")).toHaveCount(0);
    await expect(
      publicPage.getByRole("button", { name: "Publicar avaliação" }),
    ).toHaveCount(0);
  } finally {
    await visitor.close();
  }
});

test("pedido confirmado continua visível quando falha apenas a atualização auxiliar do carrinho", async ({
  page,
}) => {
  await prepareCheckout(page);
  let ordered = false;
  await page.route("**/api/orders", async (route) => {
    const result = await route.fetch();
    ordered = result.status() === 201;
    await route.fulfill({ response: result });
  });
  await page.route("**/api/carts/*", async (route) => {
    if (ordered && route.request().method() === "GET")
      await route.abort("failed");
    else await route.continue();
  });
  await confirmOrder(page);
  await expect(page.locator("[data-checkout-success]")).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.getItem("treze-order-history")),
  ).toBeNull();
  await page.goto("/pedidos.html");
  await expect(page.locator("[data-orders-list] .order-card")).toHaveCount(1);
});

test("timeout após commit permite reenvio com a mesma chave e recupera o mesmo pedido", async ({
  page,
}) => {
  await prepareCheckout(page);
  const keys = [];
  let savedId;
  await page.route("**/api/orders", async (route) => {
    keys.push(route.request().headers()["idempotency-key"]);
    const result = await route.fetch();
    const body = await result.json();
    if (!savedId) {
      savedId = body.data.id;
      await route.abort("timedout");
    } else {
      expect(body.data.id).toBe(savedId);
      expect(result.status()).toBe(200);
      await route.fulfill({ response: result });
    }
  });
  await confirmOrder(page);
  await expect(page.locator("[data-checkout-status]")).toBeVisible();
  await page.reload();
  await expect(page.locator("[data-checkout-content]")).toBeVisible();
  await page.locator('[name="name"]').fill("Cliente de Teste");
  await page.locator('[name="email"]').fill("cliente@example.test");
  await page.locator('[name="phone"]').fill("11999999999");
  await confirmOrder(page);
  await expect(page.locator("[data-checkout-success]")).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
});

test("confirmações repetidas durante o envio criam um só pedido", async ({
  page,
}) => {
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  let attempts = 0;
  await prepareCheckout(page);
  await page.route("**/api/orders", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    attempts++;
    await pending;
    await route.continue();
  });
  await confirmOrder(page);
  try {
    await expect.poll(() => attempts).toBe(1);
    const submit = page.locator('[data-checkout-form] button[type="submit"]');
    await expect(submit).toBeDisabled();
    await submit.press("Enter");
  } finally {
    release();
  }
  await expect(page.locator("[data-checkout-success]")).toBeVisible();
  await page.goto("/pedidos.html");
  await expect(page.locator("[data-orders-list] .order-card")).toHaveCount(1);
  expect(attempts).toBe(1);
});

for (const refreshFails of [false, true]) {
  test(`mudança de preço exige nova revisão${refreshFails ? " e bloqueia se a atualização falhar" : " antes do segundo envio"}`, async ({
    page,
  }) => {
    await prepareCheckout(page);
    let attempts = 0;
    const bodies = [];
    await page.route("**/api/carts/*", async (route) => {
      if (attempts === 1 && route.request().method() === "GET") {
        if (refreshFails) return route.abort("failed");
        const result = await route.fetch();
        const { data } = await result.json();
        data.total = 99.9;
        data.items[0].lineTotal = 99.9;
        data.version = data.version + 70;
        return route.fulfill({ response: result, json: { data } });
      }
      return route.continue();
    });
    await page.route("**/api/orders", async (route) => {
      attempts++;
      bodies.push(route.request().postDataJSON());
      if (attempts === 1)
        return route.fulfill({
          status: 409,
          json: { error: "Preço mudou.", code: "PRICE_CHANGED" },
        });
      await route.fulfill({
        status: 201,
        json: {
          data: {
            id: "order-preco-revisado",
            status: "processing",
            total: 99.9,
          },
        },
      });
    });
    await page.getByRole("button", { name: /Continuar para revisão/ }).click();
    await expect(page.locator("[data-checkout-review]")).toBeVisible();
    const button = page.locator('[data-checkout-form] button[type="submit"]');
    await button.click();
    const status = page.locator("[data-checkout-status]");
    if (refreshFails) {
      await expect(status).toContainText(/recarregue/i);
      await expect(button).toBeDisabled();
      expect(attempts).toBe(1);
      expect(bodies[0].cartVersion).toEqual(expect.any(Number));
    } else {
      await expect(page.locator("[data-checkout-total]").first()).toContainText(
        "99,90",
      );
      await expect(status).toContainText(/revise/i);
      expect(attempts).toBe(1);
      await page
        .getByRole("button", { name: /Continuar para revisão/ })
        .click();
      await button.click();
      await expect(page.locator("[data-checkout-success]")).toBeVisible();
      expect(attempts).toBe(2);
      expect(bodies[1].cartVersion).toBe(bodies[0].cartVersion + 70);
    }
  });
}

test("alteração concorrente do carrinho exige nova revisão e o pedido grava o total revisado", async ({
  page,
  context,
}) => {
  await prepareCheckout(page);
  const before = await page
    .locator("[data-checkout-total]")
    .first()
    .innerText();
  const cartId = await page.evaluate(() =>
    localStorage.getItem("treze-cart-id"),
  );
  const changed = await context.request.post(`/api/carts/${cartId}/items`, {
    headers: { origin: "http://127.0.0.1:43101" },
    data: { productId: "vasos-esculturais", quantity: 1 },
  });
  expect(changed.status()).toBe(201);
  const first = page.waitForResponse(
    (r) => r.url().endsWith("/api/orders") && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: /Continuar para revisão/ }).click();
  await expect(page.locator("[data-checkout-review]")).toBeVisible();
  await page.getByRole("button", { name: /Confirmar pedido/ }).click();
  const refused = await first;
  expect(refused.status()).toBe(409);
  await expect(page.locator("[data-checkout-status]")).toContainText(
    /carrinho mudou/i,
  );
  const reviewed = await page
    .locator("[data-checkout-total]")
    .first()
    .innerText();
  expect(reviewed).not.toBe(before);
  const expected = Number(reviewed.replace(/[^\d,]/g, "").replace(",", "."));
  const second = page.waitForResponse(
    (r) => r.url().endsWith("/api/orders") && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: /Continuar para revisão/ }).click();
  await page.getByRole("button", { name: /Confirmar pedido/ }).click();
  const confirmed = await second;
  expect(confirmed.status()).toBe(201);
  expect((await confirmed.json()).data.total).toBe(expected);
  await expect(page.locator("[data-checkout-success]")).toBeVisible();
});

test("revisão mostra contato e total antes de confirmar e permite voltar", async ({
  page,
}) => {
  await prepareCheckout(page);
  await page.getByRole("button", { name: /Continuar para revisão/ }).click();
  const review = page.locator("[data-checkout-review]");
  await expect(review).toBeVisible();
  await expect(page.locator("[data-review-name]")).toHaveText(
    "Cliente de Teste",
  );
  await expect(page.locator("[data-review-email]")).toHaveText(
    "cliente@example.test",
  );
  await expect(page.locator("[data-review-total]")).toHaveText(/89,90/);
  await page.locator("[data-review-back]").click();
  await expect(review).toBeHidden();
  await expect(page.locator('[name="name"]')).toBeEnabled();
});

test("consulta por número e e-mail abre o pedido em outro navegador e permite repetir", async ({
  page,
  browser,
}) => {
  await prepareCheckout(page);
  const post = page.waitForResponse(
    (r) => r.url().endsWith("/api/orders") && r.request().method() === "POST",
  );
  await confirmOrder(page);
  await (await post).finished();
  const confirmation = page.locator("[data-order-id]");
  await expect(confirmation).toHaveText(/^#[A-F0-9]{8}$/);
  const number = await confirmation.textContent();
  await page.locator("[data-order-link]").click();
  await expect(page.locator(".order-timeline__step.is-done")).toHaveCount(2, {
    timeout: 12000,
  });

  const other = await browser.newContext();
  await other.route("https://**/*", (route) => route.abort());
  const guest = await other.newPage();
  await guest.goto("/pedidos.html");
  await guest.locator('[data-lookup-form] [name="number"]').fill(number);
  await guest
    .locator('[data-lookup-form] [name="email"]')
    .fill("cliente@example.test");
  await guest.locator('[data-lookup-form] button[type="submit"]').click();
  await expect(guest).toHaveURL(/pedido\.html\?id=/);
  await expect(guest.locator("[data-lookup-notice]")).toBeVisible();
  await expect(guest.locator("[data-order-items] .order-item")).toHaveCount(1);
  await expect(guest.locator("[data-order-status]")).toHaveText(
    /Pedido recebido/,
  );

  await guest.locator("[data-reorder]").click();
  await expect(guest).toHaveURL(/carrinho\.html/);
  await expect(guest.locator(".cart-item")).toHaveCount(1);
  await expect(guest.locator("[data-cart-feedback]")).toContainText(
    /1 item adicionado/,
  );
  await other.close();
});

test("remover item do carrinho oferece desfazer", async ({ page }) => {
  await page.goto("/produto.html?id=vasos-esculturais");
  await page.locator("[data-add-product]").click();
  await expect(page.locator("[data-add-product]")).toContainText("Adicionado");
  await page.goto("/carrinho.html");
  await expect(page.locator(".cart-item")).toHaveCount(1);
  await page.locator("[data-remove]").first().click();
  await expect(page.locator("[data-cart-undo]")).toBeVisible();
  await page.locator("[data-cart-undo-action]").click();
  await expect(page.locator(".cart-item")).toHaveCount(1);
  await expect(page.locator("[data-cart-undo]")).toBeHidden();
});

test("catálogo indisponível mostra erro e recarrega ao tentar de novo", async ({
  page,
}) => {
  let offline = true;
  await page.route("**/products.json", async (route) => {
    if (offline) return route.fulfill({ status: 503, body: "" });
    return route.continue();
  });
  await page.goto("/");
  const status = page.locator("[data-catalog-status]");
  const retry = page.locator("[data-catalog-retry]");
  await expect(status).toHaveText("Não foi possível carregar o catálogo.");
  await expect(retry).toBeVisible();
  await expect(page.locator("[data-product-grid] .product-card")).toHaveCount(
    0,
  );
  offline = false;
  await retry.click();
  await expect(page.locator("[data-product-grid] .product-card")).toHaveCount(
    total,
  );
  await expect(retry).toBeHidden();
  await expect(page.locator("[data-result-count]")).toHaveText(
    `${total} peças encontradas`,
  );
  await expect(page.locator("[data-category] option")).toHaveCount(
    categorias.length + 1,
  );
});

test("ordena a vitrine por preço e mantém o filtro aplicado", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator("[data-product-grid] .product-card")).toHaveCount(
    total,
  );
  await page.locator("[data-sort]").selectOption("price-asc");
  const precos = await page
    .locator("[data-product-grid] .product-card strong")
    .allTextContents();
  const valores = precos.map((texto) =>
    Number(texto.replace(/[^\d,]/g, "").replace(",", ".")),
  );
  assert.deepEqual(
    valores,
    [...valores].sort((a, b) => a - b),
  );
  const jogos = "Jogos e Quebra-cabeças";
  await page.locator("[data-category]").selectOption(jogos);
  await expect(page.locator("[data-product-grid] .product-card")).toHaveCount(
    porCategoria(jogos),
  );
  await expect(page.locator("[data-result-count]")).toHaveText(
    `${porCategoria(jogos)} peças encontradas`,
  );
});

test("filtra por preço, mostra o filtro ativo e limpa pelo chip", async ({
  page,
}) => {
  await page.goto("/");
  await page.locator("[data-price]").selectOption("0-50");
  await expect(page.locator("[data-product-grid] .product-card")).toHaveCount(
    ate(50),
  );
  await expect(page.locator("[data-active-filters] .chip")).toHaveCount(1);
  await page.locator("[data-active-filters] .chip").click();
  await expect(page.locator("[data-product-grid] .product-card")).toHaveCount(
    total,
  );
  await expect(page.locator("[data-active-filters]")).toBeHidden();
});

test("busca sem resultado oferece categorias para continuar", async ({
  page,
}) => {
  await page.goto("/");
  await page.locator("[data-search]").fill("zzzz");
  await expect(page.locator("[data-catalog-status]")).toHaveText(
    /Nenhuma peça com esses filtros/,
  );
  const sugestao = page.locator("[data-catalog-suggestions] .chip").first();
  await expect(sugestao).toHaveText(primeiraSugerida);
  await sugestao.click();
  await expect(page.locator("[data-product-grid] .product-card")).toHaveCount(
    porCategoria(primeiraSugerida),
  );
});

test("Documentação abre pelo menu e contém apenas o diagrama no conteúdo principal", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "Navegação principal" })
    .getByRole("link", { name: "Documentação" })
    .click();
  await expect(page).toHaveURL(/documentacao\.html$/);
  const main = page.getByRole("main");
  const diagram = main.getByRole("img", { name: /arquitetura.*trezê/i });
  await expect(diagram).toBeVisible();
  await expect
    .poll(() => diagram.evaluate((img) => img.naturalWidth))
    .toBeGreaterThan(0);
  await expect(main.locator("p, video, iframe")).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(diagram).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
});

test("outro visitante não lê pedido e origem não autorizada não altera carrinho", async ({
  browser,
}) => {
  const first = await browser.newContext();
  const second = await browser.newContext();
  try {
    const base = "http://127.0.0.1:43101";
    const opts = { headers: { origin: base } };
    await first.request.post(`${base}/api/session`, { ...opts, data: {} });
    await second.request.post(`${base}/api/session`, { ...opts, data: {} });
    const cart = (
      await (
        await first.request.post(`${base}/api/carts`, { ...opts, data: {} })
      ).json()
    ).data;
    expect(
      (await second.request.get(`${base}/api/carts/${cart.id}`)).status(),
    ).toBe(404);
    expect(
      (
        await first.request.post(`${base}/api/carts/${cart.id}/items`, {
          headers: { origin: "https://evil.test" },
          data: { productId: "vasos-esculturais", quantity: 1 },
        })
      ).status(),
    ).toBe(403);
    const filled = await first.request.post(
      `${base}/api/carts/${cart.id}/items`,
      {
        ...opts,
        data: { productId: "vasos-esculturais", quantity: 1 },
      },
    );
    const reviewedCart = (await filled.json()).data;
    const placed = await first.request.post(`${base}/api/orders`, {
      headers: { origin: base, "idempotency-key": "isolation-order-test-key" },
      data: {
        cartId: cart.id,
        cartVersion: reviewedCart.version,
        customer: {
          name: "Pessoa Teste",
          email: "pessoa@example.test",
          phone: "11999999999",
        },
      },
    });
    expect(placed.status()).toBe(201);
    const order = (await placed.json()).data;
    expect(
      (await second.request.get(`${base}/api/orders/${order.id}`)).status(),
    ).toBe(404);
  } finally {
    await first.close();
    await second.close();
  }
});

test("telas públicas e estados sem pedido cabem no celular e no desktop", async ({
  page,
}) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    for (const [url, selector] of [
      ["/", "[data-product-grid] .product-card"],
      ["/produto.html?id=vasos-esculturais", "[data-add-product]"],
      ["/carrinho.html", "[data-cart-empty]"],
      ["/checkout.html", "[data-checkout-empty]"],
      ["/pedidos.html", "[data-orders-empty]"],
      ["/pedido.html", "[data-order-empty]"],
      ["/documentacao.html", "main img"],
    ]) {
      expect((await page.goto(url)).ok(), url).toBe(true);
      await expect(page.locator(selector).first()).toBeVisible();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        url,
      ).toBeLessThanOrEqual(width);
    }
  }
  expect(errors).toEqual([]);
});
