let sessionPromise;

async function request(path, options = {}) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) controller.abort();
  const timeout = setTimeout(
    () => controller.abort(),
    options.timeout ?? 15000,
  );
  try {
    const response = await fetch(path, {
      ...options,
      credentials: options.credentials ?? "same-origin",
      signal: controller.signal,
      headers: { "content-type": "application/json", ...options.headers },
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(
        body.error ?? "Não foi possível concluir a solicitação.",
      );
      error.status = response.status;
      error.code = body.code ?? "REQUEST_FAILED";
      throw error;
    }
    return body.data;
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abort);
  }
}

export const publicApiRequest = (path) =>
  request(path, { credentials: "omit" });

export function ensureSession() {
  sessionPromise ??= request("/api/session", {
    method: "POST",
    body: "{}",
  }).catch((error) => {
    if (error.status === 404) return;
    sessionPromise = undefined;
    throw error;
  });
  return sessionPromise;
}

export async function apiRequest(path, options = {}) {
  await ensureSession();
  try {
    return await request(path, options);
  } catch (error) {
    if (error.status === 401) sessionPromise = undefined;
    throw error;
  }
}
