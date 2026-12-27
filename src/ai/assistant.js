import { filterProducts } from "../services/product.service.js";
import { CHAT_PROMPT } from "./chat-prompt.js";

export const SEARCH_LIMIT = 8;
export const MESSAGE_MAX_LENGTH = 500;

export const RELEVANCE_MIN = 0.625;
export const RELEVANCE_MARGIN = 0.03;

export const CHAT_RESULTS = 5;
export const CHAT_MAX_TOKENS = 400;
const QUERY_MAX_LENGTH = 120;

export class AssistantError extends Error {
  constructor(message, statusCode, code) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function cleanText(value, max) {
  const text =
    typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!text)
    throw new AssistantError("Escreva alguma coisa.", 400, "EMPTY_TEXT");
  if (text.length > max)
    throw new AssistantError(
      `Use até ${max} caracteres.`,
      400,
      "TEXT_TOO_LONG",
    );
  return text;
}

export function chatSessionId(value) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !/^[A-Za-z0-9-]{8,100}$/.test(value))
    throw new AssistantError("Conversa inválida.", 400, "INVALID_CONVERSATION");
  return value;
}

export function productIdFrom(reference) {
  const fromMetadata = reference?.metadata?.productId;
  if (typeof fromMetadata === "string") return fromMetadata;
  const uri = reference?.location?.s3Location?.uri ?? "";
  return uri.match(/\/produtos\/([a-z0-9-]+)\.md$/)?.[1];
}

export function productsFrom(references, products) {
  const byId = new Map(products.map((product) => [product.id, product]));
  const found = [];
  for (const reference of references) {
    const product = byId.get(productIdFrom(reference));
    if (product && !found.includes(product)) found.push(product);
  }
  return found;
}

export function relevantResults(results) {
  const best = Math.max(...results.map((item) => item.score));
  if (best < RELEVANCE_MIN) return [];
  return results.filter((item) => item.score >= best - RELEVANCE_MARGIN);
}

export function productsNamed(answer, products) {
  return products
    .filter((product) => answer.includes(product.name))
    .sort((a, b) => answer.indexOf(a.name) - answer.indexOf(b.name));
}

export function keywordSearch(products, query) {
  return filterProducts(products, { search: query }).slice(0, SEARCH_LIMIT);
}

export function createBedrockAssistant({
  client,
  commands: { RetrieveCommand, RetrieveAndGenerateCommand },
  knowledgeBaseId,
  modelArn,
  guardrailId,
  guardrailVersion,
  logger = console,
}) {
  const chatConfig = {
    type: "KNOWLEDGE_BASE",
    knowledgeBaseConfiguration: {
      knowledgeBaseId,
      modelArn,
      retrievalConfiguration: {
        vectorSearchConfiguration: { numberOfResults: CHAT_RESULTS },
      },
      generationConfiguration: {
        promptTemplate: { textPromptTemplate: CHAT_PROMPT },
        inferenceConfig: {
          textInferenceConfig: { maxTokens: CHAT_MAX_TOKENS, temperature: 0.2 },
        },
        ...(guardrailId
          ? { guardrailConfiguration: { guardrailId, guardrailVersion } }
          : {}),
      },
    },
  };

  return {
    chatEnabled: true,
    async search(products, rawQuery) {
      const query = cleanText(rawQuery, QUERY_MAX_LENGTH);
      try {
        const result = await client.send(
          new RetrieveCommand({
            knowledgeBaseId,
            retrievalQuery: { text: query },
            retrievalConfiguration: {
              vectorSearchConfiguration: {
                numberOfResults: SEARCH_LIMIT + 4,
                filter: { equals: { key: "tipo", value: "produto" } },
              },
            },
          }),
        );
        const results = result.retrievalResults ?? [];
        return {
          mode: "semantica",
          products: productsFrom(relevantResults(results), products).slice(
            0,
            SEARCH_LIMIT,
          ),
          scores: results.map((item) => ({
            id: productIdFrom(item),
            score: item.score,
          })),
        };
      } catch (error) {
        logger.error?.({ code: "SEMANTIC_SEARCH_FAILED", error: error.name });
        return {
          mode: "palavra-chave",
          products: keywordSearch(products, query),
        };
      }
    },

    async chat(products, { sessionId: rawSessionId, message: rawMessage }) {
      const message = cleanText(rawMessage, MESSAGE_MAX_LENGTH);
      const sessionId = chatSessionId(rawSessionId);
      const send = (id) =>
        client.send(
          new RetrieveAndGenerateCommand({
            input: { text: message },
            retrieveAndGenerateConfiguration: chatConfig,
            ...(id ? { sessionId: id } : {}),
          }),
        );
      let result;
      try {
        try {
          result = await send(sessionId);
        } catch (error) {
          const expired =
            error.name === "ValidationException" ||
            error.name === "ResourceNotFoundException";
          if (!sessionId || !expired) throw error;
          result = await send(undefined);
        }
      } catch (error) {
        logger.error?.({ code: "CHAT_FAILED", error: error.name });
        throw new AssistantError(
          "O assistente não respondeu agora. Tente de novo em instantes.",
          503,
          "CHAT_FAILED",
        );
      }
      const references = (result.citations ?? []).flatMap(
        (citation) => citation.retrievedReferences ?? [],
      );
      const answer = (result.output?.text ?? "").replaceAll("**", "").trim();
      const named = productsNamed(answer, products);
      return {
        sessionId: result.sessionId,
        answer,
        blocked: result.guardrailAction === "INTERVENED",
        products: named.length
          ? named
          : productsFrom(references, products).slice(0, 4),
      };
    },
  };
}

export function createOfflineAssistant() {
  return {
    chatEnabled: false,
    async search(products, rawQuery) {
      const query = cleanText(rawQuery, QUERY_MAX_LENGTH);
      return {
        mode: "palavra-chave",
        products: keywordSearch(products, query),
      };
    },
    async chat() {
      throw new AssistantError(
        "O chat só funciona com a loja publicada na AWS.",
        503,
        "CHAT_UNAVAILABLE",
      );
    },
  };
}

export async function createAssistantFromEnv(env = process.env) {
  const { KNOWLEDGE_BASE_ID, CHAT_MODEL_ARN, GUARDRAIL_ID, GUARDRAIL_VERSION } =
    env;
  if (!KNOWLEDGE_BASE_ID || !CHAT_MODEL_ARN) return createOfflineAssistant();
  const {
    BedrockAgentRuntimeClient,
    RetrieveCommand,
    RetrieveAndGenerateCommand,
  } = await import("@aws-sdk/client-bedrock-agent-runtime");
  return createBedrockAssistant({
    client: new BedrockAgentRuntimeClient({}),
    commands: { RetrieveCommand, RetrieveAndGenerateCommand },
    knowledgeBaseId: KNOWLEDGE_BASE_ID,
    modelArn: CHAT_MODEL_ARN,
    guardrailId: GUARDRAIL_ID,
    guardrailVersion: GUARDRAIL_VERSION,
  });
}
