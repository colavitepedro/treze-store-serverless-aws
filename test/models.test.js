import test from "node:test";
import assert from "node:assert/strict";
import { validateQuantity } from "../src/models/cart.model.js";
import { normalizeCustomer } from "../src/models/order.model.js";
import { validateProduct } from "../src/models/product.model.js";

test("cria um produto somente com preço e campos obrigatórios válidos", () => {
  const product = validateProduct({
    id: "benchy",
    name: "Mini Barco Benchy",
    description: "Uma miniatura.",
    price: 29.9,
    category: "Miniaturas",
    image: "/benchy.jpg",
    fallbackImage: "/benchy.svg",
  });

  assert.equal(product.id, "benchy");
  assert.equal(product.price, 29.9);
});

test("quantidade válida e limites de carrinho", () => {
  for (const quantity of [1, 99])
    assert.doesNotThrow(() => validateQuantity(quantity));
  for (const quantity of [0, -1, 1.5, 100, "2"])
    assert.throws(() => validateQuantity(quantity), { statusCode: 422 });
});

test("normaliza os dados de checkout e rejeita contato inválido", () => {
  const value = normalizeCustomer({
    name: " Pessoa Teste ",
    email: "PESSOA@EXAMPLE.TEST",
    phone: "11999999999",
  });
  assert.equal(value.name, "Pessoa Teste");
  assert.equal(value.email, "pessoa@example.test");
  assert.throws(() => normalizeCustomer({ ...value, email: "inválido" }), {
    statusCode: 422,
  });
});
