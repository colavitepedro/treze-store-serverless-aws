import { attachImageFallback, fetchCatalog } from "./catalog.js";
import { addToCart } from "./cart.js";
import { setupReviews } from "./reviews.js";
import { applyProductJsonLd } from "./product-jsonld.js";
import { productDetailHtml } from "./product-view.js";

const content = document.querySelector("[data-product-content]");
const status = document.querySelector("[data-product-status]");
const params = new URLSearchParams(window.location.search);
// página estática (/produto-<id>.html) traz o id no body; a antiga usa ?id=
const productId = params.get("id") ?? document.body.dataset.productId;

function renderProduct(product) {
  document.title = `${product.name} | Trezê`;
  // a página estática já vem com o produto no HTML: só liga o botão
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
        button.textContent = "Adicionado ao carrinho ✓";
      } catch (error) {
        button.disabled = false;
        button.textContent = "Tentar novamente";
        feedback.hidden = false;
        feedback.textContent = error.message;
      }
    });
}

async function init() {
  try {
    const products = await fetchCatalog();
    const product = products.find((item) => item.id === productId);

    if (!product) throw new Error("Peça não encontrada.");
    renderProduct(product);
    applyProductJsonLd(document, product, window.location.origin);
    status.hidden = true;
    setupReviews(product.id, params.get("pedido"));
  } catch (error) {
    status.textContent = error.message;
  }
}

init();
