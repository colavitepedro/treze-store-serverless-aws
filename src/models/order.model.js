const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class OrderError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = "OrderError";
    this.statusCode = statusCode;
  }
}

export function normalizeCustomer(customer = {}) {
  const name = String(customer.name ?? "").trim();
  const email = String(customer.email ?? "")
    .trim()
    .toLocaleLowerCase("pt-BR");
  const phone = String(customer.phone ?? "").trim();
  const note = String(customer.note ?? "").trim();

  if (name.length < 3 || name.length > 100) {
    throw new OrderError("Informe seu nome completo.", 422);
  }
  if (!EMAIL_PATTERN.test(email)) {
    throw new OrderError("Informe um e-mail válido.", 422);
  }
  if (phone.replace(/\D/g, "").length < 8 || phone.length > 20) {
    throw new OrderError("Informe um telefone válido.", 422);
  }
  if (note.length > 500) {
    throw new OrderError(
      "A observação deve ter no máximo 500 caracteres.",
      422,
    );
  }

  return { name, email, phone, note };
}
