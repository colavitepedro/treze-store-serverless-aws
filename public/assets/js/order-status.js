const LABELS = {
  processing: "Pedido registrado, processamento em andamento",
  received: "Pedido recebido",
};

const TONES = {
  processing: "is-processing",
  received: "is-received",
};

const data = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "America/Sao_Paulo",
});

export function orderStatusLabel(status) {
  return LABELS[status] ?? "Status indisponível";
}

export function orderStatusTone(status) {
  return TONES[status] ?? "is-unknown";
}

export function orderNumber(id) {
  const digits = String(id ?? "").replace(/^ord_/, "");
  return `#${digits.slice(0, 8).toUpperCase()}`;
}

export function formatOrderDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Data indisponível" : data.format(date);
}

export function orderItemsLabel(count) {
  const total = Number.isInteger(count) && count > 0 ? count : 0;
  return `${total} ${total === 1 ? "item" : "itens"}`;
}
