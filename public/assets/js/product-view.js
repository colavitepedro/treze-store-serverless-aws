import { escapeHtml } from "./sanitize.js";
import { PRODUCTION } from "./product-jsonld.js";

export function formatPrice(value) {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(value);
}

/**
 * Miolo da página de produto. O mesmo HTML sai no navegador (product.js) e na
 * página estática gerada por scripts/build-product-pages.mjs, para que preço,
 * disponibilidade e ficha técnica estejam no HTML mesmo sem JavaScript.
 */
// Texto extra do enriquecimento. Fica vazio enquanto o produto não tiver.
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
      <span class="eyebrow">${escapeHtml(product.category)}</span>
      <h1>${escapeHtml(product.name)}</h1>
      <p class="product-detail__description">${escapeHtml(product.description)}</p>
      <strong class="product-detail__price">${formatPrice(product.price)}</strong>
      <p class="product-detail__note">Disponível sob encomenda: produzido em nossa oficina depois do pedido. Prazo estimado: ${prazo}.</p>
      <div class="product-detail__actions">
        <button class="button button--primary button--wide" type="button" data-add-product>Adicionar ao carrinho <span aria-hidden="true">↗</span></button>
        <a class="product-detail__continue" href="/#colecao">Continuar comprando <span aria-hidden="true">↗</span></a>
      </div>
      <p class="catalog-status" data-add-feedback role="status" hidden></p>
      <dl class="product-detail__specs">
        <div><dt>Fabricação</dt><dd>${escapeHtml(PRODUCTION.process)}</dd></div>
        <div><dt>Produção</dt><dd>Sob demanda</dd></div>
        <div><dt>Prazo de produção</dt><dd>${prazo}</dd></div>
        <div><dt>Categoria</dt><dd>${escapeHtml(product.category)}</dd></div>
        <div><dt>Código</dt><dd>${escapeHtml(product.id)}</dd></div>
      </dl>
      <ul class="product-detail__features">
        <li>Produção local e sob demanda</li>
        <li>Material selecionado para maior durabilidade</li>
        <li>Embalagem com menos desperdício</li>
      </ul>
      ${enrichedHtml(product)}
    </div>`;
}
