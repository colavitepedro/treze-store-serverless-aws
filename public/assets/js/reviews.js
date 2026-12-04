import { apiRequest, publicApiRequest } from "./api.js";

export function setupReviews(productId, orderId) {
  const section = document.querySelector("[data-reviews]");
  const summary = section.querySelector("[data-review-summary]");
  const feedback = section.querySelector("[data-review-feedback]");
  const list = section.querySelector("[data-review-list]");
  const more = section.querySelector("[data-review-more]");
  const form = section.querySelector("[data-review-form]");
  const submit = form.querySelector("button");
  const result = section.querySelector("[data-review-result]");
  const path = `/api/products/${encodeURIComponent(productId)}/reviews`;
  let cursor;
  let anchored = false;
  section.hidden = false;
  form.hidden = !orderId;
  if (orderId) section.querySelector("[data-review-help]").hidden = true;

  function revealAnchor() {
    if (anchored || window.location.hash !== "#avaliacoes") return;
    anchored = true;
    section.scrollIntoView({ block: "start" });
  }

  async function load(append = false) {
    more.disabled = true;
    feedback.textContent = "";
    try {
      const page = await publicApiRequest(
        append && cursor
          ? `${path}?cursor=${encodeURIComponent(cursor)}`
          : path,
      );
      const { count, average } = page.summary;
      summary.textContent = count
        ? `${average.toLocaleString("pt-BR")} de 5 · ${count} ${count === 1 ? "avaliação" : "avaliações"}`
        : "Ainda não há avaliações.";
      if (!append) list.replaceChildren();
      for (const review of page.reviews) {
        const card = document.createElement("li");
        const rating = document.createElement("strong");
        rating.textContent = `${review.rating} de 5 · Pedido verificado`;
        card.append(rating);
        if (review.comment) {
          const comment = document.createElement("p");
          comment.textContent = review.comment;
          card.append(comment);
        }
        list.append(card);
      }
      cursor = page.nextCursor;
      more.hidden = !cursor;
      more.textContent = "Mais avaliações";
      requestAnimationFrame(revealAnchor);
    } catch {
      feedback.textContent = "Não foi possível carregar as avaliações.";
      more.textContent = "Tentar carregar novamente";
      more.hidden = false;
    } finally {
      more.disabled = false;
    }
  }

  more.addEventListener("click", () => load(Boolean(cursor)));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!orderId || submit.disabled) return;
    submit.disabled = true;
    result.textContent = "Enviando avaliação…";
    const values = new FormData(form);
    try {
      await apiRequest(path, {
        method: "POST",
        body: JSON.stringify({
          orderId,
          rating: Number(values.get("rating")),
          comment: values.get("comment"),
        }),
      });
      form.hidden = true;
      result.textContent = "Avaliação publicada.";
      await load();
    } catch (error) {
      result.textContent =
        error.code === "REVIEW_ALREADY_EXISTS"
          ? "Você já avaliou este produto."
          : error.status
            ? error.message
            : "Não foi possível enviar. Tente novamente.";
      submit.disabled = false;
      if (error.code === "REVIEW_ALREADY_EXISTS") form.hidden = true;
    }
  });
  load();
}
