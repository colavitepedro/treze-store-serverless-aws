import { randomUUID } from "node:crypto";
import { filterProducts } from "../services/product.service.js";
import { checkAnswer } from "./answer-check.js";
import { CATALOG_TOOLS, formatPrice, runCatalogTool } from "./catalog-tools.js";
import { buildChatPrompt } from "./chat-prompt.js";
import { cheaperText, needsCheaperText } from "./cheaper.js";
import { createConversationStore } from "./conversations.js";

export const SEARCH_LIMIT = 8;
export const MESSAGE_MAX_LENGTH = 500;

export const RELEVANCE_MIN = 0.625;
export const RELEVANCE_MARGIN = 0.03;

export const CHAT_RESULTS = 5;
export const CHAT_MAX_TOKENS = 1200;
export const CHAT_MAX_ROUNDS = 4;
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

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function fixPrices(answer, products) {
  return products.reduce((text, { name, price }) => {
    const quoted = new RegExp(
      `(?<!\\d ?x? ?)${escapeRegExp(name)} \\(R\\$ ?[\\d.]+,\\d{2}\\)`,
      "g",
    );
    return text.replace(quoted, () => `${name} (${formatPrice(price)})`);
  }, answer);
}

export function wasBlocked(assessments = []) {
  return assessments.some((assessment) =>
    [
      assessment.contentPolicy?.filters,
      assessment.topicPolicy?.topics,
      assessment.sensitiveInformationPolicy?.piiEntities,
      assessment.sensitiveInformationPolicy?.regexes,
    ].some((items) => items?.some(({ action }) => action === "BLOCKED")),
  );
}

const textOf = (message) =>
  (message?.content ?? [])
    .map((block) => block.text ?? "")
    .join("")
    .replace(/<thinking>[\s\S]*?<\/thinking>/g, "")
    .replaceAll("**", "")
    .trim();

export function withoutCutEnd(text) {
  const lastLine = text.lastIndexOf("\n");
  const lastSentence = text.search(/[.!?](?=\s[^.!?]*$)/);
  const end = Math.max(lastLine, lastSentence + 1);
  return end > 0 ? text.slice(0, end).trim() : text;
}

export function createBedrockAssistant({
  agentClient,
  runtimeClient,
  commands: { RetrieveCommand, ConverseCommand, ApplyGuardrailCommand },
  conversations,
  knowledgeBaseId,
  modelId,
  guardrailId,
  guardrailVersion,
  logger = console,
}) {
  async function retrieve(text, vectorSearchConfiguration) {
    const { retrievalResults = [] } = await agentClient.send(
      new RetrieveCommand({
        knowledgeBaseId,
        retrievalQuery: { text },
        retrievalConfiguration: { vectorSearchConfiguration },
      }),
    );
    return retrievalResults;
  }

  async function applyGuardrail(source, text) {
    const result = await runtimeClient.send(
      new ApplyGuardrailCommand({
        guardrailIdentifier: guardrailId,
        guardrailVersion,
        source,
        content: [{ text: { text } }],
      }),
    );
    if (result.action !== "GUARDRAIL_INTERVENED")
      return { text, blocked: false };
    return {
      text: result.outputs[0].text,
      blocked: wasBlocked(result.assessments),
    };
  }

  async function findPassages(message, history) {
    const previous = history.findLast(({ role }) => role === "user")?.text;
    try {
      const results = await retrieve(
        [previous, message].filter(Boolean).join("\n"),
        { numberOfResults: CHAT_RESULTS },
      );
      return results.map((item) => item.content?.text).filter(Boolean);
    } catch (error) {
      logger.error?.({ code: "CHAT_RETRIEVE_FAILED", error: error.name });
      return [];
    }
  }

  async function generate(products, system, messages) {
    const turn = [...messages];
    for (let round = 0; round < CHAT_MAX_ROUNDS; round += 1) {
      const { output, stopReason } = await runtimeClient.send(
        new ConverseCommand({
          modelId,
          system: [{ text: system }],
          messages: turn,
          toolConfig: { tools: CATALOG_TOOLS },
          inferenceConfig: { maxTokens: CHAT_MAX_TOKENS, temperature: 0 },
        }),
      );
      const text = textOf(output?.message);
      if (stopReason === "max_tokens") return withoutCutEnd(text);
      if (stopReason !== "tool_use") return text;
      turn.push(output.message, {
        role: "user",
        content: output.message.content
          .filter((block) => block.toolUse)
          .map(({ toolUse: { toolUseId, name, input } }) => ({
            toolResult: {
              toolUseId,
              content: [{ json: runCatalogTool(products, name, input) }],
            },
          })),
      });
    }
    throw new Error("O modelo não terminou a resposta.");
  }

  async function reply(products, { ownerId, sessionId, message }) {
    const question = await applyGuardrail("INPUT", message);
    const saved = sessionId
      ? await conversations.load(sessionId, ownerId)
      : null;
    const id = saved ? sessionId : randomUUID();
    if (question.blocked)
      return {
        sessionId: id,
        answer: question.text,
        blocked: true,
        products: [],
      };

    const history = saved ?? [];
    const passages = await findPassages(question.text, history);
    const conversation = [...history, { role: "user", text: question.text }];
    const mentioned =
      history
        .filter(({ role }) => role === "assistant")
        .map(({ text }) => productsNamed(text, products))
        .findLast((named) => named.length) ?? [];
    const draft = await generate(
      products,
      buildChatPrompt(products, passages, mentioned),
      conversation.map(({ role, text }) => ({ role, content: [{ text }] })),
    );
    if (!draft) throw new Error("O modelo devolveu uma resposta vazia.");
    const { claim, text } = checkAnswer(question.text, draft);
    if (claim) logger.warn?.({ code: "CHAT_ANSWER_FIXED", claim });
    const generated = needsCheaperText(
      question.text,
      text,
      productsNamed(text, products),
      mentioned,
    )
      ? cheaperText(products, mentioned)
      : text;
    const answer = await applyGuardrail(
      "OUTPUT",
      fixPrices(generated, products),
    );
    if (!answer.blocked)
      await conversations.save(id, ownerId, [
        ...conversation,
        { role: "assistant", text: answer.text },
      ]);
    return {
      sessionId: id,
      answer: answer.text,
      blocked: answer.blocked,
      products: answer.blocked ? [] : productsNamed(answer.text, products),
    };
  }

  return {
    chatEnabled: true,
    async search(products, rawQuery) {
      const query = cleanText(rawQuery, QUERY_MAX_LENGTH);
      const byKeyword = keywordSearch(products, query);
      try {
        const results = await retrieve(query, {
          numberOfResults: SEARCH_LIMIT + 4,
          filter: { equals: { key: "tipo", value: "produto" } },
        });
        const byMeaning = productsFrom(relevantResults(results), products);
        return {
          mode: "semantica",
          products: [...new Set([...byKeyword, ...byMeaning])].slice(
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
        return { mode: "palavra-chave", products: byKeyword };
      }
    },

    async chat(products, { ownerId, sessionId, message }) {
      const input = {
        ownerId,
        sessionId: chatSessionId(sessionId),
        message: cleanText(message, MESSAGE_MAX_LENGTH),
      };
      try {
        return await reply(products, input);
      } catch (error) {
        logger.error?.({ code: "CHAT_FAILED", error: error.name });
        throw new AssistantError(
          "O assistente não respondeu agora. Tente de novo em instantes.",
          503,
          "CHAT_FAILED",
        );
      }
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

export async function createAssistantFromEnv({
  documentClient,
  env = process.env,
} = {}) {
  const settings = {
    knowledgeBaseId: env.KNOWLEDGE_BASE_ID,
    modelId: env.CHAT_MODEL_ID,
    guardrailId: env.GUARDRAIL_ID,
    guardrailVersion: env.GUARDRAIL_VERSION,
  };
  const tableName = env.CONVERSATIONS_TABLE;
  if (!tableName || Object.values(settings).some((value) => !value))
    return createOfflineAssistant();
  const { BedrockAgentRuntimeClient, RetrieveCommand } =
    await import("@aws-sdk/client-bedrock-agent-runtime");
  const { ApplyGuardrailCommand, BedrockRuntimeClient, ConverseCommand } =
    await import("@aws-sdk/client-bedrock-runtime");
  const { GetCommand, PutCommand } = await import("@aws-sdk/lib-dynamodb");
  return createBedrockAssistant({
    ...settings,
    agentClient: new BedrockAgentRuntimeClient({}),
    runtimeClient: new BedrockRuntimeClient({}),
    commands: { RetrieveCommand, ConverseCommand, ApplyGuardrailCommand },
    conversations: createConversationStore({
      client: documentClient,
      commands: { GetCommand, PutCommand },
      tableName,
    }),
  });
}
