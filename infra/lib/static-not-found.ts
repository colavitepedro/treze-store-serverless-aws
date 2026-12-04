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

export function staticNotFound(siteDir: string): string {
  const files = ["/", ...publishedFiles(siteDir).sort()];
  const page = readFileSync(path.join(siteDir, "404.html"), "utf8");
  const code = `
var files = ${JSON.stringify(files)};
function handler(event) {
  var request = event.request;
  if (request.method !== 'GET' && request.method !== 'HEAD') return request;
  try {
    if (files.indexOf(decodeURIComponent(request.uri)) !== -1) return request;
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
