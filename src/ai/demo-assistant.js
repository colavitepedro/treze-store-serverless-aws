// Chat de mentira para o modo local. Não chama a AWS: procura as palavras da
// pergunta no catálogo e monta uma resposta pronta. Serve para trabalhar na
// tela do chat sem gastar nada. Ligado com TREZE_ASSISTANT=demo.

import { randomUUID } from "node:crypto";
import {
  MESSAGE_MAX_LENGTH,
  chatSessionId,
  cleanText,
  createOfflineAssistant,
} from "./assistant.js";
import { filterProducts } from "../services/product.service.js";

const formatPrice = (value) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(
    value,
  );

const STOP_WORDS = new Set(
  "a o as os de da do das dos um uma para pra com que qual quais tem e é eu me".split(
    " ",
  ),
);

export function createDemoAssistant() {
  const offline = createOfflineAssistant();
  return {
    chatEnabled: true,
    search: offline.search,
    async chat(products, { sessionId, message }) {
      const text = cleanText(message, MESSAGE_MAX_LENGTH);
      const words = text
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((word) => word.length > 2 && !STOP_WORDS.has(word));
      const found = [];
      for (const word of words)
        for (const product of filterProducts(products, { search: word }))
          if (!found.includes(product)) found.push(product);
      const picked = found.slice(0, 3);
      const answer = picked.length
        ? `[demonstração] Achei ${picked.length === 1 ? "esta peça" : "estas peças"}: ${picked
            .map((p) => `${p.name} (${formatPrice(p.price)})`)
            .join(
              ", ",
            )}. Toda peça é impressa depois do pedido, em 5 a 7 dias úteis.`
        : "[demonstração] Não achei nada com essas palavras. Diga para quem é a peça ou onde ela vai ficar.";
      return {
        sessionId: chatSessionId(sessionId) ?? randomUUID(),
        answer,
        blocked: false,
        products: picked,
      };
    },
  };
}
