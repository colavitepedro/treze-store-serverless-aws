export function startOrderPolling({
  load,
  render,
  isProcessing,
  onError,
  onLimit,
}) {
  let timer;
  let controller;
  let attempts = 0;
  let loading = false;
  let stopped = false;

  async function refresh(reset = true) {
    if (stopped || loading) return;
    clearTimeout(timer);
    if (reset) attempts = 0;
    attempts++;
    loading = true;
    controller = new AbortController();
    try {
      const result = await load(controller.signal);
      if (stopped) return;
      render(result);
      if (isProcessing(result)) {
        if (attempts < 10) timer = setTimeout(() => refresh(false), 3000);
        else onLimit?.();
      }
    } catch (error) {
      if (!stopped) onError(error);
    } finally {
      loading = false;
    }
  }

  window.addEventListener(
    "pagehide",
    () => {
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
    },
    { once: true },
  );

  refresh();
  return { refresh: () => refresh(true) };
}
