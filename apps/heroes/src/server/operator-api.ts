import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { OperatorOverview } from "../operator.ts";
import type { openOperatorStore } from "./operator-store.ts";

type Store = Pick<ReturnType<typeof openOperatorStore>, "getSettings" | "saveSettings">;

export function contentRoutes(app: Hono, store: Pick<Store, "getSettings">) {
  app.get("/api/content", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(store.getSettings().content);
  });
}

export function operatorRoutes(app: Hono, store: Store, overview: () => OperatorOverview, port: () => number) {
  const authority = () => {
    const currentPort = port();
    return currentPort === 80 ? "127.0.0.1" : `127.0.0.1:${currentPort}`;
  };
  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    c.header("Content-Security-Policy", "frame-ancestors 'none'");
    c.header("X-Frame-Options", "DENY");
    if (c.req.header("Host") !== authority()) {
      return c.json({ error: "Use the operator's loopback address." }, 403);
    }
    return next();
  });

  app.get("/api/admin/overview", (c) => c.json(overview()));
  app.put("/api/admin/settings", async (c, next) => {
    const origin = c.req.header("Origin");
    const site = c.req.header("Sec-Fetch-Site");
    if ((origin !== undefined && origin !== `http://${authority()}`) ||
        (site !== undefined && site !== "same-origin" && site !== "none")) {
      return c.json({ error: "Open the operator console to save settings." }, 403);
    }
    if (c.req.header("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
      return c.json({ error: "Settings must use application/json." }, 415);
    }
    return next();
  }, bodyLimit({ maxSize: 32_768, onError: (c) => c.json({ error: "Settings are too large." }, 413) }), async (c) => {
    let value: unknown;
    try { value = await c.req.json(); }
    catch { return c.json({ error: "Settings must be JSON." }, 400); }
    const result = store.saveSettings(value);
    if ("error" in result) return c.json({ error: result.error }, result.status);
    return c.json(result);
  });
}
