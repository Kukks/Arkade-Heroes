import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReceiveState } from "./WalletReceive.tsx";

const arkadeAddress = "tark1direct";
const assigned = "assigned@example.test";

async function receive(state?: ReceiveState, preferred?: { address: string; keyTail: string }, invoice?: ReactNode) {
  const { WalletReceive } = await import("./WalletReceive.tsx");
  return renderToStaticMarkup(createElement(WalletReceive, { state, arkadeAddress, onRetry: () => {}, preferred, invoice }));
}

test("the assigned address is the only address on the default Lightning rail", async () => {
  const html = await receive({ kind: "ready", address: assigned });
  assert.match(html, /aria-pressed="false">Arkade.*aria-pressed="true">Lightning/);
  assert.match(html, /data-testid="receive-address">assigned@example\.test.*aria-label="Copy Lightning address"/);
  assert.doesNotMatch(html, /tark1direct/);
});

test("a failed claim shows Retry and the Arkade rail remains available", async () => {
  const html = await receive({ kind: "failed", error: "Could not get your Lightning address" });
  assert.match(html, /aria-pressed="false">Arkade.*role="alert".*Could not get your Lightning address.*>Retry</);
  assert.doesNotMatch(html, /data-testid="receive-address"/);
});

test("without a directory or invoice support the Arkade address appears by itself", async () => {
  const html = await receive();
  assert.match(html, /Your Arkade address.*data-testid="address">tark1direct.*aria-label="Copy address"/);
  assert.doesNotMatch(html, /data-testid="receive-address"|Lightning|Retry/);
});

test("invoice-only Lightning starts on Arkade", async () => {
  const html = await receive(undefined, undefined, "Invoice fixture");
  assert.match(html, /aria-pressed="true">Arkade.*aria-pressed="false">Lightning.*data-testid="address">tark1direct/);
  assert.doesNotMatch(html, /Invoice fixture/);
});

test("a chosen name becomes the displayed address and shows its key tail", async () => {
  const html = await receive({ kind: "ready", address: assigned }, {
    address: "alice@example.test", keyTail: "…01234567",
  });
  assert.match(html, /data-testid="receive-address"><span data-testid="handle">alice@example\.test<\/span>.*data-testid="key-tail">…01234567/);
  assert.doesNotMatch(html, /assigned@example\.test/);
});
