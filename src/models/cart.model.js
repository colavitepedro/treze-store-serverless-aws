export const MAX_ITEM_QUANTITY = 99;

export class CartError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = "CartError";
    this.statusCode = statusCode;
  }
}

export function validateQuantity(quantity) {
  if (
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    quantity > MAX_ITEM_QUANTITY
  ) {
    throw new CartError(
      `A quantidade deve ser um número inteiro entre 1 e ${MAX_ITEM_QUANTITY}.`,
      422,
    );
  }
}
