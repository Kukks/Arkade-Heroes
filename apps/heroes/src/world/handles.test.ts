import { test } from "node:test";
import assert from "node:assert/strict";
import { hex } from "@scure/base";
import { schnorr } from "@noble/curves/secp256k1.js";
import { ArkAddress, SingleKey } from "@arkade-os/sdk";
import { encodeDestination, signCard } from "./card.ts";
import { handleMethod, publishHandle, resolveHandle } from "./handles.ts";

const world = { worldId: new Uint8Array(32).fill(7) };
const method = handleMethod(world.worldId);
const program = new Uint8Array(32).fill(9);
const key = (b: number) => {
  const priv = new Uint8Array(32).fill(b);
  return { pub: schnorr.getPublicKey(priv), sign: async (m: Uint8Array) => schnorr.sign(m, priv) };
};
const destination = async (owner: ReturnType<typeof key>, signer = owner) =>
  ({ key: owner.pub, program, card: await signCard(world.worldId, program, signer.sign) });
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

/** alice@example.test, answering this world's method with whatever code `entry` holds. */
const directory = (entry: { code: string }) => async (url: string) => {
  const u = new URL(url);
  if (u.pathname === "/.well-known/lnurlp/alice") {
    return json({
      tag: "payRequest", callback: "https://example.test/cb", minSendable: 1000, maxSendable: 1e9, metadata: "[]",
      paymentOptions: [{ id: "arkade", type: "arkade" }, { id: `registered:${method}`, type: method }],
    });
  }
  if (u.pathname !== "/cb") return json({ status: "ERROR", reason: "Unknown LN address" });
  const option = u.searchParams.get("paymentOption");
  return json({ status: "OK", paymentOption: option, paymentDestination: option === "arkade" ? "tark1alice" : entry.code });
};

test("the method is heroes- and the world id's first 8 bytes, a type the directory accepts", () => {
  assert.equal(method, "heroes-0707070707070707");
  assert.match(method, /^[a-z][a-z0-9-]{0,31}$/);
});

test("the first resolve pins the key; the same key reads same; another key reads changed and is not pinned", async () => {
  const a = await destination(key(1)), b = await destination(key(2));
  const entry = { code: encodeDestination(a) };
  const pins = new Map<string, string>();
  const first = await resolveHandle(world, " Alice@Example.test", pins, directory(entry));
  assert.deepEqual(first, { handle: "alice@example.test", arkadeAddress: "tark1alice", destination: a, pin: "new" });
  assert.equal((await resolveHandle(world, "alice@example.test", pins, directory(entry))).pin, "same");
  entry.code = encodeDestination(b);
  const moved = await resolveHandle(world, "alice@example.test", pins, directory(entry));
  assert.equal(moved.pin, "changed");
  assert.deepEqual(moved.destination, b);
  assert.deepEqual([...pins], [["alice@example.test", hex.encode(a.key)]]);
});

test("a card signed by another key is refused and pins nothing", async () => {
  const pins = new Map<string, string>();
  const forged = { code: encodeDestination(await destination(key(1), key(2))) };
  await assert.rejects(resolveHandle(world, "alice@example.test", pins, directory(forged)), /payout card/);
  assert.equal(pins.size, 0);
});

test("an unknown handle and a handle with no code for this world are clear errors", async () => {
  const entry = { code: encodeDestination(await destination(key(1))) };
  await assert.rejects(resolveHandle(world, "bob@example.test", new Map(), directory(entry)), /^Error: cannot resolve bob@example\.test: Unknown LN address$/);
  const other = { worldId: new Uint8Array(32).fill(8) };
  await assert.rejects(resolveHandle(other, "alice@example.test", new Map(), directory(entry)), /alice@example\.test has no hero code for this world/);
});

test("publishing binds the wallet's own address, never its delegated twin, and replaces only this world's code", async () => {
  const arkadeAddress = new ArkAddress(new Uint8Array(32).fill(2), new Uint8Array(32).fill(3), "tark").encode();
  const twin = new ArkAddress(new Uint8Array(32).fill(2), new Uint8Array(32).fill(4), "tark").encode();
  const owner = { identity: SingleKey.fromHex("01".repeat(32)), getOwnAddress: async () => arkadeAddress, getAddress: async () => twin };
  const d = await destination(key(1));
  const bound: unknown[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    if (url === "http://example.test/lnurl/address" && !init?.method) {
      return json([{
        username: "alice", domain: "example.test", status: "active", handle: "alice",
        paymentMethods: [{ type: "heroes-0808080808080808", destination: "hero1other" }, { type: method, destination: "hero1old" }],
      }]);
    }
    assert.equal(url, "http://example.test/lnurl/address/alice/arkade");
    bound.push(JSON.parse(init!.body as string));
    return json({ ok: true });
  };
  assert.equal(await publishHandle({ baseUrl: "http://example.test", fetch }, owner, world, "alice", d), "alice@example.test");
  assert.deepEqual(bound, [{
    arkadeAddress, claimPublicKey: hex.encode(await owner.identity.compressedPublicKey()), domain: "example.test",
    methods: [{ type: "heroes-0808080808080808", destination: "hero1other" }, { type: method, destination: encodeDestination(d) }],
  }]);
});
