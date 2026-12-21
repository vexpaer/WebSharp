import { connect, type Session } from "@positron/sdk";

// A hidden tab should never open an authorization window over another tab.
export function autoConnect(
  update: (s: Session | undefined, level: string) => void,
) {
  let generation = 0,
    pending = false,
    waiting = true;
  const attempt = async () => {
    if (document.hidden || !waiting || pending) return;
    const id = generation;
    pending = true;
    try {
      const session = await connect();
      const { mode } = await session.info();
      if (id === generation) {
        waiting = false;
        update(session, mode);
      }
    } catch (e) {
      if (id === generation)
        waiting = [
          "INACTIVE_TAB",
          "BUSY",
          "HOST_MISSING",
          "NOT_CONNECTED",
        ].includes((e as { code?: string }).code ?? "");
    } finally {
      if (id === generation) pending = false;
    }
  };
  const reset = (refresh: boolean) => {
    generation++;
    pending = false;
    waiting = refresh;
    update(undefined, "");
    if (refresh) void attempt();
  };
  const state = (e: MessageEvent) => {
    if (e.source === window && e.data?.bridge === "positron.state")
      reset(e.data.refresh === true);
  };
  const restore = (e: PageTransitionEvent) => {
    if (e.persisted) reset(true);
  };
  window.addEventListener("message", state);
  window.addEventListener("pageshow", restore);
  document.addEventListener("visibilitychange", attempt);
  void attempt();
  return () => {
    generation++;
    document.removeEventListener("visibilitychange", attempt);
    window.removeEventListener("message", state);
    window.removeEventListener("pageshow", restore);
  };
}
