import { startLocalServer } from "../src/serverless/local-server.js";
import { createDemoAssistant } from "../src/ai/demo-assistant.js";

const port = Number(process.env.PORT ?? 43100);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("PORT inválida.");
// TREZE_ASSISTANT=demo liga um chat de mentira, só para mexer na tela sem AWS.
const demo = process.env.TREZE_ASSISTANT === "demo";
const app = await startLocalServer({
  port,
  ...(demo ? { assistant: createDemoAssistant() } : {}),
});
console.log(`Trezê AWS local: ${app.url}`);
if (demo)
  console.log("Chat em modo demonstração: respostas prontas, sem Bedrock.");
console.log(
  "Modo local: mesmos handlers de negócio, armazenamento e mensageria EM MEMÓRIA. Não é AWS e os dados são perdidos ao encerrar.",
);
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await app.close();
  process.exit(0);
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
