import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { actionDigest, loginChallenge, payoutCard, DOMAIN, Kind } from "./digest.ts";

const fill = (n: number, b: number) => new Uint8Array(n).fill(b);
const sha = (b: Uint8Array) => new Uint8Array(createHash("sha256").update(b).digest());
const le = (v: bigint, n: number) => {
  const o = new Uint8Array(n);
  for (let i = 0; i < n; i++) { o[i] = Number(v & 0xffn); v >>= 8n; }
  return o;
};
const join = (...p: Uint8Array[]) => {
  const o = new Uint8Array(p.reduce((a, x) => a + x.length, 0));
  let k = 0;
  for (const x of p) { o.set(x, k); k += x.length; }
  return o;
};

const world = fill(32, 0xab);

test("the preimage layout is DOMAIN | kind | worldId | action | serial | counter | params", () => {
  const d = actionDigest({
    worldId: world, action: 3, serial: 4_294_967_301n,
    counter: { size: 4, value: 7n },
    params: [{ size: 32, value: fill(32, 0x11) }, { size: 8, value: 1000n }],
  });
  const expect = sha(join(
    DOMAIN, le(BigInt(Kind.ACTION), 1), world, le(3n, 1), le(4_294_967_301n, 8),
    le(7n, 4), fill(32, 0x11), le(1000n, 8),
  ));
  assert.equal(d.length, 32);
  assert.deepEqual(d, expect);
});

test("a login challenge cannot collide with any action (kind byte differs)", () => {
  const nonce = fill(32, 0x55);
  const login = loginChallenge({ worldId: world, nonce, ts: 1_700_000_000n });
  // An action shaped to look like the login preimage after the kind byte still differs.
  const action = actionDigest({ worldId: world, action: nonce[0]!, serial: 0n });
  assert.notDeepEqual(login, action);
  assert.equal(login.length, 32);
});

test("a payout card is DOMAIN | 2 | worldId | program", () => {
  const program = fill(32, 0x33);
  assert.deepEqual(payoutCard({ worldId: world, program }), sha(join(DOMAIN, le(2n, 1), world, program)));
  assert.throws(() => payoutCard({ worldId: world, program: fill(31, 0) }), /expected 32 bytes/);
});

test("the action byte and the counter each change the digest", () => {
  const base = { worldId: world, serial: 5n, counter: { size: 4, value: 1n } };
  assert.notDeepEqual(actionDigest({ ...base, action: 1 }), actionDigest({ ...base, action: 2 }));
  assert.notDeepEqual(
    actionDigest({ ...base, action: 1 }),
    actionDigest({ ...base, action: 1, counter: { size: 4, value: 2n } }),
  );
});

test("worldId must be 32 bytes", () => {
  assert.throws(() => actionDigest({ worldId: fill(31, 0), action: 1, serial: 0n }), /expected 32 bytes/);
});

test("an action preimage over the 520 bytes a script can concatenate is refused", () => {
  const room = 520 - DOMAIN.length - 1 - 32 - 1 - 8;
  const digest = (n: number) => actionDigest({ worldId: world, action: 1, serial: 1n, params: [{ size: n, value: fill(n, 0) }] });
  assert.equal(room, 465);
  assert.deepEqual(digest(room), sha(join(DOMAIN, le(0n, 1), world, le(1n, 1), le(1n, 8), fill(room, 0))));
  assert.throws(() => digest(room + 1), RangeError);
});

test("a field value that overflows its width is refused", () => {
  assert.throws(
    () => actionDigest({ worldId: world, action: 1, serial: 0n, params: [{ size: 1, value: 256n }] }),
    /overflows 1 bytes/,
  );
});

interface AuthVector {
  worldId: string;
  action: { code: string; serial: string; seq: string; key: string; amount: string; energy: string; notAfter: string; digest: string };
  card: { program: string; digest: string };
}

test("the committed vector holds the digests actionDigest and payoutCard compute", () => {
  const v = JSON.parse(readFileSync(new URL("../vectors/auth.json", import.meta.url), "utf8")) as AuthVector;
  const unhex = (s: string) => new Uint8Array(Buffer.from(s, "hex"));
  const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
  const a = v.action, worldId = unhex(v.worldId);
  const action = actionDigest({
    worldId, action: Number(a.code), serial: BigInt(a.serial), counter: { size: 4, value: BigInt(a.seq) },
    params: [{ size: 32, value: unhex(a.key) }, { size: 8, value: BigInt(a.amount) }, { size: 2, value: BigInt(a.energy) }, { size: 5, value: BigInt(a.notAfter) }],
  });
  assert.equal(hex(action), a.digest);
  assert.equal(hex(payoutCard({ worldId, program: unhex(v.card.program) })), v.card.digest);
});
