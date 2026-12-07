import assert from "node:assert/strict";
import { test } from "node:test";
import { ArkAddress } from "@arkade-os/sdk";
import { bech32 } from "@scure/base";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { walletDestination } from "./wallet-destination.ts";
import { WalletSendForm } from "./WalletSend.tsx";

const address = new ArkAddress(new Uint8Array(32).fill(2), new Uint8Array(32).fill(3), "tark").encode();
const invoice = bech32.encode("lnbcrt30u", Array(111).fill(0), false);
const amountless = bech32.encode("lnbcrt", Array(111).fill(0), false);
const handle = "lnbcraft@example.test";

test("routes a complete Arkade address, handle, or fixed invoice", () => {
  assert.deepEqual(walletDestination(` ${address} `, true), { kind: "arkade", value: address });
  assert.deepEqual(walletDestination(handle, true), { kind: "handle", value: handle });
  assert.deepEqual(walletDestination(invoice, true), { kind: "invoice", value: invoice });
  assert.deepEqual(walletDestination(` LIGHTNING:${invoice} `, true), { kind: "invoice", value: invoice });
});

test("rejects unavailable, amountless, or malformed invoices before quoting", () => {
  assert.deepEqual(walletDestination(invoice, false), { kind: "invalid", error: "Lightning invoice payments are unavailable in this world." });
  assert.deepEqual(walletDestination(amountless, true), { kind: "invalid", error: "Ask for a Lightning invoice with an amount." });
  assert.equal(walletDestination(invoice.slice(0, -1), true).kind, "invalid");
  assert.equal(walletDestination(`lightning:${handle}`, true).kind, "invalid");
});

test("one destination field reveals the amount only for Arkade sends", () => {
  const form = (destination: string) => renderToStaticMarkup(createElement(WalletSendForm, {
    destination, amount: "", lightning: true, onDestination: () => {}, onAmount: () => {}, onSubmit: () => {},
  }));
  assert.match(form(address), /Destination.*Amount in sats/);
  assert.match(form(handle), /Destination.*Amount in sats/);
  assert.match(form(invoice), /Destination.*Review payment/);
  for (const value of ["", "bad address", invoice, amountless]) {
    assert.doesNotMatch(form(value), /Amount in sats/);
    assert.equal(form(value).match(/<input/g)?.length, 1);
  }
});
