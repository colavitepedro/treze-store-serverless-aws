// Enriquecimento do catálogo com o Amazon Bedrock.
//
// O modelo recebe só o que a loja já sabe de cada produto e devolve texto
// complementar: descrição detalhada, usos, palavras-chave e perguntas
// frequentes. A validação abaixo recusa respostas fora do formato ou com
// números que não existem no produto, para não publicar medida inventada.

export const ENRICHED_FIELDS = ["details", "uses", "tags", "faq"];

export const ENRICHMENT_SYSTEM_PROMPT = `Você escreve textos de catálogo para a Trezê, uma loja brasileira de peças impressas em 3D.

Regras:
- Use somente as informações do produto enviado. Não invente medidas, peso, material, cores, acabamento, garantia ou prazos.
- Toda peça é impressa em 3D, feita sob encomenda e produzida em 5 a 7 dias úteis.
- Escreva em português do Brasil, com frases curtas e simples, sem exageros de propaganda.
- Responda apenas com um objeto JSON, sem texto antes ou depois.

Formato da resposta:
{
  "details": "descrição de 2 a 4 frases sobre o que é a peça e onde ela fica bem",
  "uses": ["de 2 a 4 usos ou ocasiões, cada um com até 8 palavras"],
  "tags": ["de 4 a 8 palavras-chave em minúsculas"],
  "faq": [
    { "question": "pergunta que um cliente faria", "answer": "resposta curta" }
  ]
}

Inclua de 2 a 3 perguntas no campo faq.`;

export function enrichmentPrompt(product) {
  const source = {
    nome: product.name,
    categoria: product.category,
    preco: product.price,
    descricao: product.description,
  };
  return `Produto:\n${JSON.stringify(source, null, 2)}`;
}

function text(value, min, max) {
  return (
    typeof value === "string" &&
    value.trim().length >= min &&
    value.trim().length <= max
  );
}

function list(value, min, max, check) {
  return (
    Array.isArray(value) &&
    value.length >= min &&
    value.length <= max &&
    value.every(check)
  );
}

// Números aceitos: os que já aparecem no produto e o prazo de produção.
function allowedNumbers(product) {
  const source = [product.name, product.description, product.category].join(
    " ",
  );
  const numbers = new Set(source.match(/\d+/g) ?? []);
  for (const value of ["3", "5", "7"]) numbers.add(value);
  for (const part of String(product.price).split(".")) numbers.add(part);
  numbers.add(Number(product.price).toFixed(2).replace(".", ","));
  return numbers;
}

function unknownNumbers(product, enrichment) {
  const allowed = allowedNumbers(product);
  const written = JSON.stringify(enrichment).match(/\d+(?:,\d+)?/g) ?? [];
  return written.filter((value) => !allowed.has(value));
}

export function parseEnrichment(raw) {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end <= start)
    throw new Error("A resposta não tem um objeto JSON.");
  return JSON.parse(raw.slice(start, end + 1));
}

export function validateEnrichment(product, data) {
  const errors = [];
  if (!text(data?.details, 60, 700)) errors.push("details");
  if (!list(data?.uses, 2, 4, (item) => text(item, 3, 80))) errors.push("uses");
  if (!list(data?.tags, 4, 8, (item) => text(item, 2, 40))) errors.push("tags");
  if (
    !list(
      data?.faq,
      2,
      3,
      (item) => text(item?.question, 8, 160) && text(item?.answer, 8, 400),
    )
  )
    errors.push("faq");
  if (errors.length)
    throw new Error(`Campos fora do formato: ${errors.join(", ")}.`);
  const numbers = unknownNumbers(product, data);
  if (numbers.length)
    throw new Error(`Números que não estão no produto: ${numbers.join(", ")}.`);
  return {
    details: data.details.trim(),
    uses: data.uses.map((item) => item.trim()),
    tags: [...new Set(data.tags.map((item) => item.trim().toLowerCase()))],
    faq: data.faq.map((item) => ({
      question: item.question.trim(),
      answer: item.answer.trim(),
    })),
  };
}

export function isEnriched(product) {
  return ENRICHED_FIELDS.every((field) => product[field] !== undefined);
}

/**
 * Enriquece um produto. `converse` recebe { system, prompt } e devolve o texto
 * do modelo. Uma resposta inválida ganha mais uma tentativa; depois disso o
 * erro sobe e o produto fica como estava.
 */
export async function enrichProduct(product, converse, attempts = 2) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const raw = await converse({
        system: ENRICHMENT_SYSTEM_PROMPT,
        prompt: enrichmentPrompt(product),
      });
      return {
        ...product,
        ...validateEnrichment(product, parseEnrichment(raw)),
      };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}
