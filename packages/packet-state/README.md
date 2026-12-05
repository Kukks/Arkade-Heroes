# @arkade/packet-state

Fixed-width binary records. A schema is an ordered list of named fields, each an unsigned little-endian integer or a byte string of fixed size; `encode` turns a record into exactly `schema.size` bytes and `decode` reads them back. The package also holds the three record layouts this game puts in transaction packets: `Sheet`, `State` and `Roll`. TypeScript, no dependencies.

## Use it

In another package of this workspace, add `"@arkade/packet-state": "workspace:*"` to its `dependencies` and run `pnpm i`, as `apps/heroes` does. The package is private and exports its TypeScript source (`src/index.ts`), so run it through a TypeScript-aware tool such as `tsx` or Vite.

```ts
import { Fields, decode, encode, schema } from "@arkade/packet-state";

const Ticket = schema(0x50, "Ticket", [Fields.int("id", 8), Fields.bytes("owner", 32), Fields.int("expiry", 4)]);
const bytes = encode(Ticket, { id: 7n, owner: new Uint8Array(32).fill(1), expiry: 1_800_000_000n });
console.log(Ticket.size, bytes.length, decode(Ticket, bytes).id);
```

This prints `44 44 7n`. `encode` writes the record's fields only; `0x50` is the packet type the caller puts the bytes under, kept on the schema as `Ticket.type`.

## API

Codec, `src/codec.ts`:

| Export | Signature | What it does | Refuses or throws |
|---|---|---|---|
| `schema` | `(type: number, name: string, fields: readonly Field[]) => Schema` | a schema whose `size` is the sum of its field sizes | `Error` `<name>: duplicate field <f>`; field sizes are not checked |
| `Fields` | `{ int(name: string, size: number): Field; bytes(name: string, size: number): Field }` | field constructors | |
| `encode` | `(s: Schema, rec: RecordData) => Uint8Array` | writes the fields in order: an int as unsigned little-endian at its width, bytes as given. Keys the schema does not name are ignored | `Error` `<Schema>: missing field <f>`; `TypeError` `<Schema>.<f> must be bigint`; `RangeError` `negative int <v>` or `int <v> overflows <n> bytes`; `TypeError` `<Schema>.<f> must be <n> bytes` |
| `decode` | `(s: Schema, b: Uint8Array) => RecordData` | reads the fields back; bytes fields are copies | `Error` `<Schema>: expected <n> bytes, got <m>` |

Types: `FieldKind = "int" | "bytes"`; `Field { name: string; size: number; kind: FieldKind }`; `Schema { type: number; name: string; fields: readonly Field[]; size: number }`; `RecordValue = bigint | Uint8Array`; `RecordData = Readonly<Record<string, RecordValue>>`.

Game records, `src/records.ts`. A field's number is its width in bytes; fields marked "bytes" are byte strings, the rest ints.

| Export | Value |
|---|---|
| `SHEET`, `STATE`, `ROLL` | `0x48`, `0x49`, `0x4a`: the packet types of the three schemas |
| `Sheet` | 122 bytes: `serial` 8, `ownerKey` 32 bytes, `ownerProgram` 32 bytes, `genome` 32 bytes, `sire` 8, `dam` 8, `generation` 2 |
| `State` | 111 bytes: `serial` 8, `xp` 4, `energyAt` 4, `fertileAt` 4, `breedsLeft` 1, `seq` 4, `epoch` 2, `sessionNonce` 4, `mode` 1, `modeRound` 8, `sessionModule` 32 bytes, `sessionId` 12 bytes, `partner` 8, `valueFloor` 8, `sessionFlags` 1, `sessionStart` 4, `sessionExpiry` 4, `sessionEnergy` 2 |
| `Roll` | 96 bytes: `serial` 8, `stage` 1, `data` 87 bytes |
| `Mode` | `{ IDLE: 0n, EGG: 1n, SESSION: 2n }`, the values of `State.mode` |
| `MAX_RECORDS` | `4`: how many heroes' records one transaction carries. A constant only; nothing in the package enforces it |
| `schemas` | `{ Sheet, State, Roll }` |

## Tests

From the repository root:

```sh
pnpm --filter @arkade/packet-state test
```

9 tests: the three widths (122, 111 and 96 bytes) and packet types; round trips of all three records, with `serial` little-endian and `stage` at offset 8; `decode` copying bytes out of a `Buffer`; and the refusal of an overflowing int, a bytes field of the wrong length, input of the wrong total length, and a schema with a duplicate field name.

## Limits

- Ints are unsigned, at most 2^(8 × size) − 1, and must be `bigint`. In Arkade Script, read such a field with `bytes2uint`. `int2bytes(v, n)` writes the same bytes only while v < 2^(8n − 1), and fails the spend above that.
- No framing: no type byte, length or count is written. The caller concatenates several records of one schema, and `decode` reads exactly one record.
- `Sheet`, `State` and `Roll` are this game's layouts; another project defines its own with `schema`.
