import { createHash, randomBytes } from "node:crypto";

export class CommerceError extends Error {
  constructor(message, statusCode = 400, code = "INVALID_REQUEST") {
    super(message);
    this.name = "CommerceError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export const hash = (value) => createHash("sha256").update(value).digest("hex");
const cookieName = (secure) =>
  secure ? "__Host-treze-session" : "treze-session";

export function issueSession({ secure = true } = {}) {
  const secret = randomBytes(32).toString("base64url");
  return {
    ownerId: hash(secret),
    cookie: `${cookieName(secure)}=${secret}; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`,
  };
}

export function getOwnerId(event, { secure = true } = {}) {
  const cookies = event.cookies ?? [event.headers?.cookie ?? ""];
  const values = cookies
    .flatMap((cookie) => cookie.split(";"))
    .map((cookie) => cookie.trim())
    .filter((cookie) => cookie.startsWith(`${cookieName(secure)}=`))
    .map((cookie) => cookie.slice(cookie.indexOf("=") + 1));
  const secret = values[0];
  if (
    values.length !== 1 ||
    !/^[A-Za-z0-9_-]{43}$/.test(secret ?? "") ||
    Buffer.from(secret, "base64url").toString("base64url") !== secret
  ) {
    throw new CommerceError(
      "Sessão ausente ou inválida.",
      401,
      "SESSION_REQUIRED",
    );
  }
  return hash(secret);
}

export function assertMutationAllowed(event, { allowedOrigins = [] } = {}) {
  const headers = event.headers ?? {};
  const origin = headers.origin;
  if (!origin || !allowedOrigins.includes(origin)) {
    throw new CommerceError("Origem não permitida.", 403, "ORIGIN_FORBIDDEN");
  }
  if (
    headers["content-type"]?.split(";")[0].trim().toLowerCase() !==
    "application/json"
  ) {
    throw new CommerceError(
      "Use Content-Type application/json.",
      415,
      "JSON_REQUIRED",
    );
  }
}
