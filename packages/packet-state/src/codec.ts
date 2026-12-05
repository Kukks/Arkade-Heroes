export type FieldKind = "int" | "bytes";
export interface Field {
  readonly name: string;
  readonly size: number;
  readonly kind: FieldKind;
}
export interface Schema {
  readonly type: number;
  readonly name: string;
  readonly fields: readonly Field[];
  readonly size: number;
}
export type RecordValue = bigint | Uint8Array;
export type RecordData = Readonly<Record<string, RecordValue>>;

const int = (name: string, size: number): Field => ({ name, size, kind: "int" });
const bytes = (name: string, size: number): Field => ({ name, size, kind: "bytes" });

export function schema(type: number, name: string, fields: readonly Field[]): Schema {
  const dup = fields.find((f, i) => fields.findIndex((g) => g.name === f.name) !== i);
  if (dup) throw new Error(`${name}: duplicate field ${dup.name}`);
  const size = fields.reduce((n, f) => n + f.size, 0);
  return { type, name, fields, size };
}

function leEncode(v: bigint, size: number): Uint8Array {
  if (v < 0n) throw new RangeError(`negative int ${v}`);
  if (v >= 1n << BigInt(8 * size)) throw new RangeError(`int ${v} overflows ${size} bytes`);
  const b = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    b[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return b;
}

function leDecode(b: Uint8Array): bigint {
  let v = 0n;
  for (let i = b.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[i]!);
  return v;
}

export function encode(s: Schema, rec: RecordData): Uint8Array {
  const out = new Uint8Array(s.size);
  let off = 0;
  for (const f of s.fields) {
    const v = rec[f.name];
    if (v === undefined) throw new Error(`${s.name}: missing field ${f.name}`);
    if (f.kind === "int") {
      if (typeof v !== "bigint") throw new TypeError(`${s.name}.${f.name} must be bigint`);
      out.set(leEncode(v, f.size), off);
    } else {
      if (!(v instanceof Uint8Array) || v.length !== f.size)
        throw new TypeError(`${s.name}.${f.name} must be ${f.size} bytes`);
      out.set(v, off);
    }
    off += f.size;
  }
  return out;
}

export function decode(s: Schema, b: Uint8Array): RecordData {
  if (b.length !== s.size) throw new Error(`${s.name}: expected ${s.size} bytes, got ${b.length}`);
  const rec: Record<string, RecordValue> = {};
  let off = 0;
  for (const f of s.fields) {
    const slice = b.subarray(off, off + f.size);
    rec[f.name] = f.kind === "int" ? leDecode(slice) : new Uint8Array(slice);
    off += f.size;
  }
  return rec;
}

export const Fields = { int, bytes };
