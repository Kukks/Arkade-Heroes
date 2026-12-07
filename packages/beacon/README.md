# @arkade/beacon

Verifiable randomness from drand for TypeScript code and Arkade Script contracts. The library fetches a round from public relays, checks its BLS signature against the chain group key, derives randomness as `sha256(signature)`, converts between rounds and Unix time, and encodes contract witnesses.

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

### Quicknet

```ts
import { QUICKNET, encodeWitness, fetchLatest } from "@arkade/beacon";

const beacon = await fetchLatest({ chain: QUICKNET });
const witness = encodeWitness({ round: BigInt(beacon.round), sig: Uint8Array.from(Buffer.from(beacon.signature, "hex")) }, QUICKNET);
```

The `QUICKNET` profile selects drand's BLS12-381 chain and its schedule. The witness carries the canonical 48-byte compressed signature, followed by the minimally encoded round. `contracts/quicknet.ark` uses the 96-byte compressed group key with the native BLS12-381 G1 signature scheme (`0x13`) in `OP_CHECKSIGFROMSTACK`.

## API

### TypeScript

| Export | Signature | What it does | Refuses or throws |
|---|---|---|---|
| `fetchRound` | `(round: number, opts?: FetchOptions) => Promise<Beacon>` | GETs `<relay>/<chainHash>/public/<round>` from each relay in order; resolves with the first answer for that round whose signature verifies | rejects with `no relay returned a valid round <round>: <relay>: <reason>; ...` when none does |
| `fetchLatest` | `(opts?: FetchOptions & { maxAgeSeconds?: number; chainInfo?: ChainInfo }) => Promise<Beacon>` | the same with `/public/latest`; a round whose signature verifies but whose time on the selected chain's schedule (`EVMNET` by default) is more than `maxAgeSeconds` (30 by default) behind the local clock counts as that relay failing, and the next relay is asked | as `fetchRound` |
| `verifyBeacon` | `(pk: Uint8Array \| string, round: bigint, sig: Uint8Array \| string) => boolean` | checks a `bls-bn254-unchained-on-g1` signature of `round` against the 128-byte group key | `TypeError` when `pk` is not 128 bytes or `sig` not 64; `RangeError` when a string is not even-length hex; `false` for a wrong signature, a signature that is not a curve point, or a round outside 1 ≤ round < 2^63 |
| `verifyQuicknet` | `(pk: Uint8Array \| string, round: bigint, sig: Uint8Array \| string) => boolean` | checks a `bls-unchained-g1-rfc9380` signature against the compressed quicknet group key | throws on wrong length or invalid hex and returns false for invalid proofs |
| `randomness` | `(sig: Uint8Array \| string) => Uint8Array` | `sha256(sig)`, the round's randomness | `RangeError` on a string that is not hex |
| `publicKeyFields` | `(pk: Uint8Array \| string) => G2Fields` | splits the group key, `xC1 ‖ xC0 ‖ yC1 ‖ yC0` as 32-byte big-endian numbers, into the fields of a contract's `G2Point` | `TypeError` `pk must be 128 bytes, got <n>`; `RangeError` on a string that is not hex |
| `timeOfRound` | `(round: number, info: ChainInfo) => number` | Unix seconds of `round`: `genesis + (round - 1) * period` | `RangeError` `round <n> < 1` |
| `roundAt` | `(time: number, info: ChainInfo) => number` | the latest round whose time is at or before Unix second `time` | returns 1 for any time before `genesis` |
| `encodeWitness` | `(w: Witness, chain?: BeaconChain) => Uint8Array[]` | `[sig, round]`, the round as a minimal Script number; both are fresh `Uint8Array`s | `RangeError` outside 1 ≤ round < 2^63; `TypeError` if the signature length differs from the selected chain’s 64 or 48 bytes |
| `decodeWitness` | `(items: readonly Uint8Array[], chain?: BeaconChain) => Witness` | the reverse of `encodeWitness`; `sig` is a fresh `Uint8Array` | `Error` `expected 2 witness items, got <n>`; `RangeError` `round is not minimally encoded`, an encoding the script refuses too; then as `encodeWitness` |
| `EVMNET` | `EvmnetChain` | evmnet: `genesis` 1727521075, `period` 3, its `chainHash` and its 128-byte `publicKey`, both hex | |
| `QUICKNET` | `QuicknetChain` | quicknet: `genesis` 1692803367, `period` 3, its `chainHash` and its 96-byte `publicKey`, both hex | |
| `DRAND_RELAYS`, `EVMNET_RELAYS` | four URLs, `as const` | `https://api.drand.sh`, `https://api2.drand.sh`, `https://api3.drand.sh`, `https://drand.cloudflare.com` | |

Types:

- `ChainInfo { genesis: number; period: number }`: Unix seconds of round 1, and seconds between rounds.
- `BeaconChain` selects an `EvmnetChain` or `QuicknetChain`. Each supplies the chain hash, public key and `ChainInfo`.
- `Beacon { round: number; signature: string; randomness: string }`: `signature` as the relay sent it, `randomness` as lowercase hex.
- Pass `{ chain: QUICKNET }` to select quicknet. Legacy calls may pass `chainHash` and `publicKey` for BN254. Common options are `relays`, `fetch` and `timeoutMs`, which default to `DRAND_RELAYS`, `globalThis.fetch` and 5 000 ms per relay. `fetch` takes `(url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; json: () => Promise<unknown> }>`. `fetchLatest` also takes `maxAgeSeconds` and accepts `chainInfo` for legacy calls.
- `G2Fields { xC1: bigint; xC0: bigint; yC1: bigint; yC0: bigint }`.
- `Witness { round: bigint; sig: Uint8Array }`.

A relay's `<reason>` is the message of what failed for it: `http error`, `missing signature`, `missing round`, `round mismatch`, `verify failed`, `round <n> is more than <maxAgeSeconds> s old` (`fetchLatest` only), the error `verifyBeacon` throws for a malformed signature, the deadline's timeout error, or an error from the `fetch` call or from reading its JSON.

### Arkade Script: `contracts/drand.ark`

`library Drand`, under `pragma arkade ^0.2.0`. Its functions are called from Arkade Script functions, where they inline.

| Member | What it does | Fails the spend when |
|---|---|---|
| `function verify(G2Point pk, int round, bytes sig)` | checks `sig`, the 32-byte big-endian `x` then `y` of a BN254 G1 point, as the signature of `round` under `pk`, with a pairing check | `size(sig) != 64` (`"sig length"`); the signature does not verify; `round` does not fit 8 bytes (`OP_NUM2BIN`) or is not minimally encoded (`is not minimally encoded`) |
| `function requireFuture(int genesis, int period, int round)` | passes while the operator's clock (`checkTime`) has not reached `genesis + (round - 1) * period` | `round < 1` (`"round"`); the clock has reached that time (`"round elapsed"`) |
| `const int N`, `C1`, `C2`, `C3`, `C4`, `C5`, `INV_EXP`, `SQRT_EXP` | the BN254 base-field modulus and the constants of the map to the curve, read as `Drand.N` and so on | |

## Tests

From the repository root:

```sh
pnpm --filter @arkade/beacon test
go test ./packages/beacon/ -count=1
```

The TypeScript tests stub relays and use recorded vectors, including quicknet round 34609143. They verify signatures, enforce canonical encodings, and check that `fetchLatest` uses the selected chain's genesis. The evmnet tests run in `src/beacon.test.ts`. They cover the committed vector `vectors/evmnet.json` (round 22936000) against tampered and wrong-round signatures, `randomness`, round and time conversion at the period boundary, the witness round trip, its range checks, its fresh copies of a `Buffer` and its refusal of a round that is not minimally encoded, relay fallback, rejection and the per-relay deadline, `fetchLatest`'s age limit at exactly `maxAgeSeconds` and one second past it, `publicKeyFields`, and that the vector matches `EVMNET`. The tests that expect `fetchLatest` to accept the vector set `Date.now` to the vector round's time.

The VM suite needs `arkadec` on `PATH` or in `ARKADEC` and the Arkade VM with the native Quicknet signature scheme. `quicknet_vm_test.go` checks a recorded quicknet signature, independent RFC 9380 hash-to-curve values and malformed proofs. `witness_test.go` compiles `contracts/example.ark` with the Go `vmtest` package. It runs `reveal` on the VM with the vector: the order `encodeWitness` writes is accepted, and the reversed order, round 2^63 and a round that is not minimally encoded (a trailing zero byte, or zero-padded to 8 bytes) are refused. It runs `commit` under `vmtest.WithClock`: accepted one second before the round's time, refused at that time, after it, and for round 0. The debug map places inlined library code at its call, so each refusal is pinned by its VM error: `round >= 1` fails at `commit`'s only `OP_VERIFY`, and `"round elapsed"` leaves a false at the end of the script.

## Limits

- Supported drand schemes are `bls-bn254-unchained-on-g1` and `bls-unchained-g1-rfc9380`. Legacy calls default to evmnet.
- Times are Unix seconds. Rounds run from 1 to 2^63 − 1, the range the contract hashes as 8 bytes.
- `fetchLatest` dates a round against the local clock (`Date.now()`): with a clock more than `maxAgeSeconds` ahead of the chain, every relay fails. The chain profile supplies the schedule for this check.
- Relays are asked one at a time, each with `timeoutMs`. The request receives an abort signal; a `fetch` that ignores it is no longer awaited but keeps running.
- `Drand.requireFuture` reads the operator's clock through `checkTime`, not the transaction's locktime.
