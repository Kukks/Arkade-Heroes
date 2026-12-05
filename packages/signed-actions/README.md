# @arkade/signed-actions

Domain-separated SHA-256 digests for messages a key signs, in TypeScript (`src/digest.ts`) and in Arkade Script (`contracts/auth.ark`). Each digest is `sha256("arkade-heroes" ‖ kind ‖ body)`, where the kind byte is 0 for an action, 1 for a login challenge and 2 for a payout card. The TypeScript side builds the body from typed fields; the Arkade Script library hashes a body that the contract assembles, so a contract can check a signature over the same 32 bytes with `checkSigFromStack`.

## Use it

In another package of this workspace, add `"@arkade/signed-actions": "workspace:*"` to its `dependencies` and run `pnpm i`, as `apps/heroes` does. The package is private and exports its TypeScript source (`src/index.ts`), so run it through a TypeScript-aware tool such as `tsx` or Vite.

```ts
import { actionDigest } from "@arkade/signed-actions";

const digest = actionDigest({
  worldId: new Uint8Array(32).fill(0xab),
  action: 3,
  serial: 42n,
  counter: { size: 4, value: 7n },
  params: [{ size: 8, value: 1000n }],
});
console.log(Buffer.from(digest).toString("hex"));
```

A contract imports the library by its path relative to the contract file. This one, in `apps/<app>/contracts/`, rebuilds the same body. Instantiated with the same 32-byte `worldId`, it accepts a BIP-340 signature by `owner` over the digest above when `serial` is 42, `seq` 7 and `amount` 1000:

```solidity
pragma arkade ^0.2.0;

import "../../../packages/signed-actions/contracts/auth.ark";

contract Act(pubkey owner, bytes32 worldId) {
  @allow(unsigned-spend-path, "example")
  function act(signature sig, int serial, int seq, int amount) {
    bytes body = worldId + int2bytes(3, 1) + int2bytes(serial, 8) + int2bytes(seq, 4) + int2bytes(amount, 8);
    require(checkSigFromStack(sig, owner, Auth.actionDigest(body)), "signed action");
  }
}
```

The example checks the signature only; it binds no outputs and no counter.

## API

TypeScript:

| Export | Signature | What it does | Refuses or throws |
|---|---|---|---|
| `actionDigest` | `(i: ActionDigestInput) => Uint8Array` | `sha256(DOMAIN ‖ 0 ‖ worldId ‖ action ‖ serial ‖ counter ‖ params)`, with `action` in 1 byte, `serial` in 8, then `counter` and each param at its `size` | `RangeError`: `expected 32 bytes, got <n>` for `worldId` and `expected <size> bytes, got <n>` for a bytes param; `int <v> overflows <n> bytes` for an int out of range, negative included; `action preimage of <n> bytes exceeds 520`. A fractional `action` throws the `RangeError` of `BigInt()` |
| `payoutCard` | `(i: { worldId: Uint8Array; program: Uint8Array }) => Uint8Array` | `sha256(DOMAIN ‖ 2 ‖ worldId ‖ program)`, both 32 bytes | `RangeError` `expected 32 bytes, got <n>` |
| `loginChallenge` | `(i: { worldId: Uint8Array; nonce: Uint8Array; ts: bigint }) => Uint8Array` | `sha256(DOMAIN ‖ 1 ‖ worldId ‖ nonce ‖ ts)`, with a 32-byte `nonce` and `ts` in 8 bytes | as `payoutCard`, and `int <v> overflows 8 bytes` |
| `DOMAIN` | `Uint8Array` | the UTF-8 bytes of `arkade-heroes` | |
| `Kind` | `{ ACTION: 0, LOGIN: 1, CARD: 2 }`, `as const` | the kind bytes | |

Types: `FieldValue = bigint | Uint8Array`; `DigestField { size: number; value: FieldValue }`; `ActionDigestInput { worldId: Uint8Array; action: number; serial: bigint; counter?: { size: number; value: bigint }; params?: readonly DigestField[] }`. Ints are written unsigned little-endian, in exactly their size.

Arkade Script, `library Auth` under `pragma arkade ^0.2.0`. `body` is everything after the kind byte; for an action, `worldId ‖ action ‖ serial ‖ counter ‖ params`.

| Member | Returns | TypeScript counterpart |
|---|---|---|
| `function actionDigest(bytes body) bytes32` | `sha256("arkade-heroes" ‖ 0x00 ‖ body)` | `actionDigest` |
| `function loginDigest(bytes body) bytes32` | `sha256("arkade-heroes" ‖ 0x01 ‖ body)` | `loginChallenge` |
| `function cardDigest(bytes body) bytes32` | `sha256("arkade-heroes" ‖ 0x02 ‖ body)` | `payoutCard` |

## Tests

From the repository root:

```sh
pnpm --filter @arkade/signed-actions test
go test ./packages/signed-actions/ -count=1
```

The first runs 8 tests of the TypeScript side. Against the SHA-256 of `node:crypto`: the action preimage layout, the payout card layout, a login challenge that differs from a look-alike action, the action byte and the counter each changing the digest, the length of `worldId`, the 520-byte preimage limit (465 bytes of params fit), and int overflow. And that `vectors/auth.json` holds the digests `actionDigest` and `payoutCard` compute from its fields.

The second needs `arkadec` on `PATH`, or its path in `ARKADEC`. `auth_test.go` compiles `testdata/digests.ark` with the Go `vmtest` package and runs it on the VM with that vector. Its `action` rebuilds an action body from typed fields, one of each width `apps/heroes` passes to `actionDigest` (1, 2, 4, 5, 8 and 32 bytes), the ints with `int2bytes`; its `card` rebuilds a payout card body. `Auth.actionDigest` and `Auth.cardDigest` equal the vector's TypeScript digests, and changing any one field by one is refused at the digest check. The login kind, which `apps/heroes` does not sign, is not compared.

## Limits

- The domain string `arkade-heroes` is fixed in both `src/digest.ts` and `contracts/auth.ark`; there is no parameter for it.
- Field boundaries are not part of the preimage, so each action code needs one fixed layout.
- A contract that rebuilds a body with `int2bytes(v, n)` gets the TypeScript bytes only while 0 ≤ v < 2^(8n − 1); above that, `int2bytes` fails the spend.
- `actionDigest` refuses a preimage over 520 bytes. `payoutCard` and `loginChallenge` preimages have fixed sizes, 78 and 86 bytes.
- The package fixes no unit for the `ts` of `loginChallenge`.
- Digests only: signing, and checking a signature, are up to the caller (`checkSigFromStack` in a contract).
