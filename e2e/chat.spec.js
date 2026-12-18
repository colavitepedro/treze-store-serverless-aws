import { expect, test } from "@playwright/test";

// O chat de verdade precisa do Bedrock. Aqui o servidor da porta 43102 roda
// com TREZE_ASSISTANT=demo, que responde com texto pronto e devolve os
// produtos do catálogo. Assim testamos janela, teclado, links e memória da
// conversa sem chamar a AWS.
const demo = "http://127.0.0.1:43102";

test("chat abre pelo botão, responde com link de produto e guarda a conversa", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("https://**/*", (route) => route.abort());
  await page.goto(`${demo}/produto-vaso-gota.html`);
  const abrir = page.locator("[data-chat-open]");
  await expect(abrir).toBeVisible();
  await abrir.click();
  const janela = page.locator("[data-chat]");
  await expect(janela).toBeVisible();
  await expect(
    janela.getByRole("heading", { name: "Atendimento" }),
  ).toBeVisible();

  // A caixa de texto é o foco ao abrir, e Enter envia sem clicar no botão.
  const campo = janela.getByRole("textbox", { name: "Sua pergunta" });
  await expect(campo).toBeFocused();
  await campo.fill("Quero um vaso para presente");
  await page.keyboard.press("Enter");

  const resposta = janela.locator(".chat__message--loja p").last();
  await expect(resposta).toContainText("demonstração");
  const link = janela.locator(".chat__products a").first();
  await expect(link).toContainText("Vaso");
  await expect(campo).toHaveValue("");

  await page.screenshot({ path: "test-results/chat-390.png", fullPage: false });

  // Trocou de página, a conversa continua; F5 também.
  await page.goto(`${demo}/`);
  await page.locator("[data-chat-open]").click();
  await expect(page.locator(".chat__message--cliente")).toHaveCount(1);
  await page.reload();
  await page.locator("[data-chat-open]").click();
  await expect(page.locator(".chat__message--cliente")).toHaveCount(1);

  // O link do produto citado leva à página do produto.
  await page.locator(".chat__products a").first().click();
  await expect(page).toHaveURL(/produto-/);
  await expect(page.locator("h1")).toBeVisible();
});

test("chat fecha com Escape, não aparece no checkout e cabe na tela", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${demo}/`);
  await page.locator("[data-chat-open]").click();
  await expect(page.locator("[data-chat]")).toBeVisible();
  const box = await page.locator("[data-chat]").boundingBox();
  const view = page.viewportSize();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(view.width + 1);
  expect(box.y + box.height).toBeLessThanOrEqual(view.height + 1);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-chat]")).toBeHidden();

  await page.goto(`${demo}/checkout.html`);
  await expect(page.locator("[data-chat-open]")).toHaveCount(0);
});

test("sem Bedrock, o botão some e a busca segue por texto", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator("[data-chat-open]")).toHaveCount(0);
  const search = page.getByRole("searchbox", { name: "Buscar" });
  await search.fill("gota");
  await expect(page.locator("[data-product-grid] .product-card")).toHaveCount(
    1,
  );
});
