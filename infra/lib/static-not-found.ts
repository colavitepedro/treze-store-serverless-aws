import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const excludedDirectories = ["como-fiz", "video"];
export const siteExcludes = excludedDirectories.flatMap((dir) => [
  dir,
  `${dir}/**`,
]);

function publishedFiles(root: string, prefix = ""): string[] {
  return readdirSync(path.join(root, prefix), { withFileTypes: true }).flatMap(
    (entry) => {
      if (!prefix && excludedDirectories.includes(entry.name)) return [];
      const key = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) return publishedFiles(root, key);
      if (entry.isFile()) return [key];
      throw new Error(`Unsupported static asset: ${key}`);
    },
  );
}

// Cada produto tem cinco arquivos com o mesmo id. A lista guarda só o id do
// produto para a função não passar do limite de 10 KB do CloudFront.
export const productFamilies = [
  (id: string) => `/produto-${id}.html`,
  (id: string) => `/assets/images/og/${id}.jpg`,
  (id: string) => `/assets/images/products/${id}-320.webp`,
  (id: string) => `/assets/images/products/${id}-400.webp`,
  (id: string) => `/assets/images/products/${id}-480.webp`,
];
const familyPattern =
  /^\/(?:produto-([a-z0-9-]+)\.html|assets\/images\/og\/([a-z0-9-]+)\.jpg|assets\/images\/products\/([a-z0-9-]+)-(?:320|400|480)\.webp)$/;

export function staticNotFoundPlan(siteDir: string): {
  files: string[];
  ids: string[];
} {
  const published = ["/", ...publishedFiles(siteDir).sort()];
  const set = new Set(published);
  const candidates = new Set<string>();
  for (const file of published) {
    const match = familyPattern.exec(file);
    if (match) candidates.add(match[1] ?? match[2] ?? match[3]);
  }
  const ids = [...candidates]
    .filter((id) => productFamilies.every((family) => set.has(family(id))))
    .sort();
  const covered = new Set(
    ids.flatMap((id) => productFamilies.map((family) => family(id))),
  );
  return { files: published.filter((file) => !covered.has(file)), ids };
}

export function staticNotFound(siteDir: string): string {
  const { files, ids } = staticNotFoundPlan(siteDir);
  const page = readFileSync(path.join(siteDir, "404.html"), "utf8");
  const code = `
var files = ${JSON.stringify(files)};
var ids = ${JSON.stringify(ids)};
var family = ${familyPattern.toString()};
function allowed(uri) {
  if (files.indexOf(uri) !== -1) return true;
  var m = family.exec(uri);
  return !!m && ids.indexOf(m[1] || m[2] || m[3]) !== -1;
}
function handler(event) {
  var request = event.request;
  if (request.method !== 'GET' && request.method !== 'HEAD') return request;
  try {
    if (allowed(decodeURIComponent(request.uri))) return request;
  } catch (_) {}
  var response = {
    statusCode: 404,
    statusDescription: 'Not Found',
    headers: {
      'content-type': { value: 'text/html; charset=utf-8' },
      'cache-control': { value: 'no-store' },
      'x-content-type-options': { value: 'nosniff' }
    }
  };
  if (request.method === 'GET') response.body = { encoding: 'text', data: ${JSON.stringify(page)} };
  return response;
}`;
  if (Buffer.byteLength(code, "utf8") > 10 * 1024) {
    throw new Error(
      "Static 404 function exceeds the CloudFront code size quota",
    );
  }
  return code;
}
