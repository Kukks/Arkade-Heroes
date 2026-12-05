# @arkade/keeper

Completes Arkade transactions that an indexer still lists as pending. `pending` asks the indexer for the pending coins (VTXOs) of an asset or of a set of scripts, each with the id of the Arkade transaction that spends it. `finish` fetches that transaction and its checkpoint transactions from the indexer, checks their ids, and passes the checkpoints to the operator's `finalizeTx`. `Grace` and `every` schedule the work. TypeScript, built on `@arkade-os/sdk` (for decoding PSBTs) and `@scure/base`.

## Use it

In another package of this workspace, add `"@arkade/keeper": "workspace:*"` to its `dependencies` and run `pnpm i`, as `apps/heroes` does. The package is private and exports its TypeScript source (`src/index.ts`), so run it through a TypeScript-aware tool such as `tsx` or Vite.

```ts
import { Grace, every, finish, pending, type Finalizer, type Query } from "@arkade/keeper";

export function keep(indexerUrl: string, operator: Finalizer, query: Query): () => Promise<void> {
  const grace = new Grace();
  return every(5_000, async () => {
    const coins = await pending(indexerUrl, query);
    for (const arkTxid of grace.due(coins.map((coin) => coin.arkTxid))) {
      const result = await finish(operator, indexerUrl, arkTxid);
      if (!result.ok) grace.refused(arkTxid);
    }
  });
}
```

`keep` polls every 5 seconds and returns a function that stops the loop and resolves once the run in flight has ended. A transaction goes to `finish` at the first poll after it has been listed for 3 seconds, and again at the first poll 30 seconds after a refusal (the `Grace` defaults). With the SDK, `operator` can be `new RestOperatorProvider(url)`: its `finalizeTx(arkTxid, finalCheckpointTxs)` has the shape `Finalizer` asks for. `apps/heroes` passes the operator's URL as `indexerUrl` as well.

## API

| Export | Signature | What it does | Refuses or throws |
|---|---|---|---|
| `pending` | `(indexerUrl: string, query: Query, opts?: { readonly timeoutMs?: number; readonly includeScript?: boolean }) => Promise<Pending[]>` | GETs `<indexerUrl>/v1/indexer/vtxos?assetIds=<assetId>` (or `?scripts=<s>&scripts=<s>...`) `&pendingOnly=true&page.size=500&page.index=<i>`, each value URL-encoded, from page 1 while `page.current < page.total`, each next request at `page.next` (the following index when the answer has none), and returns `outpoint.txid`, `outpoint.vout` and `arkTxid` of each row, and its `script` in lower case when `includeScript` is set and the row carries hex. An empty `scripts` list returns `[]` without a request | rejects on a non-2xx answer (`GET <url> -> <status>: <body>`), a body that is not JSON, a request past `timeoutMs` (10 000 by default; a `TimeoutError`), a `page.next` not past the page asked (`pending: the indexer's page cursor does not advance from <i>`), or a listing that has not ended after 1 000 pages (`pending: did not end after 1000 pages`). Skips a row with no `arkTxid`, a `txid` that is not 64 hex characters, or a `vout` that is not a non-negative integer |
| `finish` | `(operator: Finalizer, indexerUrl: string, arkTxid: string, opts?: { readonly timeoutMs?: number }) => Promise<Finished>` | GETs `<indexerUrl>/v1/indexer/virtualTx/<arkTxid>` and decodes the first PSBT of `txs`; GETs the transaction each of its inputs spends (its checkpoint) the same way; then calls `operator.finalizeTx(arkTxid, checkpoints)` with the checkpoint PSBTs in input order | never rejects. Resolves `{ ok: false, reason }` when a request fails or passes its deadline, a transaction is not served (`virtualTx <txid>: not served`), a served transaction has another id (`the indexer served <id> for <arkTxid>`, or `... for checkpoint <id>`), or `finalizeTx` rejects or passes `timeoutMs` |
| `Grace` | `new Grace(graceMs = 3_000, retryMs = 30_000, now = () => Date.now())` | `due(arkTxids: Iterable<string>): string[]` returns the ids it has seen for at least `graceMs` and, once refused, not within `retryMs` of the refusal; `refused(arkTxid: string): void` records a refusal | `due` forgets every id it is not given |
| `every` | `(ms: number, fn: () => Promise<void>, log?: (e: unknown) => void) => () => Promise<void>` | runs `fn` now and `ms` after each run settles; a failure goes to `log` (`console.error` by default) and the loop goes on, even when `log` throws. The returned stop prevents further runs and resolves when the run in flight settles | |

Types:

- `Pending { txid: string; vout: number; arkTxid: string; script?: string }`
- `Query = { assetId: string } | { scripts: readonly string[] }`
- `Finalizer { finalizeTx(arkTxid: string, checkpoints: string[]): Promise<void> }`
- `Finished = { arkTxid: string; ok: true } | { arkTxid: string; ok: false; reason: string }`

## Tests

From the repository root:

```sh
pnpm --filter @arkade/keeper test
```

16 tests, with the global `fetch` stubbed (no network). They cover paging and row filtering in `pending`, its scripts query, an empty scripts list, query values that reach the indexer as given, and paging that follows `page.next` and rejects after 1 000 pages or at a cursor that does not advance; `finish` sending the served checkpoints in input order; refusing a served transaction whose id does not match; operator refusals and transactions that are not served, both returned as results; `Grace` timing and forgetting; `every` never overlapping runs and carrying on after failures; and the request deadlines, 10 000 ms by default.

## Limits

- It signs nothing: it forwards the checkpoint PSBTs exactly as the indexer serves them, and treats every input of the Arkade transaction as spending a checkpoint transaction.
- It uses the global `fetch`; there is no option to pass another.
- `pending` reads at most 1 000 pages of 500 rows, 500 000 coins, per call; a longer listing rejects.
- `Grace` keeps its state in memory and forgets an id, its refusal included, as soon as a `due` call leaves it out: pass the complete pending list on every call.
- Past `timeoutMs`, `finalizeTx` is no longer awaited but is not cancelled, since `Finalizer` takes no abort signal.
