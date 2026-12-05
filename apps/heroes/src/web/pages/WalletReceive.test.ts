import assert from "node:assert/strict";
import { test } from "node:test";
import { Children, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReceiveState } from "./WalletReceive.tsx";

const arkadeAddress = "tark1direct";
const assigned = "assigned@example.test";

async function receive(state?: ReceiveState, onRetry = () => {}, preferred?: { address: string; keyTail: string }) {
  const { WalletReceive } = await import("./WalletReceive.tsx");
  return WalletReceive({ state, arkadeAddress, onRetry, preferred });
}

function retryClick(tree: ReactNode): (() => void) | undefined {
  for (const child of Children.toArray(tree)) {
    if (!isValidElement<{ children?: ReactNode; onClick?: () => void }>(child)) continue;
    if (child.type === "button" && child.props.children === "Retry") return child.props.onClick;
    const click = retryClick(child.props.children);
    if (click) return click;
  }
}

test("the assigned address appears above the Arkade address with its rails and copy control", async () => {
  const html = renderToStaticMarkup(await receive({ kind: "ready", address: assigned }));
  assert.match(html, /data-testid="receive-address">assigned@example\.test.*aria-label="Copy Lightning address".*sats over Lightning or Arkade, and heroes.*data-testid="address">tark1direct/);
});

test("a failed claim leaves the Arkade address visible and Retry requests the address again", async (t) => {
  const retry = t.mock.fn();
  const tree = await receive({ kind: "failed", error: "Could not get your Lightning address" }, retry);
  const html = renderToStaticMarkup(tree);
  assert.match(html, /role="alert".*Could not get your Lightning address.*>Retry<.*data-testid="address">tark1direct/);
  assert.doesNotMatch(html, /data-testid="receive-address"/);
  const click = retryClick(tree);
  assert.ok(click);
  click();
  assert.equal(retry.mock.callCount(), 1);
});

test("without VITE_LNURL the Arkade address appears by itself", async () => {
  const html = renderToStaticMarkup(await receive());
  assert.match(html, /Your Arkade address.*data-testid="address">tark1direct.*aria-label="Copy address"/);
  assert.doesNotMatch(html, /data-testid="receive-address"|Lightning|Retry/);
});

test("a chosen name becomes the displayed address and shows its key tail", async () => {
  const html = renderToStaticMarkup(await receive({ kind: "ready", address: assigned }, undefined, {
    address: "alice@example.test", keyTail: "…01234567",
  }));
  assert.match(html, /data-testid="receive-address"><span data-testid="handle">alice@example\.test<\/span>.*data-testid="key-tail">…01234567/);
  assert.doesNotMatch(html, /assigned@example\.test/);
});
