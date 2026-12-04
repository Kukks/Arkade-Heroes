# vmtest

Go test helpers for Arkade Script contracts, imported as `github.com/Kukks/Arkade-Heroes/packages/vmtest`. A test compiles a `.ark` file with `arkadec`, instantiates its functions as taproot leaves, lays out a spending transaction as a PSBT, runs each input's Arkade Script on the emulator's VM, and checks which source statement refused it. Nothing reaches an operator.

## Use it

The repository is one Go module (`github.com/Kukks/Arkade-Heroes`, Go 1.27.4), so any `_test.go` file in it imports the package directly, as `packages/beacon/witness_test.go` and `apps/heroes/test/vm` do. Another module requires `github.com/Kukks/Arkade-Heroes`. Tests need `arkadec`: on `PATH`, or its path in `ARKADEC`. CI builds it with cargo from `github.com/arkade-os/compiler`, at the commit `.github/workflows/ci.yml` pins.

A contract, `check.ark`:

```solidity
pragma arkade ^0.2.0;

contract Check(int want) {
  @allow(unsigned-spend-path, "test contract")
  function check(int a) {
    require(a == want, "match");
  }
}
```

and a test beside it, `check_test.go`. `go test` runs in the package's directory, so `Compile` finds `check.ark` there:

```go
package check_test

import (
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
)

func TestCheck(t *testing.T) {
	operator, emulator := vmtest.FixedPublicKey(1), vmtest.FixedPrivateKey(2)
	contract := vmtest.Compile(t, "check.ark")
	instance := vmtest.Instantiate(t, contract, []string{"check"},
		map[string][]byte{"want": vmtest.ScriptInt(t, 7)}, operator, emulator.PubKey())

	run := func(a int64) error {
		ptx := vmtest.Tx{
			Inputs: []vmtest.Input{{
				Instance: instance, Function: "check", Value: 1000,
				Witness: contract.Witness(t, "check", map[string][]byte{"a": vmtest.ScriptInt(t, a)}),
			}},
			Outputs: []vmtest.Output{{Script: instance.PkScript, Value: 1000}},
		}.Build(t)
		return vmtest.ExecuteAll(ptx, emulator.PubKey())
	}
	vmtest.RequireAt(t, run(7), instance, "check", "")
	vmtest.RequireAt(t, run(8), instance, "check", "match")
}
```

## API

Helpers that take a `testing.TB` fail the test (`Fatalf`) instead of returning an error.

Compiling and instantiating:

| Signature | What it does, and what fails it |
|---|---|
| `func Compile(tb testing.TB, source string) *Artifact` | Runs `$ARKADEC`, else `arkadec` from `PATH`, as `<arkadec> <source> -o <temp>/artifact.json --debug`, and decodes the artifact and its debug source map. Compiler warnings are logged. Fails without a compiler, on a compile error, or on an unreadable artifact or source map. |
| `func Instantiate(tb testing.TB, contract *Artifact, functions []string, values map[string][]byte, serverKey, emulatorKey *btcec.PublicKey) *Instance` | Builds one taproot tree with a leaf for each named function, or for a tapscript leaf grouped under a function, by its own name. `values` fills the constructor placeholders; `<OPERATOR_KEY>` is `serverKey`, and `<OPERATOR_EXIT_DELAY>` comes from `ExitDelay` unless `values` sets it. The leaf of an Arkade Script function checks the operator key, then the emulator key tweaked with that function's Arkade Script hash; a CSV leaf, or one that already names the operator key, gets the tweaked key alone. The internal key is `FixedPublicKey(3)`. Fails on an unknown leaf, an unresolved placeholder, or a leaf that ark-lib's `TapscriptsVtxoScript.Validate` refuses. |
| `func Tree(tb testing.TB, contract *Artifact, values map[string][]byte, serverKey, emulatorKey *btcec.PublicKey) *Instance` | `Instantiate` over every leaf of the artifact, tapscript leaves included, in artifact order. |
| `var ExitDelay = arklib.RelativeLocktime{Type: arklib.LocktimeTypeSecond, Value: 512 * 168}` | The default exit delay, 86 016 seconds. |
| `func (a *Artifact) Function(tb testing.TB, name string) *Function` | The named function that has an Arkade Script. Fails if there is none. |
| `func (a *Artifact) Witness(tb testing.TB, function string, values map[string][]byte) wire.TxWitness` | The function's Arkade Script witness: the last parameter first, and a composite parameter's flattened fields last first. A composite takes `name.field` or `name.index` keys: `AssetId` is `.txid` and `.gidx`, `Outpoint` `.txid` and `.vout`, `ScriptPubKey` `.program` and `.version`, `ECPoint` `.x` and `.y`, `G2Point` `.xC1`, `.xC0`, `.yC1` and `.yC0`. Fails on a missing value. |
| `func Assemble(tb testing.TB, tokens []string, values map[string][]byte) []byte` | Artifact ASM to script bytes: opcode names, `<name>` placeholders from `values`, `0x` byte literals and decimal numbers. A single zero byte, from a literal or a placeholder, stays a one-byte push. Fails on an unresolved placeholder or an unknown token. |
| `func (in *Instance) MerklePath(tb testing.TB, name string) []byte` | The sibling hashes from the leaf up to the root: its control block after the first 33 bytes. Fails for a leaf that was not instantiated. |
| `func (in *Instance) Parity() byte` | `0x02` or `0x03`, the prefix of the output key's compressed encoding. |

Transactions:

| Signature | What it does, and what fails it |
|---|---|
| `func (s Tx) Build(tb testing.TB) *psbt.Packet` | Lays out `Tx` as a PSBT. Version 0 means 3, an Arkade transaction: the outputs, then an extension output when there are packets, then a P2A anchor. With `Proof` it means 2: input 0 is a message input whose script mirrors `Inputs[0]`, so `Inputs[i]` is at vin i+1, and there is no anchor. An input without `Prev` spends output 0 of a generated creating transaction (`CreatingTx`) that carries its `Value` and `Packets`. Each input carries its witness UTXO and its previous Arkade transaction as a PSBT field and, with a `Function`, that function's leaf. The packets are an asset packet built from the inputs' and outputs' `Assets` (one group per asset id, in first-seen order, then `Groups`), then `Packets`, then an emulator packet holding the inputs that name a `Function`. Fails with no inputs or a `Function` that was not instantiated. |
| `type Tx struct { Version int32; LockTime uint32; Proof bool; Inputs []Input; Outputs []Output; Packets []extension.Packet; Groups asset.Packet }` | A spending transaction. `Groups` are asset groups added after those collected from `Assets`, such as a fresh issuance. |
| `type Input struct { Instance *Instance; Function string; Witness wire.TxWitness; Script []byte; Value int64; Assets []Asset; Packets []extension.Packet; Prev *wire.MsgTx; Vout uint32 }` | One input. An empty `Function` adds no emulator entry; `Script` is the spent script when `Instance` is nil; `Prev` and `Vout` spend an existing transaction instead of a generated one. |
| `type Output struct { Script []byte; Value int64; Assets []Asset }` | One output. |
| `type Asset struct { ID asset.AssetId; Amount uint64 }` | An asset amount on an input or output. |
| `func CreatingTx(tb testing.TB, pkScript []byte, value int64, nonce uint32, packets ...extension.Packet) *wire.MsgTx` | A version-3 transaction paying `value` to `pkScript` at output 0, with an extension output when given packets, then a P2A anchor. `nonce` keeps txids distinct. |
| `func PutAssetID(tb testing.TB, values map[string][]byte, name string, id asset.AssetId)` | Sets the `name.txid` and `name.gidx` values an `AssetId` parameter flattens to. |

Running and signing:

| Signature | What it does, and what fails it |
|---|---|
| `func Execute(ptx *psbt.Packet, emulatorKey *btcec.PublicKey, vin int, options ...arkade.ExecuteOption) error` | Runs the Arkade Script of input `vin`. Returns an error when the emulator packet is missing, has no entry for `vin`, or the script cannot be read or refuses the spend. |
| `func ExecuteAll(ptx *psbt.Packet, emulatorKey *btcec.PublicKey, options ...arkade.ExecuteOption) error` | Runs every entry of the emulator packet in order and returns the first refusal, with the same errors as `Execute`. |
| `func WithClock(unix int64) arkade.ExecuteOption` | Sets the clock `checkTime` compares against, in Unix seconds; without it the engine uses the current time. Panics if the emulator's `Engine` no longer has an unexported `currentTime` field of the type it writes. |
| `func PrevOutFetcher(ptx *psbt.Packet) (arkade.ArkPrevOutFetcher, error)` | Serves each input's witness UTXO and previous Arkade transaction from the PSBT. Errors when an input does not carry exactly one previous transaction. |
| `func SignArkadeSighash(tb testing.TB, ptx *psbt.Packet, inputIndex int, privateKey *btcec.PrivateKey) []byte` | A BIP-340 signature over the input's Arkade sighash (`SigHashDefault`, over its one leaf): what `checkSig` in an Arkade Script function verifies. Fails on an index out of range or an input without exactly one leaf. |
| `func SignBIP340(tb testing.TB, privateKey *btcec.PrivateKey, digest []byte) []byte` | A 64-byte BIP-340 signature over `digest`: what `checkSigFromStack` verifies. |
| `func ScriptInt(tb testing.TB, value int64) []byte` | The minimal Script-number encoding of `value`. |
| `func ScriptBigInt(tb testing.TB, value *big.Int) []byte` | The same for any size, sign included. |
| `func FixedPrivateKey(value byte) *btcec.PrivateKey` | The key whose 32 bytes all equal `value`. |
| `func FixedPublicKey(value byte) *btcec.PublicKey` | Its public key. |

Asserting:

| Signature | What it does, and what fails it |
|---|---|
| `func Require(tb testing.TB, err error, wantErr string)` | With `wantErr` empty, fails unless `err` is nil; otherwise fails unless `err` contains `wantErr`. |
| `func RequireAt(tb testing.TB, err error, in *Instance, function, want string, vmText ...string) Site` | With `want` empty, fails unless `err` is nil. Otherwise fails unless the refusal is located at the statement whose `require` message is `want`, or whose source line starts with `want`, and `err` contains every `vmText`. Returns that statement. |
| `func Locate(err error, in *Instance, function string) (Site, error)` | Maps a VM refusal to the innermost source statement whose Arkade Script range holds the failing opcode; a false left at the end of the script goes to the last statement before that point. Errors when `err` does not wrap an `*arkade.ExecutionError`, the function has no source map, or the position is outside it. |
| `func (a *Artifact) Statements(function string) []Site` | The function's source-map entries in order; an inlined helper appears once per call. |
| `type Site struct { Index int; Line int; Message string; Statement string; Opcode string; Err error }` | A located statement: its index in the source map, line, `require` message, first source line, the failing opcode, and the error. |
| `func (s Site) String() string` | ``L<line> "<message>" at <opcode>``, or ``L<line> `<statement>` at <opcode>`` when there is no message. |

Artifact types, decoded from the `arkadec` JSON:

| Type | Fields |
|---|---|
| `Artifact` | `Name` (`contractName`), `Structs`, `ConstructorInputs`, `Functions`, `Warnings`, `Source` with `Entry` and `Files` |
| `StructDefinition` | `Name`, `Fields []ABIInput` |
| `ABIInput` | `Name`, `Type` |
| `Function` | `Name`, `Arkade *Assembly` (nil for a tapscript-only function), `Leaves []Leaf` |
| `Assembly` | `Inputs []ABIInput`, `ASM []string` |
| `Leaf` | `Name`, `ASM []string` |
| `Instance` | `Contract *Artifact`, `PkScript []byte`, `Scripts map[string][]byte` (Arkade Script by leaf name), `Leaves map[string]*psbt.TaprootTapLeafScript`, `InternalKey`, `OutputKey *btcec.PublicKey` |

## Tests

From the repository root, with `arkadec` available:

```sh
go test ./packages/vmtest/ -count=1
```

`vmtest_test.go` compiles the contracts in `testdata/` and covers packets relayed from the spent transaction, asset reissue and burn and the output layout, `checkTime` under `WithClock`, renewal inside a proof and the intent message, `RequireAt` and `Locate`, `Tree`, `MerklePath` and `Parity` against a recomputed taproot output key, a tapscript leaf grouped under a function, the proof's message input, and both signing helpers. `pnpm test:vm` runs `go vet ./... && go test ./... -count=1`, this package included.

## Limits

- For tests only. Every instance's taproot internal key is `FixedPublicKey(3)`, whose private key anyone can derive, so anyone can spend the output by its key path. The `Fixed` keys are public test keys.
- Runs the emulator's VM in the test process. The only operator-side check is the leaf validation in `Instantiate`.
- `Locate` and `RequireAt` report statements of the entry file. A refusal inside a function of an imported library is located at the entry-file statement that calls it, with that statement's message, if any, rather than the library's.
- `WithClock` writes an unexported field of the emulator through reflection.
- The emulator (`github.com/arkade-os/emulator/pkg/arkade`) and ark-lib versions are the ones the root `go.mod` pins.
- `artifact.go`, `exec.go` and `tx.go` derive from the Arkade compiler's end-to-end test helpers, under the MIT license; see `NOTICE`.
