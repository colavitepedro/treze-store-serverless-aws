import { build } from "esbuild";
import { mkdir, readFile, copyFile, writeFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { validateProduct } from "../src/models/product.model.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const outdir = path.join(root, "dist/lambda");
const catalog = JSON.parse(
  await readFile(path.join(root, "public/products.json"), "utf8"),
);
for (const [index, product] of catalog.entries()) {
  validateProduct(product, index);
  if (
    !Number.isFinite(product.price) ||
    !Number.isSafeInteger(Math.round(product.price * 100))
  )
    throw new Error(`Preço inválido: ${product.id}`);
}
await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });
const result = await build({
  absWorkingDir: root,
  entryPoints: {
    http: "src/serverless/http.js",
    "publish-order-created": "src/serverless/events/publish-order-created.js",
    "process-order": "src/serverless/events/process-order.js",
  },
  outdir,
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: false,
  metafile: true,
  legalComments: "none",
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
});
await copyFile(
  path.join(root, "public/products.json"),
  path.join(outdir, "products.json"),
);
await writeFile(
  path.join(outdir, "package.json"),
  JSON.stringify({ type: "module" }) + "\n",
);
await writeFile(
  path.join(root, "dist/build-meta.json"),
  JSON.stringify(result.metafile, null, 2) + "\n",
);
console.log(
  "Build Lambda concluído: http, publish-order-created, process-order e catálogo único em dist/lambda.",
);
