import { expect, test } from "@playwright/test";
import { porCategoria, primeiraSugerida, produtos, total } from "./catalogo.js";

for (const width of [390, 1440]) {
  test(`busca pelo teclado, recupera filtros incompatíveis e carrega a imagem em ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.route("https://**/*", (route) => route.abort());
    await page.goto("/");
    const cards = page.locator("[data-product-grid] .product-card");
    await expect(cards).toHaveCount(total);
    const search = page.getByRole("searchbox", { name: "Buscar" });
    await search.focus();
    await page.keyboard.type("piramide maia");
    await expect(search).toBeFocused();
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText("Pirâmide Maia");
    const image = cards.getByRole("img");
    await image.scrollIntoViewIfNeeded();
    await expect
      .poll(() => image.evaluate((img) => img.naturalWidth))
      .toBeGreaterThan(0);
    const price = page.locator("[data-price]");
    const sort = page.locator("[data-sort]");
    await sort.selectOption("price-desc");
    await price.selectOption("100-");
    await expect(cards).toHaveCount(0);
    const suggestion = page
      .locator("[data-catalog-suggestions]")
      .getByRole("button")
      .first();
    await suggestion.focus();
    await page.keyboard.press("Enter");
    await expect(cards).toHaveCount(porCategoria(primeiraSugerida));
    await expect(price).toHaveValue("");
    await expect(sort).toHaveValue("price-desc");
    const category = page.locator("[data-category]");
    await expect(category).toBeFocused();
    const chip = page.getByRole("button", { name: /Remover filtro/ });
    await chip.focus();
    await page.keyboard.press("Enter");
    await expect(category).toBeFocused();
    await expect(cards).toHaveCount(total);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  });
}

test("menu mobile fecha com Escape e ao acessar a coleção sem encobrir o título", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 850 });
  await page.route("https://**/*", (route) => route.abort());
  await page.goto("/");
  const menu = page.locator("[data-menu-toggle]");
  const navigation = page.getByRole("navigation", {
    name: "Navegação principal",
  });
  const collection = navigation.getByRole("link", { name: "Peças" });
  await menu.press("Enter");
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await collection.focus();
  await page.keyboard.press("Escape");
  await expect(navigation).toBeHidden();
  await expect(menu).toBeFocused();
  await menu.press("Enter");
  await collection.press("Enter");
  await expect(page).toHaveURL(/#colecao$/);
  await expect(navigation).toBeHidden();
  const title = page.getByRole("heading", {
    name: "Todas as peças",
  });
  await expect(title).toBeInViewport();
  await expect
    .poll(() =>
      title.evaluate(
        (element) =>
          element.getBoundingClientRect().top -
          document.querySelector(".site-header").getBoundingClientRect().bottom,
      ),
    )
    .toBeGreaterThanOrEqual(0);
});

test("imagem responsiva indisponível é substituída na vitrine e no produto", async ({
  page,
}) => {
  await page.route("https://**/*", (route) => route.abort());
  await page.route(
    "**/assets/images/products/vasos-esculturais-*.webp",
    (route) => route.fulfill({ status: 404 }),
  );
  await page.goto("/");
  const card = page
    .locator("[data-product-grid] .product-card")
    .filter({ hasText: "Vasos Esculturais" });
  const images = [
    card.getByRole("img"),
    page.locator("main").getByRole("img").first(),
  ];
  for (const [index, image] of images.entries()) {
    if (index === 1) await card.getByRole("link").click();
    await image.scrollIntoViewIfNeeded();
    await expect
      .poll(() =>
        image.evaluate(
          (img) => img.naturalWidth && new URL(img.currentSrc).pathname,
        ),
      )
      .toBe("/assets/images/produto-fallback.svg");
    await expect(image).not.toHaveAttribute("srcset", /.+/);
  }
});

test("resultado da busca que chega depois não tira o foco do teclado", async ({
  page,
}) => {
  let release;
  const waiting = new Promise((resolve) => (release = resolve));
  await page.route("**/api/search*", async (route) => {
    await waiting;
    await route.fulfill({
      json: {
        data: {
          mode: "semantica",
          products: produtos.filter((p) => p.id === "arandela-geodesica"),
        },
      },
    });
  });
  await page.goto("/");
  const cards = page.locator("[data-product-grid] .product-card");
  await expect(cards).toHaveCount(total);
  const search = page.getByRole("searchbox", { name: "Buscar" });
  const requested = page.waitForRequest("**/api/search*");
  await search.fill("xyzabc");
  await expect(cards).toHaveCount(0);
  await page
    .locator("[data-catalog-suggestions]")
    .getByRole("button")
    .first()
    .focus();
  await requested;
  release();
  await expect(cards).toHaveCount(1);
  await expect(search).toBeFocused();
});

test("filtro e link de categoria do produto abrem a grade filtrada", async ({
  page,
}) => {
  await page.goto("/");
  await page.locator("[data-category]").selectOption("Bichos");
  const cards = page.locator("[data-product-grid] .product-card");
  await expect(cards).toHaveCount(porCategoria("Bichos"));
  await expect(page.locator("[data-category]")).toHaveValue("Bichos");
  await expect(page.locator("#collection-title")).toHaveText("Bichos");
  await cards.first().getByRole("link").click();
  await expect(page.locator("[data-related] .product-card")).toHaveCount(4);
  await page.locator(".product-detail__category").click();
  await expect(cards).toHaveCount(porCategoria("Bichos"));
});

test("foto indisponível em outras peças da categoria é substituída", async ({
  page,
}) => {
  await page.route("**/assets/images/products/vaso-gota-*.webp", (route) =>
    route.fulfill({ status: 404 }),
  );
  await page.goto("/produto-vasos-esculturais.html");
  const image = page
    .locator("[data-related] .product-card")
    .filter({ hasText: "Vaso Gota" })
    .getByRole("img");
  await image.scrollIntoViewIfNeeded();
  await expect(image).toHaveAttribute(
    "src",
    "/assets/images/produto-fallback.svg",
  );
});
