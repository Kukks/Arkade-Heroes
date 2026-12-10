import { isIP } from "node:net";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Hono } from "hono";
import { basicAuth } from "hono/basic-auth";
import { bodyLimit } from "hono/body-limit";
import type { OperatorOverview } from "../operator.ts";
import type { openOperatorStore } from "./operator-store.ts";

type Store = Pick<ReturnType<typeof openOperatorStore>, "getSettings" | "saveSettings">;

function isAdminAuthority(host: string | undefined, port: number): boolean {
  if (!host) return false;
  const url = URL.parse(`http://${host}`);
  if (!url || url.host !== host || Number(url.port || 80) !== port) return false;
  const address = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
  return address === "localhost" || isIP(address) !== 0;
}

const isLoopback = (address: string | undefined) =>
  address !== undefined && (address === "::1" || address.startsWith("127.") || address.startsWith("::ffff:127."));

export function contentRoutes(app: Hono, store: Pick<Store, "getSettings">) {
  app.get("/api/content", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(store.getSettings().content);
  });
}

export function operatorRoutes(app: Hono, store: Store, overview: () => OperatorOverview, port: () => number, token?: string) {
  const login = token === undefined ? undefined : basicAuth({ username: "operator", password: token, realm: "Heroes operator" });
  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    c.header("Content-Security-Policy", "frame-ancestors 'none'");
    c.header("X-Frame-Options", "DENY");
    if (isLoopback(getConnInfo(c).remote.address) && isAdminAuthority(c.req.header("Host"), port())) return next();
    if (login) return login(c, next);
    return c.json({ error: "Open the console through the operator tunnel, or set HEROES_ADMIN_TOKEN." }, 403);
  });

  app.get("/api/admin/overview", (c) => c.json(overview()));
  app.put("/api/admin/settings", async (c, next) => {
    const origin = c.req.header("Origin");
    const site = c.req.header("Sec-Fetch-Site");
    const host = c.req.header("Host");
    if ((origin !== undefined && origin !== `http://${host}` && origin !== `https://${host}`) ||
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
