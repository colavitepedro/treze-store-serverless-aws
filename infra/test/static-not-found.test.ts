import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import {
  productFamilies,
  staticNotFound,
  staticNotFoundPlan,
} from "../lib/static-not-found";

const realSite = path.resolve("../public");

function load(code: string) {
  const context: { handler?: (event: unknown) => any } = {};
  vm.runInNewContext(`${code}\nthis.handler = handler;`, context);
  return (uri: string, method = "GET") =>
    context.handler!({ request: { uri, method } });
}

async function walk(root: string, prefix = ""): Promise<string[]> {
  const entries = await readdir(path.join(root, prefix), {
    withFileTypes: true,
  });
  const files: string[] = [];
  for (const entry of entries) {
    if (!prefix && ["como-fiz", "video"].includes(entry.name)) continue;
    const key = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) files.push(...(await walk(root, key)));
    else files.push(key);
  }
  return files;
}

test("todo arquivo publicado passa e todo caminho derivado de id existe", async () => {
  const handler = load(staticNotFound(realSite));
  const published = await walk(realSite);
  for (const file of ["/", ...published])
    assert.equal(handler(file).uri, file, `${file} deveria passar`);
  const set = new Set(published);
  const { ids } = staticNotFoundPlan(realSite);
  assert.ok(ids.length >= 6, "produtos completos devem virar regra");
  for (const id of ids)
    for (const family of productFamilies)
      assert.ok(set.has(family(id)), `${family(id)} não existe`);
});

test("produto, imagem ou tamanho desconhecido recebe a página de 404", () => {
  const handler = load(staticNotFound(realSite));
  const [id] = staticNotFoundPlan(realSite).ids;
  for (const uri of [
    "/produto-nao-existe.html",
    "/assets/images/og/nao-existe.jpg",
    "/assets/images/products/nao-existe-480.webp",
    `/assets/images/products/${id}-999.webp`,
    `/assets/images/products/${id}-480.png`,
    `/produto-${id}.html/extra`,
    `/como-fiz/index.html`,
    "/%E0%A4%A",
  ]) {
    const response = handler(uri);
    assert.equal(response.statusCode, 404, uri);
    assert.match(response.body.data, /<html|<!doctype/i);
  }
  assert.equal(handler("/nao-existe", "HEAD").body, undefined);
  assert.equal(handler("/qualquer", "POST").uri, "/qualquer");
});

test("produto incompleto continua listado literalmente e não libera os irmãos", async () => {
  const site = await mkdtemp(path.join(os.tmpdir(), "treze-404-"));
  try {
    await mkdir(path.join(site, "assets/images/products"), { recursive: true });
    await mkdir(path.join(site, "assets/images/og"), { recursive: true });
    await writeFile(path.join(site, "404.html"), "<!doctype html><p>404</p>");
    await writeFile(path.join(site, "produto-so-pagina.html"), "x");
    const plan = staticNotFoundPlan(site);
    assert.deepEqual(plan.ids, []);
    assert.ok(plan.files.includes("/produto-so-pagina.html"));
    const handler = load(staticNotFound(site));
    assert.equal(
      handler("/produto-so-pagina.html").uri,
      "/produto-so-pagina.html",
    );
    assert.equal(handler("/assets/images/og/so-pagina.jpg").statusCode, 404);
  } finally {
    await rm(site, { recursive: true, force: true });
  }
});

test("a função cabe em 10 KB com folga para 120 produtos", async () => {
  const site = await mkdtemp(path.join(os.tmpdir(), "treze-404-"));
  try {
    const real = await walk(realSite);
    const { ids } = staticNotFoundPlan(realSite);
    const families = new Set(
      ids.flatMap((id) => productFamilies.map((family) => family(id))),
    );
    const literal = real.filter((file) => !families.has(file));
    const many = Array.from(
      { length: 120 },
      (_, i) => `produto-de-teste-numero-${i}`,
    );
    const files = [
      ...literal,
      ...many.flatMap((id) => productFamilies.map((family) => family(id))),
    ];
    for (const file of files) {
      const target = path.join(site, file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, "");
    }
    await writeFile(
      path.join(site, "404.html"),
      await import("node:fs/promises").then((fs) =>
        fs.readFile(path.join(realSite, "404.html"), "utf8"),
      ),
    );
    const code = staticNotFound(site);
    assert.ok(
      Buffer.byteLength(code) < 10 * 1024,
      `${Buffer.byteLength(code)} B`,
    );
  } finally {
    await rm(site, { recursive: true, force: true });
  }
});
