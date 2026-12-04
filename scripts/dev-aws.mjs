import { startLocalServer } from "../src/serverless/local-server.js";

const port = Number(process.env.PORT ?? 43100);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("PORT inválida.");
const app = await startLocalServer({ port });
console.log(`Trezê AWS local: ${app.url}`);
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
