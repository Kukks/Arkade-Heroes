import { ArkAddress } from "@arkade-os/sdk";
import { bech32 } from "@scure/base";
import { isHandle } from "../wallet.ts";

type WalletDestination =
  | { kind: "arkade" | "handle" | "invoice"; value: string }
  | { kind: "empty" }
  | { kind: "invalid"; error: string };

export function walletDestination(input: string, lightning: boolean): WalletDestination {
  const value = input.trim();
  if (!value) return { kind: "empty" };

  if (!/^lightning:/i.test(value) && isHandle(value)) return { kind: "handle", value };
  const invoice = value.replace(/^lightning:/i, "");
  if (invoice !== value || /^ln(?:bc|tb)/i.test(invoice)) {
    const decoded = bech32.decodeUnsafe(invoice, false);
    const hrp = /^ln(?:bcrt|bc|tbs|tb)([0-9]+[munp]?)?$/.exec(decoded?.prefix ?? "");
    if (hrp) {
      if (!lightning) return { kind: "invalid", error: "Lightning invoice payments are unavailable in this world." };
      if (!hrp[1]) return { kind: "invalid", error: "Ask for a Lightning invoice with an amount." };
      return { kind: "invoice", value: invoice };
    }
    return { kind: "invalid", error: "Check that you copied the whole Lightning invoice." };
  }

  try {
    ArkAddress.decode(value);
    return { kind: "arkade", value };
  } catch {
    return { kind: "invalid", error: "Enter an Arkade address, a hero handle, or a Lightning invoice." };
  }
}
