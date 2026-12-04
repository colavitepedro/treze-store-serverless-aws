import test from "node:test";
import assert from "node:assert/strict";
import {
  formatOrderDate,
  orderItemsLabel,
  orderNumber,
  orderStatusLabel,
  orderStatusTone,
} from "../public/assets/js/order-status.js";

test("usa o mesmo rótulo de status na lista, no detalhe e na confirmação", () => {
  assert.equal(
    orderStatusLabel("processing"),
    "Pedido registrado, processamento em andamento",
  );
  assert.equal(orderStatusLabel("received"), "Pedido recebido");
  assert.equal(orderStatusLabel("canceled"), "Status indisponível");
});

test("associa um tom visual a cada status", () => {
  assert.equal(orderStatusTone("processing"), "is-processing");
  assert.equal(orderStatusTone("received"), "is-received");
  assert.equal(orderStatusTone("canceled"), "is-unknown");
});

test("mostra o número do pedido sem o prefixo interno", () => {
  assert.equal(orderNumber("ord_abc1234567890"), "#ABC12345");
  assert.equal(orderNumber("abc12345"), "#ABC12345");
  assert.equal(orderNumber(undefined), "#");
});

test("formata a data do pedido em pt-BR no fuso de São Paulo", () => {
  assert.equal(
    formatOrderDate("2026-11-27T18:35:00.000Z"),
    "27/11/2026, 15:35",
  );
  assert.equal(formatOrderDate("data-invalida"), "Data indisponível");
});

test("padroniza a contagem de itens", () => {
  assert.equal(orderItemsLabel(1), "1 item");
  assert.equal(orderItemsLabel(4), "4 itens");
  assert.equal(orderItemsLabel(0), "0 itens");
});
