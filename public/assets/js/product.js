import { attachImageFallback, fetchCatalog } from "./catalog.js";
import { addToCart } from "./cart.js";
import { setupReviews } from "./reviews.js";
import { applyProductJsonLd } from "./product-jsonld.js";
import {
  productDetailHtml,
  relatedHtml,
  relatedProducts,
} from "./product-view.js";

const content = document.querySelector("[data-product-content]");
const status = document.querySelector("[data-product-status]");
const params = new URLSearchParams(window.location.search);

const productId = params.get("id") ?? document.body.dataset.productId;

function renderProduct(product) {
  document.title = `${product.name} | Trezê`;

  if (content.dataset.prerendered !== product.id)
    content.innerHTML = productDetailHtml(product);

  attachImageFallback(content.querySelector("img"), product.fallbackImage);

  content
    .querySelector("[data-add-product]")
    .addEventListener("click", async (event) => {
      const button = event.currentTarget;
      const feedback = content.querySelector("[data-add-feedback]");
      button.disabled = true;
      button.textContent = "Adicionando...";

      try {
        await addToCart(product);
        button.textContent = "Adicionado ao carrinho";
        const next = content.querySelector(".product-detail__continue");
        next.textContent = "Ver carrinho";
        next.href = "/carrinho.html";
      } catch (error) {
        button.disabled = false;
        button.textContent = "Tentar novamente";
        feedback.hidden = false;
        feedback.textContent = error.message;
      }
    });
}

function renderRelated(product, products) {
  const section = document.querySelector("[data-related]");
  if (section.hidden) section.innerHTML = relatedHtml(product, products);
  section.hidden = !section.innerHTML.trim();
  const images = section.querySelectorAll("img");
  relatedProducts(product, products).forEach((item, index) =>
    attachImageFallback(images[index], item.fallbackImage),
  );
}

async function init() {
  try {
    const products = await fetchCatalog();
    const product = products.find((item) => item.id === productId);

    if (!product) throw new Error("Peça não encontrada.");
    renderProduct(product);
    renderRelated(product, products);
    applyProductJsonLd(document, product, window.location.origin);
    status.hidden = true;
    setupReviews(product.id, params.get("pedido"));
  } catch (error) {
    status.textContent = error.message;
  }
}

init();
