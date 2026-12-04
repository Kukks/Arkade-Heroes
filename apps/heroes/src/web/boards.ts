import { plain } from "./plain.ts";

const TIMEOUT_MS = 5_000;

/** A list read from the server: a failed read is an error to show, never an empty list. */
export type Listed = { readonly items: readonly string[] } | { readonly error: string };

const answered = (path: string, status: number) => Object.assign(new Error(`${path}: the server answered ${status}`), { status });

async function list(path: string, key: string, failed: string): Promise<Listed> {
  try {
    const res = await fetch(path, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    const text = await res.text();
    if (!res.ok) throw answered(path, res.status);
    const items: unknown = (JSON.parse(text) as Record<string, unknown> | null)?.[key];
    if (!Array.isArray(items) || !items.every((i) => typeof i === "string")) throw new Error(`${path}: no list of ${key}`);
    return { items };
  } catch (e) {
    return { error: plain(failed, e) };
  }
}

async function post(path: string, body: Record<string, string>): Promise<void> {
  const res = await fetch(path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  await res.arrayBuffer();
  if (!res.ok) throw answered(path, res.status);
}

export const postOrder = (order: string) => post("/api/orders", { order });
export const listOrders = () => list("/api/orders", "orders", "Could not read the open challenges");
export const postStud = (stud: string) => post("/api/studs", { stud });
export const listStuds = () => list("/api/studs", "studs", "Could not read the stud offers");
export const listGraves = () => list("/api/graves", "graves", "Could not read the graveyard");
