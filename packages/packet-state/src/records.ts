import { schema, Fields as F } from "./codec.ts";

// Packet types carrying hero state. A script reads at most 520 bytes of a packet,
// which is four sheets, so one transaction carries up to four heroes' records.
export const SHEET = 0x48;
export const STATE = 0x49;
export const ROLL = 0x4a;
export const MAX_RECORDS = 4;

// Sheet — who the hero is. Changes only on a change of owner and under absorb.
export const Sheet = schema(SHEET, "Sheet", [
  F.int("serial", 8),
  F.bytes("ownerKey", 32),
  F.bytes("ownerProgram", 32),
  F.bytes("genome", 32),
  F.int("sire", 8),
  F.int("dam", 8),
  F.int("generation", 2),
]);

// State — what the hero is doing.
export const State = schema(STATE, "State", [
  F.int("serial", 8),
  F.int("xp", 4),
  F.int("energyAt", 4),
  F.int("fertileAt", 4),
  F.int("breedsLeft", 1),
  F.int("seq", 4),
  F.int("epoch", 2),
  F.int("sessionNonce", 4),
  F.int("mode", 1),
  F.int("modeRound", 8),
  F.bytes("sessionModule", 32),
  F.bytes("sessionId", 12),
  F.int("partner", 8),
  F.int("valueFloor", 8),
  F.int("sessionFlags", 1),
  F.int("sessionStart", 4),
  F.int("sessionExpiry", 4),
  F.int("sessionEnergy", 2),
]);

// Roll — data a pending roll needs. The stage sits at offset 8, after the serial; stage 0 is the kernel's own.
export const Roll = schema(ROLL, "Roll", [
  F.int("serial", 8),
  F.int("stage", 1),
  F.bytes("data", 87),
]);

export const Mode = { IDLE: 0n, EGG: 1n, SESSION: 2n } as const;

export const schemas = { Sheet, State, Roll } as const;
