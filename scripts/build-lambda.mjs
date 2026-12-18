import { build } from "esbuild";
import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { validateCatalog } from "../src/serverless/catalog-store.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const outdir = path.join(root, "dist/lambda");
// O catálogo não entra no pacote: ele vai para a tabela Products pelo seed do
// deploy. A validação aqui só falha cedo, antes de sintetizar a stack.
validateCatalog(
  JSON.parse(await readFile(path.join(root, "public/products.json"), "utf8")),
);
await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });
const result = await build({
  absWorkingDir: root,
  entryPoints: {
    http: "src/serverless/http.js",
    "publish-order-created": "src/serverless/events/publish-order-created.js",
    "process-order": "src/serverless/events/process-order.js",
    "seed-catalog": "src/serverless/seed-catalog.js",
    "sync-knowledge": "src/ai/sync-knowledge.js",
  },
  outdir,
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: false,
  metafile: true,
  minify: true,
  legalComments: "none",
  // O runtime Node.js 22 da Lambda já traz o AWS SDK v3.
  external: ["@aws-sdk/*"],
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
});
await writeFile(
  path.join(outdir, "package.json"),
  JSON.stringify({ type: "module" }) + "\n",
);
await writeFile(
  path.join(root, "dist/build-meta.json"),
  JSON.stringify(result.metafile, null, 2) + "\n",
);
console.log(
  "Build Lambda concluído: http, publish-order-created, process-order, seed-catalog e sync-knowledge em dist/lambda (catálogo fora do pacote).",
);
