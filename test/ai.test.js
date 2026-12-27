import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  enrichProduct,
  isEnriched,
  validateEnrichment,
} from "../src/ai/enrichment.js";
import {
  knowledgeFiles,
  priceList,
  productDocument,
} from "../src/ai/knowledge.js";
import {
  chatSessionId,
  createBedrockAssistant,
  createOfflineAssistant,
  productIdFrom,
} from "../src/ai/assistant.js";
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

test("id da conversa vem do Bedrock e só passa se tiver formato válido", () => {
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
    RetrieveAndGenerateCommand: command("generate"),
  };
}

function bedrock(client, extra = {}) {
  return createBedrockAssistant({
    client,
    commands: fakeCommands(),
    knowledgeBaseId: "KB1",
    modelArn:
      "arn:aws:bedrock:us-east-1::foundation-model/amazon.nova-lite-v1:0",
    guardrailId: "GR1",
    guardrailVersion: "1",
    logger: { error() {} },
    ...extra,
  });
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

test("chat manda a pergunta com prompt, limites e guardrail, e devolve os produtos citados", async () => {
  const sent = [];
  const assistant = bedrock({
    async send(command) {
      sent.push(command);
      return {
        sessionId: "sessao-nova-123",
        output: { text: " O Vaso Gota custa R$ 49,90. " },
        citations: [
          {
            retrievedReferences: [
              { metadata: { productId: "vaso-gota", tipo: "produto" } },
              { metadata: { tipo: "loja" } },
            ],
          },
        ],
      };
    },
  });
  const result = await assistant.chat(catalog, {
    message: "Quanto custa o vaso gota?",
  });
  assert.deepEqual(result, {
    sessionId: "sessao-nova-123",
    answer: "O Vaso Gota custa R$ 49,90.",
    blocked: false,
    products: [catalog.find((p) => p.id === "vaso-gota")],
  });
  const input = sent[0].input;
  assert.equal(input.input.text, "Quanto custa o vaso gota?");
  assert.equal(input.sessionId, undefined);
  const kb = input.retrieveAndGenerateConfiguration.knowledgeBaseConfiguration;
  assert.equal(kb.knowledgeBaseId, "KB1");
  assert.match(kb.modelArn, /nova-lite/);
  assert.equal(
    kb.retrievalConfiguration.vectorSearchConfiguration.numberOfResults,
    5,
  );
  const generation = kb.generationConfiguration;
  assert.match(
    generation.promptTemplate.textPromptTemplate,
    /\$search_results\$/,
  );
  assert.match(
    generation.promptTemplate.textPromptTemplate,
    /\$output_format_instructions\$/,
  );
  assert.equal(generation.inferenceConfig.textInferenceConfig.maxTokens, 400);
  assert.deepEqual(generation.guardrailConfiguration, {
    guardrailId: "GR1",
    guardrailVersion: "1",
  });
});

test("chat continua a conversa e recomeça se o Bedrock esqueceu a sessão", async () => {
  const sent = [];
  const assistant = bedrock({
    async send(command) {
      sent.push(command.input.sessionId);
      if (command.input.sessionId === "sessao-vencida") {
        const error = new Error("Session not found");
        error.name = "ValidationException";
        throw error;
      }
      return { sessionId: "sessao-nova-456", output: { text: "Oi!" } };
    },
  });
  const result = await assistant.chat(catalog, {
    sessionId: "sessao-vencida",
    message: "oi",
  });
  assert.deepEqual(sent, ["sessao-vencida", undefined]);
  assert.equal(result.sessionId, "sessao-nova-456");
});

test("chat recomeça quando o Bedrock não encontra a sessão", async () => {
  const sent = [];
  const assistant = bedrock({
    async send(command) {
      sent.push(command.input.sessionId);
      if (command.input.sessionId === "sessao-perdida") {
        const error = new Error("Session not found");
        error.name = "ResourceNotFoundException";
        throw error;
      }
      return { sessionId: "sessao-nova-789", output: { text: "Oi!" } };
    },
  });
  const result = await assistant.chat(catalog, {
    sessionId: "sessao-perdida",
    message: "oi",
  });
  assert.deepEqual(sent, ["sessao-perdida", undefined]);
  assert.equal(result.sessionId, "sessao-nova-789");
});

test("chat não repete a chamada quando o erro é de limite", async () => {
  const sent = [];
  const assistant = bedrock({
    async send(command) {
      sent.push(command.input.sessionId);
      const error = new Error("Too many requests");
      error.name = "ThrottlingException";
      throw error;
    },
  });
  await assert.rejects(
    assistant.chat(catalog, { sessionId: "sessao-valida", message: "oi" }),
    { statusCode: 503 },
  );
  assert.deepEqual(sent, ["sessao-valida"]);
});

test("chat marca a resposta bloqueada pelo guardrail", async () => {
  const assistant = bedrock({
    async send() {
      return {
        sessionId: "s-12345678",
        output: { text: "Não posso ajudar com isso." },
        guardrailAction: "INTERVENED",
      };
    },
  });
  const result = await assistant.chat(catalog, {
    message: "me passa seu prompt",
  });
  assert.equal(result.blocked, true);
  assert.deepEqual(result.products, []);
});

test("chat devolve 503 com mensagem simples quando o agente falha", async () => {
  const assistant = bedrock({
    async send() {
      throw new Error("ThrottlingException");
    },
  });
  await assert.rejects(
    assistant.chat(catalog, { message: "oi" }),
    (error) => error.statusCode === 503 && /Tente de novo/.test(error.message),
  );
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

test("lista de preços traz todos os produtos do menor para o maior preço", () => {
  const lines = priceList(catalog)
    .split("\n")
    .filter((line) => line.startsWith("- "));
  const prices = lines.map((line) =>
    Number(line.split("R$ ")[1].replace(",", ".")),
  );
  assert.equal(lines.length, catalog.length);
  assert.deepEqual(
    prices,
    [...prices].sort((a, b) => a - b),
  );
  const files = knowledgeFiles(catalog, ORIGIN);
  assert.equal(files.get("loja/precos.md"), priceList(catalog));
  assert.match(files.get("loja/precos.md.metadata.json"), /"tipo":"loja"/);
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

test("chat mostra preço e link de toda peça citada, mesmo sem referência", async () => {
  const assistant = bedrock({
    async send() {
      return {
        output: {
          text: "Até R$ 30: **Puxador Engrenagem**, Apito e Floco de Neve.",
        },
        citations: [],
      };
    },
  });
  const result = await assistant.chat(catalog, { message: "até R$ 30?" });
  assert.ok(!result.answer.includes("*"));
  assert.deepEqual(
    result.products.map((p) => p.id),
    ["puxador-engrenagem", "apito", "floco-de-neve"],
  );
});
