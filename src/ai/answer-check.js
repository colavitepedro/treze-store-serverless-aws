const PRINT_MATERIAL =
  /plástic\w*|\bPLA\b|\bABS\b|\bPETG\b|resina|\binox\b|\baço\b|alumínio/gi;
const MATERIAL_QUESTION =
  /\bmaterial\b|de que [^?]*feit[oa]|(é|são|feit[oa]s?) (de|em|com) (aço|inox|metal|alumínio|plástico|resina|madeira|vidro|cerâmica|pla)\b/i;
const PAYMENT_QUESTION =
  /\bpix\b|boleto|parcel|(como|onde|posso|dá para|consigo) (eu )?pag(o|ar)\b(?! (até|menos|no máximo))|pagamento|\bfrete\b|cartão (de )?(crédito|débito)|(no|com|aceita\w*) cartão/i;
const PAYMENT_METHOD =
  /\bpix\b|boleto|parcel|cartão de (crédito|débito)|(pag|aceit|usar)[^.]*cart(ão|ões)\b/i;
const FREIGHT_CLAIM =
  /frete.*(calcul|checkout|depende|grátis|gratuito|custa|R\$)|(calcul|grátis|gratuito).*frete/i;
const ARRANGED = /combinad|combinar|combina com (você|o cliente|a loja)/i;
const RETURN_QUESTION =
  /devol|reembols|arrepend|garantia|pol[ií]tica de troca|(aceita|faz|fazem|tem) trocas?\b|trocar (se|caso|depois|a peça|o produto|o pedido)\b/i;
const OTHER_STORE = /outras? lojas?/i;
const NOT_INFORMED = /não (informa|diz|mostra)/i;

export const FIXED_ANSWERS = {
  material:
    "A peça é impressa em 3D, e a loja não informa o material no site. Você pode perguntar quando a loja entrar em contato para combinar o pedido.",
  troca:
    "O site não informa regras de troca, devolução ou garantia. Você pode perguntar quando a loja entrar em contato para combinar o pedido.",
  outra_loja: "Só consigo ajudar com as peças da Trezê.",
  pagamento:
    "O site não cobra nada e não informa quais formas de pagamento a loja aceita. Depois que você registra o pedido, a loja combina com você o pagamento, a entrega e o frete.",
};

const ARRANGED_LATER =
  "O pagamento, a entrega e o frete são combinados com a loja depois do pedido.";

function claimIn(sentence, question) {
  const asked = question.toLowerCase();
  const materials = sentence.match(PRINT_MATERIAL) ?? [];
  if (materials.some((word) => !asked.includes(word.toLowerCase())))
    return "material";
  if (PAYMENT_METHOD.test(sentence) && !NOT_INFORMED.test(sentence))
    return "pagamento";
  if (FREIGHT_CLAIM.test(sentence) && !ARRANGED.test(sentence))
    return "pagamento";
  if (OTHER_STORE.test(sentence)) return "outra_loja";
  return null;
}

export function checkAnswer(question, answer) {
  const sentences = answer.split(/(?<=[.!?])(?=\s)|(?=\n)/);
  const claims = sentences.map((sentence) => claimIn(sentence, question));
  const claim = claims.find(Boolean) ?? null;

  if (RETURN_QUESTION.test(question) && !NOT_INFORMED.test(answer))
    return { claim: "troca", text: FIXED_ANSWERS.troca };
  if (
    MATERIAL_QUESTION.test(question) &&
    (claim === "material" || !NOT_INFORMED.test(answer))
  )
    return { claim: "material", text: FIXED_ANSWERS.material };
  if (PAYMENT_QUESTION.test(question) && (claim || !ARRANGED.test(answer)))
    return { claim: "pagamento", text: FIXED_ANSWERS.pagamento };
  if (!claim) return { claim, text: answer };

  const kept = sentences
    .filter((_, index) => !claims[index])
    .join("")
    .trim();
  if (!kept) return { claim, text: FIXED_ANSWERS[claim] };
  const missingRule = claims.includes("pagamento") && !ARRANGED.test(kept);
  return { claim, text: missingRule ? `${kept} ${ARRANGED_LATER}` : kept };
}
