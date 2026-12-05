import { readFileSync } from "node:fs";
import { keepTemplateId as pageTemplateId } from "../src/world/keep.ts";

async function register(admin: string, kind: "artifact" | "template", document: string): Promise<string> {
  const res = await fetch(new URL(`/v1/${kind}`, admin), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ document }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`${kind} HTTP ${res.status} ${await res.text()}`);
  const { [kind]: item } = await res.json() as { [key: string]: { id?: string } };
  if (!item?.id) throw new Error(`The executor did not return a ${kind} id`);
  console.log(JSON.stringify({ kind, status: res.status, id: item.id }));
  return item.id;
}

export async function registerKeepTemplate(admin: string): Promise<string> {
  const artifact = readFileSync(new URL("../contracts/artifacts/hero.json", import.meta.url), "utf8");
  const template = readFileSync(new URL("../contracts/templates/keep.json", import.meta.url), "utf8");
  const pinned = JSON.parse(template).inputs[0].contract.definition.artifact;
  const id = await register(admin, "artifact", artifact);
  if (id !== pinned) throw new Error(`Hero artifact ${id} differs from the template's ${pinned}`);
  const templateId = await register(admin, "template", template);
  if (templateId !== pageTemplateId) throw new Error(`Keep template ${templateId} differs from the page's ${pageTemplateId}`);
  return templateId;
}

export async function keepTemplateId(): Promise<string> {
  const existing = process.env.HEROES_E2E_KEEP_TEMPLATE;
  if (existing) return existing;
  const admin = process.env.HEROES_E2E_EXECUTOR_ADMIN;
  if (!admin) throw new Error("Set HEROES_E2E_EXECUTOR_ADMIN to register the keep template");
  return registerKeepTemplate(admin);
}

if (import.meta.main) {
  const admin = process.argv[2];
  if (!admin) throw new Error("Pass the executor admin URL");
  await registerKeepTemplate(admin);
}
