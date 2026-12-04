# @arkade/beacon

Verifiable randomness from drand's evmnet chain, for TypeScript code and for Arkade Script contracts. The TypeScript library fetches a drand round from public relays, checks its BLS signature on BN254 against the chain's group key, derives the round's randomness (the `sha256` of its signature), converts between round numbers and Unix time, and encodes the witness a contract needs to verify the same round. `contracts/drand.ark` is the Arkade Script library: a contract imports it to verify a round's signature, or to require that the operator's clock has not yet reached a round's scheduled time.

Throughout, a round is a drand round.

## Use it

In another package of this workspace, add `"@arkade/beacon": "workspace:*"` to its `dependencies` and run `pnpm i`, as `apps/heroes` does. The package is private and exports its TypeScript source (`src/index.ts`), so run it through a TypeScript-aware tool such as `tsx` or Vite.

```ts
import { EVMNET, encodeWitness, fetchRound, timeOfRound } from "@arkade/beacon";

const beacon = await fetchRound(22936000);
console.log(beacon.round, timeOfRound(beacon.round, EVMNET), beacon.randomness);

const witness = encodeWitness({ round: BigInt(beacon.round), sig: Uint8Array.from(Buffer.from(beacon.signature, "hex")) });
console.log(witness.map((item) => Buffer.from(item).toString("hex")));
```

`fetchRound` asks each relay of `EVMNET_RELAYS` in turn and resolves with the first answer whose signature verifies against `EVMNET.publicKey`. `witness` is the witness of a contract function declared `(int round, bytes sig)` that passes both to `Drand.verify`: the 64-byte signature, then the round as a minimal Script number (`c0f95d01` here).

A contract imports the library by its path relative to the contract file, for example `import "../../../packages/beacon/contracts/drand.ark";` from `apps/<app>/contracts/`. `contracts/example.ark` is a complete consumer: its `commit(int round)` calls `Drand.requireFuture(genesis, period, round)`, and its `reveal(int round, bytes sig)` calls `Drand.verify(pk, round, sig)`, where `pk` is a `G2Point` constructor parameter. `publicKeyFields(EVMNET.publicKey)` gives the four fields of that `pk`.

## API

### TypeScript

| Export | Signature | What it does | Refuses or throws |
|---|---|---|---|
| `fetchRound` | `(round: number, opts?: FetchOptions) => Promise<Beacon>` | GETs `<relay>/<chainHash>/public/<round>` from each relay in order; resolves with the first answer for that round whose signature verifies | rejects with `no relay returned a valid round <round>: <relay>: <reason>; ...` when none does |
| `fetchLatest` | `(opts?: FetchOptions) => Promise<Beacon>` | the same with `/public/latest`; accepts any round whose signature verifies | as `fetchRound` |
| `verifyBeacon` | `(pk: Uint8Array \| string, round: bigint, sig: Uint8Array \| string) => boolean` | checks a `bls-bn254-unchained-on-g1` signature of `round` against the 128-byte group key | `TypeError` when `pk` is not 128 bytes or `sig` not 64; `RangeError` when a string is not even-length hex; `false` for a wrong signature, a signature that is not a curve point, or a round outside 1 ≤ round < 2^63 |
| `randomness` | `(sig: Uint8Array \| string) => Uint8Array` | `sha256(sig)`, the round's randomness | `RangeError` on a string that is not hex |
| `publicKeyFields` | `(pk: Uint8Array \| string) => G2Fields` | splits the group key, `xC1 ‖ xC0 ‖ yC1 ‖ yC0` as 32-byte big-endian numbers, into the fields of a contract's `G2Point` | `TypeError` `pk must be 128 bytes, got <n>`; `RangeError` on a string that is not hex |
| `timeOfRound` | `(round: number, info: ChainInfo) => number` | Unix seconds of `round`: `genesis + (round - 1) * period` | `RangeError` `round <n> < 1` |
| `roundAt` | `(time: number, info: ChainInfo) => number` | the latest round whose time is at or before Unix second `time` | returns 1 for any time before `genesis` |
| `encodeWitness` | `(w: Witness) => Uint8Array[]` | `[sig, round]`, the round as a minimal Script number | `RangeError` outside 1 ≤ round < 2^63; `TypeError` `sig must be 64 bytes, got <n>` |
| `decodeWitness` | `(items: readonly Uint8Array[]) => Witness` | the reverse of `encodeWitness` | `Error` `expected 2 witness items, got <n>`, then as `encodeWitness` |
| `EVMNET` | `EvmnetChain` | evmnet: `genesis` 1727521075, `period` 3, its `chainHash` and its 128-byte `publicKey`, both hex | |
| `EVMNET_RELAYS` | four URLs, `as const` | `https://api.drand.sh`, `https://api2.drand.sh`, `https://api3.drand.sh`, `https://drand.cloudflare.com` | |

Types:

- `ChainInfo { genesis: number; period: number }`: Unix seconds of round 1, and seconds between rounds.
- `EvmnetChain extends ChainInfo { chainHash: string; publicKey: string }`.
- `Beacon { round: number; signature: string; randomness: string }`: `signature` as the relay sent it, `randomness` as lowercase hex.
- `FetchOptions { relays?: readonly string[]; chainHash?: string; publicKey?: string; fetch?: ...; timeoutMs?: number }`. The defaults are `EVMNET_RELAYS`, `EVMNET.chainHash`, `EVMNET.publicKey`, `globalThis.fetch` and 5 000 ms per relay. `fetch` takes the shape `(url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; json: () => Promise<unknown> }>`; with no `fetch` at all, the call rejects with `no fetch available; pass opts.fetch`.
- `G2Fields { xC1: bigint; xC0: bigint; yC1: bigint; yC0: bigint }`.
- `Witness { round: bigint; sig: Uint8Array }`.

A relay's `<reason>` is the message of what failed for it: `http error`, `missing signature`, `missing round`, `round mismatch`, `verify failed`, the error `verifyBeacon` throws for a malformed signature, the deadline's timeout error, or an error from the `fetch` call or from reading its JSON.

### Arkade Script: `contracts/drand.ark`

`library Drand`, under `pragma arkade ^0.2.0`. Its functions are called from Arkade Script functions, where they inline.

| Member | What it does | Fails the spend when |
|---|---|---|
| `function verify(G2Point pk, int round, bytes sig)` | checks `sig`, the 32-byte big-endian `x` then `y` of a BN254 G1 point, as the signature of `round` under `pk`, with a pairing check | `size(sig) != 64` (`"sig length"`); the signature does not verify; `round` does not fit 8 bytes (`OP_NUM2BIN`) |
| `function requireFuture(int genesis, int period, int round)` | passes while the operator's clock (`checkTime`) has not reached `genesis + (round - 1) * period` | `round < 1` (`"round"`); the clock has reached that time (`"round elapsed"`) |
| `const int N`, `C1`, `C2`, `C3`, `C4`, `C5`, `INV_EXP`, `SQRT_EXP` | the BN254 base-field modulus and the constants of the map to the curve, read as `Drand.N` and so on | |

## Tests

From the repository root:

```sh
pnpm --filter @arkade/beacon test
go test ./packages/beacon/ -count=1
```

The first runs `src/beacon.test.ts`, 19 tests with the relays stubbed (no network). They cover the committed vector `vectors/evmnet.json` (round 22936000) against tampered and wrong-round signatures, `randomness`, round and time conversion at the period boundary, the witness round trip and its range checks, relay fallback, rejection and the per-relay deadline, `publicKeyFields`, and that the vector matches `EVMNET`.

The second needs `arkadec` on `PATH`, or its path in `ARKADEC`. `witness_test.go` compiles `contracts/example.ark` with the Go `vmtest` package and runs `reveal` on the VM with the vector. It accepts the order `encodeWitness` writes and refuses the reversed order and round 2^63.

## Limits

- Only drand's `bls-bn254-unchained-on-g1` scheme. evmnet is the default and the only chain tested; another chain of that scheme needs its own `chainHash` and `publicKey`, and its own `ChainInfo` for round times.
- Times are Unix seconds. Rounds run from 1 to 2^63 − 1, the range the contract hashes as 8 bytes.
- `fetchLatest` checks the signature, not how recent the round is: compare `beacon.round` with `roundAt(now, EVMNET)` when that matters.
- Relays are asked one at a time, each with `timeoutMs`. The request receives an abort signal; a `fetch` that ignores it is no longer awaited but keeps running.
- `encodeWitness` and `decodeWitness` copy with `.slice()`, which on a Node `Buffer` returns a view of the same memory: pass a plain `Uint8Array` when the witness must not share it. `decodeWitness` does not require the round to be minimally encoded.
- `Drand.requireFuture` reads the operator's clock through `checkTime`, not the transaction's locktime.
