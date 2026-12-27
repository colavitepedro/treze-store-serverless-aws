import { formatCurrency } from "./format.js";
import { escapeHtml } from "./sanitize.js";
import { PRODUCTION, categoryPath, productPath } from "./product-jsonld.js";

function enrichedHtml(product) {
  const parts = [];
  if (product.details)
    parts.push(
      `<p class="product-detail__more">${escapeHtml(product.details)}</p>`,
    );
  if (product.uses?.length)
    parts.push(
      `<h2 class="product-detail__subtitle">Bom para</h2><ul class="product-detail__uses">${product.uses.map((use) => `<li>${escapeHtml(use)}</li>`).join("")}</ul>`,
    );
  if (product.faq?.length)
    parts.push(
      `<h2 class="product-detail__subtitle">Perguntas frequentes</h2><dl class="product-detail__faq">${product.faq.map((item) => `<div><dt>${escapeHtml(item.question)}</dt><dd>${escapeHtml(item.answer)}</dd></div>`).join("")}</dl>`,
    );
  return parts.join("\n      ");
}

export function productDetailHtml(product) {
  const prazo = `${PRODUCTION.leadTimeMinDays} a ${PRODUCTION.leadTimeMaxDays} dias úteis`;
  return `
    <div class="product-detail__media"><img src="${escapeHtml(product.image)}" srcset="${escapeHtml(product.imageSmall)} 320w, ${escapeHtml(product.imageMedium)} 400w, ${escapeHtml(product.image)} 480w" sizes="(max-width: 900px) calc(100vw - 32px), 50vw" alt="${escapeHtml(product.alt)}" decoding="async" width="720" height="720"></div>
    <div class="product-detail__info">
      <a class="product-detail__category" href="${categoryPath(product.category)}">${escapeHtml(product.category)}</a>
      <h1>${escapeHtml(product.name)}</h1>
      <p class="product-detail__description">${escapeHtml(product.description)}</p>
      <strong class="product-detail__price">${formatCurrency(product.price)}</strong>
      <p class="product-detail__note">Disponível sob encomenda.</p>
      <div class="product-detail__actions">
        <button class="button button--primary button--wide" type="button" data-add-product>Adicionar ao carrinho</button>
        <a class="product-detail__continue" href="/#colecao">Continuar comprando</a>
      </div>
      <p class="catalog-status" data-add-feedback role="status" hidden></p>
      ${enrichedHtml(product)}
      <dl class="product-detail__specs">
        <div><dt>Fabricação</dt><dd>${escapeHtml(PRODUCTION.process)}</dd></div>
        <div><dt>Produção</dt><dd>Sob demanda</dd></div>
        <div><dt>Prazo de produção</dt><dd>${prazo}</dd></div>
      </dl>
    </div>`;
}

export function productCardHtml(product) {
  return `
    <a class="product-card__link" href="${productPath(product)}">
      <div class="product-card__media">
        <img src="${escapeHtml(product.image)}" srcset="${escapeHtml(product.imageSmall)} 320w, ${escapeHtml(product.imageMedium)} 400w, ${escapeHtml(product.image)} 480w" sizes="(max-width: 720px) calc((100vw - 46px) / 2), 25vw" alt="${escapeHtml(product.alt)}" loading="lazy" decoding="async" width="480" height="480">
      </div>
      <div class="product-card__body">
        <h3>${escapeHtml(product.name)}</h3>
        <strong>${formatCurrency(product.price)}</strong>
      </div>
    </a>`;
}

export function relatedProducts(product, products) {
  const same = products.filter((item) => item.category === product.category);
  const index = same.findIndex((item) => item.id === product.id);
  return [...same.slice(index + 1), ...same.slice(0, index)].slice(0, 4);
}

export function relatedHtml(product, products) {
  const cards = relatedProducts(product, products).map(
    (item) =>
      `<article class="product-card">${productCardHtml(item)}</article>`,
  );
  if (!cards.length) return "";
  return `<h2 id="related-title">Mais em ${escapeHtml(product.category)}</h2>
      <div class="product-grid">${cards.join("")}</div>`;
}
