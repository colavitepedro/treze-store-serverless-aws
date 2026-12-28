import test from "node:test";
import assert from "node:assert/strict";
import {
  cheaperOptions,
  cheaperText,
  needsCheaperText,
} from "../src/ai/cheaper.js";
import { readFile } from "node:fs/promises";
import {
  enrichProduct,
  isEnriched,
  validateEnrichment,
} from "../src/ai/enrichment.js";
import { knowledgeFiles, productDocument } from "../src/ai/knowledge.js";
import {
  chatSessionId,
  createBedrockAssistant,
  createOfflineAssistant,
  fixPrices,
  productIdFrom,
  withoutCutEnd,
} from "../src/ai/assistant.js";
import { runCatalogTool } from "../src/ai/catalog-tools.js";
import { CHAT_PROMPT, buildChatPrompt } from "../src/ai/chat-prompt.js";
import { ENRICHMENT_SYSTEM_PROMPT } from "../src/ai/enrichment.js";
import { createConversationStore } from "../src/ai/conversations.js";
import { enrichCatalog } from "../scripts/enriquecer-catalogo.mjs";

const ORIGIN = "https://loja.exemplo";
const catalog = JSON.parse(
  await readFile(new URL("../public/products.json", import.meta.url), "utf8"),
);
const vaso = catalog.find((p) => p.id === "vaso-gota");

const goodAnswer = {
  details:
    "Vaso pequeno em forma de gota, pensado para um galho seco ou uma flor só. Fica bem em mesa de cabeceira, estante ou aparador.",
  uses: ["mesa de cabeceira", "presente simples"],
  tags: ["vaso", "gota", "flor", "decoração"],
  faq: [
    {
      question: "Cabe um buquê inteiro?",
      answer: "Não. Ele foi feito para um galho ou uma flor só.",
    },
    {
      question: "Quanto tempo leva para ficar pronto?",
      answer: "A peça é impressa depois do pedido, em 5 a 7 dias úteis.",
    },
  ],
};

test("enriquecimento aceita resposta no formato e junta ao produto", async () => {
  let calls = 0;
  const result = await enrichProduct(vaso, async ({ system, prompt }) => {
    calls += 1;
    assert.match(system, /Não invente medidas/);
    assert.match(prompt, /Vaso Gota/);
    return "Aqui está:\n" + JSON.stringify(goodAnswer);
  });
  assert.equal(calls, 1);
  assert.equal(result.price, vaso.price);
  assert.equal(result.details, goodAnswer.details);
  assert.ok(isEnriched(result));
});

test("enriquecimento recusa número que não está no produto", () => {
  const answer = {
    ...goodAnswer,
    details: goodAnswer.details + " Tem 12 cm de altura.",
  };
  assert.throws(() => validateEnrichment(vaso, answer), /12/);
});

test("enriquecimento recusa promessa que não está no produto", () => {
  for (const promise of [
    "Feito em PLA.",
    "Tem garantia de fábrica.",
    "O frete sai grátis.",
    "Tem 49 cm de altura.",
    "É resistente à água.",
  ])
    assert.throws(
      () =>
        validateEnrichment(vaso, {
          ...goodAnswer,
          details: `${goodAnswer.details} ${promise}`,
        }),
      /não estão no produto/,
      promise,
    );
});

test("enriquecimento diz ao modelo o motivo da recusa na nova tentativa", async () => {
  const prompts = [];
  await enrichProduct(vaso, async ({ prompt }) => {
    prompts.push(prompt);
    return JSON.stringify(
      prompts.length === 1
        ? { ...goodAnswer, details: `${goodAnswer.details} Feito em PLA.` }
        : goodAnswer,
    );
  });
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /recusada.*pla/s);
});

test("enriquecimento tenta de novo e desiste depois de quatro respostas ruins", async () => {
  let calls = 0;
  await assert.rejects(
    enrichProduct(vaso, async () => {
      calls += 1;
      return "não sei";
    }),
  );
  assert.equal(calls, 4);
});

test("script de enriquecimento só mexe nos produtos que falharam ou faltam", async () => {
  const small = catalog
    .slice(0, 3)
    .map(({ details, uses, tags, faq, ...product }) => product);
  const { catalog: result, failed } = await enrichCatalog(
    small,
    async ({ prompt }) =>
      prompt.includes(small[1].name) ? "{}" : JSON.stringify(goodAnswer),
    { log: () => {} },
  );
  assert.deepEqual(failed, [small[1].id]);
  assert.ok(isEnriched(result[0]));
  assert.equal(isEnriched(result[1]), false);
  assert.equal(result[1].description, small[1].description);
});

test("documento da base traz preço, link e prazo do produto", () => {
  const text = productDocument({ ...vaso, ...goodAnswer }, ORIGIN);
  assert.match(text, /^# Vaso Gota/);
  assert.match(text, /Preço: R\$ 49,90/);
  assert.match(
    text,
    /Página: https:\/\/loja\.exemplo\/produto-vaso-gota\.html/,
  );
  assert.match(text, /5 a 7 dias úteis/);
  assert.match(text, /Cabe um buquê inteiro\?/);
});

test("base de conhecimento tem um arquivo e um metadado por produto e por regra", () => {
  const files = knowledgeFiles(catalog, ORIGIN);
  for (const product of catalog) {
    const meta = JSON.parse(
      files.get(`produtos/${product.id}.md.metadata.json`),
    );
    assert.equal(meta.metadataAttributes.productId, product.id);
    assert.equal(meta.metadataAttributes.tipo, "produto");
  }
  const rules = [...files.keys()].filter(
    (name) => name.startsWith("loja/") && name.endsWith(".md"),
  );
  assert.ok(rules.length >= 4);
});

test("id da conversa só passa se tiver formato válido", () => {
  assert.equal(chatSessionId(undefined), undefined);
  assert.equal(chatSessionId(""), undefined);
  const id = "6f1c2d3e-aaaa-bbbb-cccc-1234567890ab";
  assert.equal(chatSessionId(id), id);
  assert.throws(() => chatSessionId("x"), /Conversa inválida/);
  assert.throws(() => chatSessionId("a b c d e f g h"), /Conversa inválida/);
  assert.throws(() => chatSessionId({}), /Conversa inválida/);
});

test("id do produto sai dos metadados ou do nome do arquivo", () => {
  assert.equal(productIdFrom({ metadata: { productId: "c49" } }), "c49");
  assert.equal(
    productIdFrom({
      location: { s3Location: { uri: "s3://b/produtos/vaso-gota.md" } },
    }),
    "vaso-gota",
  );
  assert.equal(productIdFrom({}), undefined);
});

function fakeCommands() {
  const command = (name) =>
    class {
      constructor(input) {
        this.name = name;
        this.input = input;
      }
    };
  return {
    RetrieveCommand: command("retrieve"),
    ConverseCommand: command("converse"),
    ApplyGuardrailCommand: command("guardrail"),
  };
}

function bedrock(agentClient, extra = {}) {
  return createBedrockAssistant({
    agentClient,
    commands: fakeCommands(),
    knowledgeBaseId: "KB1",
    modelId: "us.amazon.nova-2-lite-v1:0",
    guardrailId: "GR1",
    guardrailVersion: "1",
    logger: { error() {} },
    ...extra,
  });
}

const says = (text) => ({
  stopReason: "end_turn",
  output: { message: { role: "assistant", content: [{ text }] } },
});
const uses = (name, input) => ({
  stopReason: "tool_use",
  output: {
    message: {
      role: "assistant",
      content: [{ toolUse: { toolUseId: "t1", name, input } }],
    },
  },
});

function chatbot(
  replies,
  { guardrail = () => ({ action: "NONE" }), retrieve } = {},
) {
  const calls = [];
  const saved = new Map();
  const assistant = bedrock(
    {
      async send(command) {
        calls.push(structuredClone(command));
        if (retrieve) return retrieve(command);
        return { retrievalResults: [{ content: { text: "Trecho do vaso." } }] };
      },
    },
    {
      runtimeClient: {
        async send(command) {
          calls.push(structuredClone({ ...command }));
          if (command.name === "guardrail") return guardrail(command.input);
          const next = replies.shift();
          if (next instanceof Error) throw next;
          return next;
        },
      },
      conversations: {
        async load(id, ownerId) {
          const item = saved.get(id);
          return item?.ownerId === ownerId ? item.messages : null;
        },
        async save(id, ownerId, messages) {
          saved.set(id, { ownerId, messages });
        },
      },
    },
  );
  return {
    saved,
    named: (name) =>
      calls.filter((call) => call.name === name).map((call) => call.input),
    ask: (message, sessionId, ownerId = "dono-1") =>
      assistant.chat(catalog, { ownerId, sessionId, message }),
  };
}

test("busca semântica devolve produtos na ordem do Bedrock, sem repetir", async () => {
  const sent = [];
  const assistant = bedrock({
    async send(command) {
      sent.push(command);
      return {
        retrievalResults: [
          { score: 0.7, metadata: { productId: "vaso-gota" } },
          { score: 0.7, metadata: { productId: "vaso-gota" } },
          { score: 0.69, metadata: { productId: "nao-existe" } },
          { score: 0.68, metadata: { productId: "vaso-espiral" } },
        ],
      };
    },
  });
  const result = await assistant.search(catalog, "  algo para   uma flor só ");
  assert.equal(result.mode, "semantica");
  assert.ok(result.scores.every((item) => "id" in item && "score" in item));
  assert.deepEqual(
    result.products.map((p) => p.id),
    ["vaso-gota", "vaso-espiral"],
  );
  assert.equal(sent[0].input.knowledgeBaseId, "KB1");
  assert.equal(sent[0].input.retrievalQuery.text, "algo para uma flor só");
  assert.deepEqual(
    sent[0].input.retrievalConfiguration.vectorSearchConfiguration.filter,
    { equals: { key: "tipo", value: "produto" } },
  );
});

test("busca volta para palavra-chave quando o Bedrock falha", async () => {
  const assistant = bedrock({
    async send() {
      throw new Error("sem acesso");
    },
  });
  const result = await assistant.search(catalog, "vaso");
  assert.equal(result.mode, "palavra-chave");
  assert.ok(result.products.length > 0);
  assert.ok(result.products.every((p) => /vaso/i.test(JSON.stringify(p))));
});

test("busca recusa texto vazio ou longo demais", async () => {
  const assistant = createOfflineAssistant();
  await assert.rejects(assistant.search(catalog, "   "), /Escreva/);
  await assert.rejects(assistant.search(catalog, "a".repeat(121)), /120/);
});

test("sem Bedrock o chat avisa que só funciona na AWS", async () => {
  await assert.rejects(
    createOfflineAssistant().chat(catalog, { message: "oi" }),
    (error) => error.statusCode === 503,
  );
});

test("sincronização grava os documentos, apaga os velhos e pede ingestão", async () => {
  const { onEvent } = await import("../src/ai/sync-knowledge.js");
  const sent = [];
  const command = (name) =>
    class {
      constructor(input) {
        this.name = name;
        this.input = input;
      }
    };
  const commands = {
    PutObjectCommand: command("put"),
    ListObjectsV2Command: command("list"),
    DeleteObjectsCommand: command("delete"),
    StartIngestionJobCommand: command("ingest"),
    GetIngestionJobCommand: command("status"),
  };
  const s3 = {
    async send(cmd) {
      sent.push(cmd);
      if (cmd.name === "list")
        return {
          Contents: [
            { Key: `produtos/${catalog[0].id}.md` },
            { Key: "produtos/saiu-do-catalogo.md" },
          ],
        };
      return {};
    },
  };
  const status = ["IN_PROGRESS", "COMPLETE"];
  const bedrock = {
    async send(cmd) {
      sent.push(cmd);
      if (cmd.name === "status")
        return {
          ingestionJob: {
            status: status.shift() ?? "COMPLETE",
            statistics: { numberOfNewDocumentsIndexed: 2 },
          },
        };
      return { ingestionJob: { ingestionJobId: "JOB1" } };
    },
  };
  let pauses = 0;
  const sleep = async () => {
    pauses += 1;
  };
  const small = catalog.slice(0, 2);
  const event = {
    RequestType: "Create",
    ResourceProperties: {
      BucketName: "base",
      KnowledgeBaseId: "KB1",
      DataSourceId: "DS1",
      Catalog: JSON.stringify(small),
      Origin: ORIGIN,
    },
  };
  const result = await onEvent(event, { s3, bedrock, commands, sleep });
  assert.equal(result.Data.IngestionJobId, "JOB1");
  assert.match(result.PhysicalResourceId, /^conhecimento-[a-f0-9]{16}$/);
  const puts = sent.filter((c) => c.name === "put");
  assert.equal(puts.length, knowledgeFiles(small, ORIGIN).size);
  const removed = sent.find((c) => c.name === "delete");
  assert.deepEqual(removed.input.Delete.Objects, [
    { Key: "produtos/saiu-do-catalogo.md" },
  ]);
  assert.deepEqual(sent.find((c) => c.name === "ingest").input, {
    knowledgeBaseId: "KB1",
    dataSourceId: "DS1",
  });
  assert.deepEqual(sent.at(-1).input, {
    knowledgeBaseId: "KB1",
    dataSourceId: "DS1",
    ingestionJobId: "JOB1",
  });
  assert.equal(pauses, 1);

  const again = await onEvent(event, { s3, bedrock, commands, sleep });
  assert.equal(again.PhysicalResourceId, result.PhysicalResourceId);
  const deleted = await onEvent(
    { RequestType: "Delete", PhysicalResourceId: "x", ResourceProperties: {} },
    { s3, bedrock, commands },
  );
  assert.equal(deleted.PhysicalResourceId, "x");
});

test("deploy falha quando a ingestão da base falha", async () => {
  const { onEvent } = await import("../src/ai/sync-knowledge.js");
  const command = (name) =>
    class {
      constructor(input) {
        this.name = name;
        this.input = input;
      }
    };
  const commands = {
    PutObjectCommand: command("put"),
    ListObjectsV2Command: command("list"),
    DeleteObjectsCommand: command("delete"),
    StartIngestionJobCommand: command("ingest"),
    GetIngestionJobCommand: command("status"),
  };
  const s3 = { send: async () => ({}) };
  const bedrock = {
    async send(cmd) {
      if (cmd.name === "status")
        return {
          ingestionJob: {
            status: "FAILED",
            failureReasons: ["modelo sem acesso"],
          },
        };
      return { ingestionJob: { ingestionJobId: "JOB2" } };
    },
  };
  await assert.rejects(
    onEvent(
      {
        RequestType: "Update",
        ResourceProperties: {
          BucketName: "base",
          KnowledgeBaseId: "KB1",
          DataSourceId: "DS1",
          Catalog: JSON.stringify(catalog.slice(0, 1)),
          Origin: ORIGIN,
        },
      },
      { s3, bedrock, commands, sleep: async () => {} },
    ),
    /JOB2 terminou como FAILED: modelo sem acesso/,
  );
});

test("enriquecimento recusa material e uso que o cadastro não informa", () => {
  const product = catalog.find((item) => item.id === "cortador-arvore");
  const { details, uses, tags } = product;
  const faq = product.faq.filter((item) => !/frete/.test(item.answer));
  faq.push({
    question: "A peça fica em estoque?",
    answer: "Não. Cada peça é produzida sob encomenda.",
  });
  assert.doesNotThrow(() =>
    validateEnrichment(product, { details, uses, tags, faq }),
  );
  for (const claim of [
    "É feito de aço inoxidável.",
    "Feito de material seguro.",
    "Pode ir na piscina.",
    "Serve para aquários.",
    "É fácil de limpar.",
  ])
    assert.throws(
      () =>
        validateEnrichment(product, {
          details: `${details} ${claim}`,
          uses,
          tags,
          faq,
        }),
      /Informações que não estão no produto/,
      claim,
    );
});

test("enriquecimento recusa frase genérica e resposta vazia", () => {
  const product = catalog.find((item) => item.id === "vaso-gota");
  const { details, uses, tags, faq } = product;
  validateEnrichment(product, { details, uses, tags, faq });
  for (const phrase of [
    "Um toque de elegância.",
    "Ideal para presente.",
    "Tamanho não informado.",
  ])
    assert.throws(
      () =>
        validateEnrichment(product, {
          details: `${details} ${phrase}`,
          uses,
          tags,
          faq,
        }),
      /Texto genérico/,
    );
});

test("busca semântica descarta resultado sem relação com a frase", async () => {
  const search = (scores) =>
    bedrock({
      async send() {
        return {
          retrievalResults: Object.entries(scores).map(
            ([productId, score]) => ({
              score,
              metadata: { productId },
            }),
          ),
        };
      },
    }).search(catalog, "frase");
  const ids = async (scores) =>
    (await search(scores)).products.map((p) => p.id);
  assert.deepEqual(await ids({ "papai-noel": 0.611, polvo: 0.602 }), []);
  assert.deepEqual(
    await ids({
      "gato-sentado": 0.71,
      "gato-espreguicando": 0.69,
      apito: 0.63,
    }),
    ["gato-sentado", "gato-espreguicando"],
  );
  assert.deepEqual(await ids({}), []);
});

test("chat manda catálogo, trechos e ferramentas ao modelo e devolve a peça citada", async () => {
  const bot = chatbot([says(" O **Vaso Gota** (R$ 49,90) serve. ")]);
  const result = await bot.ask("Quanto custa o vaso gota?");
  assert.equal(result.answer, "O Vaso Gota (R$ 49,90) serve.");
  assert.equal(result.blocked, false);
  assert.deepEqual(
    result.products.map((p) => p.id),
    ["vaso-gota"],
  );
  const [input] = bot.named("converse");
  assert.equal(input.modelId, "us.amazon.nova-2-lite-v1:0");
  for (const { name } of catalog)
    assert.ok(input.system[0].text.includes(`- ${name} |`), name);
  assert.match(input.system[0].text, /Trecho do vaso\./);
  assert.deepEqual(
    input.toolConfig.tools.map((tool) => tool.toolSpec.name),
    ["buscar_pecas", "calcular_total"],
  );
  assert.deepEqual(
    bot.named("guardrail").map((item) => item.source),
    ["INPUT", "OUTPUT"],
  );
});

test("chat roda a ferramenta pedida e devolve o resultado ao modelo", async () => {
  const bot = chatbot([
    uses("calcular_total", {
      itens: [
        { nome: "Vaso Gota", quantidade: 2 },
        { nome: "Apito", quantidade: 1 },
      ],
    }),
    says("Dá R$ 114,70, sem o frete."),
  ]);
  const { answer } = await bot.ask("Quanto fica 2 Vaso Gota e 1 Apito?");
  assert.equal(answer, "Dá R$ 114,70, sem o frete.");
  const last = bot.named("converse")[1].messages.at(-1).content[0].toolResult;
  assert.equal(last.toolUseId, "t1");
  assert.equal(last.content[0].json.total_sem_frete, "R$ 114,70");
});

test("chat para quando o modelo não sai das ferramentas", async () => {
  const bot = chatbot(
    Array.from({ length: 9 }, () => uses("buscar_pecas", {})),
  );
  await assert.rejects(bot.ask("oi"), { statusCode: 503 });
  assert.equal(bot.named("converse").length, 4);
});

test("chat lembra da conversa, mas só para o dono dela", async () => {
  const bot = chatbot([says("Vaso Espiral."), says("Apito."), says("Oi!")]);
  const first = await bot.ask("presente para minha mãe");
  const second = await bot.ask("tem mais barato?", first.sessionId);
  assert.equal(second.sessionId, first.sessionId);
  assert.deepEqual(
    bot.named("converse")[1].messages.map((m) => m.content[0].text),
    ["presente para minha mãe", "Vaso Espiral.", "tem mais barato?"],
  );
  assert.match(bot.named("retrieve")[1].retrievalQuery.text, /minha mãe/);

  const other = await bot.ask("oi", first.sessionId, "dono-2");
  assert.notEqual(other.sessionId, first.sessionId);
  assert.equal(bot.named("converse")[2].messages.length, 1);
});

test("pergunta bloqueada pelo guardrail não chega ao modelo nem ao histórico", async () => {
  const bot = chatbot([], {
    guardrail: () => ({
      action: "GUARDRAIL_INTERVENED",
      outputs: [{ text: "Não posso ajudar com isso." }],
      assessments: [{ topicPolicy: { topics: [{ action: "BLOCKED" }] } }],
    }),
  });
  const result = await bot.ask("em quem eu voto?");
  assert.equal(result.blocked, true);
  assert.equal(result.answer, "Não posso ajudar com isso.");
  assert.equal(bot.named("converse").length, 0);
  assert.equal(bot.saved.size, 0);
});

test("dado pessoal chega mascarado ao modelo e ao histórico", async () => {
  const bot = chatbot([says("Oi!")], {
    guardrail: ({ source }) =>
      source === "INPUT"
        ? {
            action: "GUARDRAIL_INTERVENED",
            outputs: [{ text: "meu CPF é {cpf}" }],
            assessments: [
              {
                sensitiveInformationPolicy: {
                  regexes: [{ action: "ANONYMIZED" }],
                },
              },
            ],
          }
        : { action: "NONE" },
  });
  const result = await bot.ask("meu CPF é 111.444.777-35");
  assert.equal(result.blocked, false);
  assert.ok(!JSON.stringify(bot.named("converse")).includes("111.444"));
  assert.ok(!JSON.stringify([...bot.saved.values()]).includes("111.444"));
});

test("resposta bloqueada na saída não mostra peça nem fica guardada", async () => {
  const bot = chatbot([says("Vaso Gota")], {
    guardrail: ({ source }) =>
      source === "OUTPUT"
        ? {
            action: "GUARDRAIL_INTERVENED",
            outputs: [{ text: "Não consegui responder isso." }],
            assessments: [
              { contentPolicy: { filters: [{ action: "BLOCKED" }] } },
            ],
          }
        : { action: "NONE" },
  });
  const result = await bot.ask("oi");
  assert.deepEqual([result.blocked, result.products], [true, []]);
  assert.equal(bot.saved.size, 0);
});

test("chat responde pelo catálogo quando a base de conhecimento falha", async () => {
  const bot = chatbot([says("Oi!")], {
    retrieve() {
      throw new Error("fora do ar");
    },
  });
  assert.equal((await bot.ask("oi")).answer, "Oi!");
  assert.match(
    bot.named("converse")[0].system[0].text,
    /Nenhum trecho encontrado/,
  );
});

test("chat devolve 503 com mensagem simples quando o modelo ou o guardrail falha", async () => {
  const failure = {
    statusCode: 503,
    message: /Tente de novo/,
  };
  await assert.rejects(chatbot([new Error("limite")]).ask("oi"), failure);
  const semFiltro = chatbot([says("Oi!")], {
    guardrail() {
      throw new Error("sem acesso");
    },
  });
  await assert.rejects(semFiltro.ask("oi"), failure);
  assert.equal(semFiltro.named("converse").length, 0);
});

test("filtro de peças devolve todas as da faixa e só elas", () => {
  const search = (input) => runCatalogTool(catalog, "buscar_pecas", input);
  const range = search({ preco_min: 50, preco_max: 80 });
  const expected = catalog.filter((p) => p.price >= 50 && p.price <= 80);
  assert.equal(range.quantidade, expected.length);
  assert.deepEqual(
    range.pecas.map((p) => p.nome).sort(),
    expected.map((p) => p.name).sort(),
  );
  assert.equal(search({}).quantidade, catalog.length);
  const highest = Math.max(...catalog.map((p) => p.price));
  assert.equal(
    search({ ordem: "maior_preco" }).pecas[0].preco,
    `R$ ${highest.toFixed(2).replace(".", ",")}`,
  );
  assert.match(search({ categoria: "Sapatos" }).erro, /Categoria não existe/);
});

test("soma recusa peça desconhecida e quantidade inválida", () => {
  const sum = (itens) => runCatalogTool(catalog, "calcular_total", { itens });
  assert.match(sum([{ nome: "Sofá", quantidade: 1 }]).erro, /não encontrada/);
  for (const quantidade of [0, -1, 1.5, 100, "2"])
    assert.match(sum([{ nome: "Apito", quantidade }]).erro, /inválida/);
  assert.match(sum([]).erro, /ao menos uma/);
});

test("preço errado ao lado do nome da peça vira o do catálogo", () => {
  assert.equal(
    fixPrices("Vaso Gota (R$ 10,00) e 2 Vaso Gota (R$ 99,80)", catalog),
    "Vaso Gota (R$ 49,90) e 2 Vaso Gota (R$ 99,80)",
  );
});

test("conversa vencida ou de outra pessoa não é lida, e só as últimas mensagens ficam", async () => {
  const items = new Map();
  let clock = new Date("2026-12-27T12:00:00Z");
  const { RetrieveCommand: GetCommand, ConverseCommand: PutCommand } =
    fakeCommands();
  const store = createConversationStore({
    client: {
      async send({ name, input }) {
        if (name === "retrieve") return { Item: items.get(input.Key.id) };
        items.set(input.Item.id, input.Item);
        return {};
      },
    },
    commands: { GetCommand, PutCommand },
    tableName: "Conversas",
    now: () => clock,
  });
  const messages = Array.from({ length: 20 }, (_, i) => ({
    role: i % 2 ? "assistant" : "user",
    text: String(i),
  }));
  await store.save("c1", "dono", messages);
  assert.deepEqual(await store.load("c1", "dono"), messages.slice(-12));
  assert.equal((await store.load("c1", "dono"))[0].role, "user");
  assert.equal(await store.load("c1", "outro"), null);
  clock = new Date("2026-12-28T12:00:01Z");
  assert.equal(await store.load("c1", "dono"), null);
});

test("prompt leva as regras da loja, os extremos de preço e as opções mais baratas", () => {
  const vaso = catalog.find((p) => p.name === "Vaso Gota");
  const prompt = buildChatPrompt(catalog, [], [vaso]);
  assert.match(prompt, /não informa quais formas de pagamento a loja aceita/);
  assert.match(
    prompt,
    /Menor preço da loja: .*(Apito.*Puxador Engrenagem|Puxador Engrenagem.*Apito)/,
  );
  assert.match(prompt, /Maior preço da loja: Arandela Geodésica/);
  assert.match(
    prompt,
    /MAIS BARATAS QUE AS CITADAS:\nVaso Gota \(R\$ 49,90\) é a opção mais barata desse tipo/,
  );
  for (const { description } of catalog)
    assert.ok(prompt.includes(description));
});

test("resposta que inventa material ou pagamento é trocada pela regra da loja", async () => {
  const cases = [
    [
      "Aceita Pix?",
      "A loja aceita Pix. Você pode escolher essa opção no checkout.",
      /não informa quais formas de pagamento/,
    ],
    [
      "Quanto fica 1 Apito?",
      "Dá R$ 14,90. O frete é calculado no checkout.",
      /^Dá R\$ 14,90\. O pagamento, a entrega e o frete são combinados/,
    ],
    [
      "O Cortador Árvore é de aço inox?",
      "Não, ele é uma peça de plástico moldado.",
      /não informa o material/,
    ],
    ["Me fala do Vaso Gota", "Ele é feito em PLA.", /não informa o material/],
    [
      "Aceita Pix?",
      "Sim, a loja aceita Pix. A entrega é combinada depois.",
      /não informa quais formas de pagamento/,
    ],
    [
      "Posso pagar no cartão?",
      "Sim! O Vaso Gota combina com tudo e dá para usar cartão.",
      /não informa quais formas de pagamento/,
    ],
    ["Dá para parcelar?", "Sim, em até 3 vezes.", /combina com você/],
    ["Quanto é o frete?", "O frete custa R$ 15,00.", /combina com você/],
  ];
  for (const [question, wrong, expected] of cases)
    assert.match((await chatbot([says(wrong)]).ask(question)).answer, expected);
});

test("frase inventada sai da resposta sem perder a sugestão", async () => {
  const { answer } = await chatbot([
    says("Temos o Apito (R$ 14,90). Você pode pagar com cartão ou Pix."),
  ]).ask("Quero pagar até R$ 30 num presente");
  assert.equal(
    answer,
    "Temos o Apito (R$ 14,90). O pagamento, a entrega e o frete são combinados com a loja depois do pedido.",
  );
});

test("chat não inventa regra de troca nem indica outra loja", async () => {
  const troca = await chatbot([
    says("A loja não oferece trocas, porque a peça é sob encomenda."),
  ]).ask("Posso trocar se não gostar?");
  assert.match(troca.answer, /não informa regras de troca/);

  const agua = await chatbot([
    says("O site não informa. Procure um vaso de vidro em outra loja."),
  ]).ask("O vaso pode receber água?");
  assert.equal(agua.answer, "O site não informa.");

  const puxador = "Sim, o Puxador Engrenagem (R$ 14,90) serve para gaveta.";
  const { answer } = await chatbot([says(puxador)]).ask(
    "Quero trocar o puxador da gaveta",
  );
  assert.equal(answer, puxador);
});

test("resposta cortada pelo limite termina em linha ou frase inteira", async () => {
  const cut = (text) => ({ ...says(text), stopReason: "max_tokens" });
  const list = "Até R$ 40:\n- Apito (R$ 14,90)\n- Labirinto 10x10 (R$ 34,";
  const { answer } = await chatbot([cut(list)]).ask("Peças até 40 reais");
  assert.equal(answer, "Até R$ 40:\n- Apito (R$ 14,90)");
  assert.equal(withoutCutEnd("Temos vasos. Um deles é o Va"), "Temos vasos.");
  assert.equal(withoutCutEnd("Sem pausa"), "Sem pausa");
});

test("resposta que lista formas de pagamento é trocada", async () => {
  const { answer } = await chatbot([
    says("A loja combina com você o pagamento, que pode ser Pix ou boleto."),
  ]).ask("Aceita Pix?");
  assert.doesNotMatch(answer, /Pix|boleto/);
});

test("mais barato sempre indica peça de preço menor que as citadas", () => {
  const piece = (name) => catalog.find((p) => p.name === name);
  const vaso = [piece("Vaso Gota")];
  const question = "Tem algum mais barato?";
  assert.ok(needsCheaperText(question, "", vaso, vaso));
  assert.ok(
    needsCheaperText(question, "Temos o Apito.", [piece("Apito")], vaso),
  );
  assert.ok(
    !needsCheaperText(
      question,
      "O Apito é uma peça diferente.",
      [piece("Apito")],
      vaso,
    ),
  );
  assert.ok(
    !needsCheaperText(question, "Temos o Vaso Gota.", vaso, [
      piece("Vaso Espiral"),
    ]),
  );
  assert.ok(needsCheaperText(question, "", catalog.slice(0, 9), vaso));
  assert.ok(!needsCheaperText(question, "", vaso, []));
  assert.ok(!needsCheaperText("Tem mais barato que R$ 20?", "", vaso, vaso));

  for (const product of catalog) {
    const { options, match } = cheaperOptions(catalog, [product]);
    assert.ok(options.length <= 3);
    for (const option of options) {
      assert.ok(option.price < product.price);
      if (match !== "store") assert.equal(option.category, product.category);
    }
  }
  assert.match(
    cheaperText(catalog, [piece("Arandela Geodésica")]),
    /^Por menos, em Decoração, a loja tem Escultura Nó Oito .* São peças diferentes de Arandela Geodésica\.$/,
  );
  assert.match(
    cheaperText(catalog, [piece("Vaso Espiral")]),
    /^Por menos, a loja tem Vaso Gota \(R\$ 49,90\)\.$/,
  );
  assert.equal(
    cheaperText(catalog, [piece("Apito")]),
    "Apito (R$ 14,90) já tem o menor preço da loja.",
  );
});

test("resposta certa sobre material, frete e soma passa sem troca", async () => {
  const cases = [
    ["De que material é?", "É impressa em 3D e a loja não informa o material."],
    ["Aceita Pix?", "O pagamento é combinado com a loja após o pedido."],
    ["Quanto fica 1 Apito?", "Dá R$ 14,90, sem o frete."],
    ["Algo feito para presente?", "Temos o Apito (R$ 14,90)."],
    ["Quero pagar até R$ 30", "Temos o Apito (R$ 14,90)."],
    ["Quanto vou pagar em 2 Apitos?", "Dá R$ 29,80."],
    ["Combina com mesa de madeira?", "Combina! Fica bem na mesa de madeira."],
    [
      "Quero um presente",
      "O Vaso Gota (R$ 49,90) combina com quem ama plantas.",
    ],
  ];
  for (const [question, right] of cases)
    assert.equal((await chatbot([says(right)]).ask(question)).answer, right);
});

test("README traz os dois prompts iguais aos do código", async () => {
  const readme = await readFile(
    new URL("../README.md", import.meta.url),
    "utf8",
  );
  assert.ok(readme.includes(CHAT_PROMPT), "prompt do chat");
  assert.ok(readme.includes(ENRICHMENT_SYSTEM_PROMPT), "prompt do catálogo");
  assert.ok(!buildChatPrompt(catalog, []).includes("{{"));
});
