import { hex } from "@scure/base";
import { createLnurlClient, type FetchImpl, type LnurlClient, type PayRequest } from "@arkade-os/lnurl-client";
import { arkadeIdentityRequest, deriveSessionTokenForIdentity, type ArkadeSigner } from "@arkade-os/lnurl-client/arkade";
import { decodeDestination, encodeDestination, type Destination } from "./card.ts";
import type { World } from "./world.ts";

/** An lnurl-server. Its LUD-16 domain is the root's hostname, as the server reads it from the Host header. */
export interface Directory {
  readonly baseUrl: string;
  readonly fetch?: FetchImpl;
}

/** The first key each handle named: a `Map`, or a wrapper over localStorage. */
export interface PinStore {
  get(handle: string): string | null | undefined;
  set(handle: string, key: string): unknown;
}

export interface ResolvedHandle {
  readonly handle: string;
  /** The directory's word only: the destination is what the card proves. */
  readonly arkadeAddress: string;
  readonly destination: Destination;
  /** A `changed` key is reported, never pinned: only the caller may trust it. */
  readonly pin: "new" | "same" | "changed";
}

export interface HandleOwner {
  readonly identity: ArkadeSigner;
  getOwnAddress(): Promise<string>;
}

export const handleMethod = (worldId: Uint8Array) => `heroes-${hex.encode(worldId.subarray(0, 8))}`;

export async function publishHandle(
  dir: Directory, owner: HandleOwner, world: Pick<World, "worldId">,
  ...claim: [destination: Destination, preferredAddress?: string | undefined] | [username: string | undefined, destination: Destination]
): Promise<string> {
  const [nameOrDestination, destinationOrPreference] = claim;
  const username = typeof nameOrDestination === "string" ? nameOrDestination : undefined;
  const preferred = typeof destinationOrPreference === "string" ? destinationOrPreference : undefined;
  const destination = typeof nameOrDestination === "object" ? nameOrDestination : destinationOrPreference;
  if (!destination || typeof destination === "string") throw new Error("A hero destination is required");

  const domain = new URL(dir.baseUrl).hostname;
  const client = createLnurlClient({ baseUrl: dir.baseUrl, ...(dir.fetch && { fetchImpl: dir.fetch }) });
  const token = await deriveSessionTokenForIdentity(owner.identity, domain);
  const active = (await client.listAddresses(token)).filter((a) => a.domain === domain && a.status === "active" && a.lightningAddress);
  const owned = username === undefined
    ? active.find((a) => a.lightningAddress === preferred)
      ?? active.sort((a, b) => a.createdAt - b.createdAt || a.handle.localeCompare(b.handle, "en"))[0]
    : active.find((a) => a.username === username);
  const address = owned ?? await client.registerAddress({ token, domain, ...(username !== undefined && { username }) });
  if (!address.lightningAddress) throw new Error("The directory did not return a Lightning address");
  const type = handleMethod(world.worldId);
  const methods = [...(owned?.paymentMethods ?? []).filter((m) => m.type !== type), { type, destination: encodeDestination(destination) }];
  await client.registerArkadeIdentity(await arkadeIdentityRequest({
    identity: owner.identity, arkadeAddress: await owner.getOwnAddress(), token, handle: address.handle, methods, domain,
  }));
  return address.lightningAddress;
}

export async function resolveHandle(world: Pick<World, "worldId">, handle: string, pins: PinStore, fetch?: FetchImpl): Promise<ResolvedHandle> {
  const name = handle.trim().toLowerCase();
  const client = createLnurlClient(fetch && { fetchImpl: fetch });
  const pr = await client.resolve(name).catch((e: unknown) => {
    throw new Error(`cannot resolve ${name}: ${e instanceof Error ? e.message : String(e)}`);
  });
  const option = `registered:${handleMethod(world.worldId)}`;
  if (!pr.paymentOptions?.some((o) => o.id === option)) throw new Error(`${name} has no hero code for this world`);
  const [arkadeAddress, code] = await Promise.all([answer(client, pr, "arkade"), answer(client, pr, option)]);
  const destination = decodeDestination(world, code);
  const key = hex.encode(destination.key);
  const pinned = pins.get(name);
  if (pinned == null) pins.set(name, key);
  return { handle: name, arkadeAddress, destination, pin: pinned == null ? "new" : pinned === key ? "same" : "changed" };
}

async function answer(client: LnurlClient, pr: PayRequest, paymentOption: string): Promise<string> {
  const min = pr.paymentOptions?.find((o) => o.id === paymentOption)?.minSendable ?? pr.minSendable;
  const res = await client.requestInvoice(pr, { amountSat: Math.max(1, Math.ceil(min / 1000)), paymentOption });
  if (res.kind !== "destination" || !res.paymentDestination) throw new Error(`${pr.source.url}: ${paymentOption} answered without a destination`);
  return res.paymentDestination;
}
