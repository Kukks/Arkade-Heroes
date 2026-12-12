# Arkade Heroes: the game app

`apps/heroes` is the game: the Arkade Script contracts that hold heroes and settle their fights, a TypeScript layer that turns each game action into an Arkade transaction, a coordination server that takes the steps a player need not stay online for, and the React page a player plays in. Set up the toolchain as the [root README](../../README.md) describes. Commands below run from the repository root unless they say otherwise.

See the [UI design guide](DESIGN.md) for the visual system, activity patterns, and interactive review.

## Layers

| Layer | What lives there | Imports |
| --- | --- | --- |
| `src/engine` | The rules as pure functions: genomes and traits, breeding, fights, and how duels and death matches resolve. | no other layer |
| `src/world` | The game on Arkade: opens a world from its manifest and the committed contract artifacts, reads heroes from the operator's indexer, and builds, signs and submits every Arkade transaction the game makes. | `engine` |
| `src/server` | The coordination server: an HTTP API over a SQLite database, and a loop that summons paid offers, sells listed heroes to paid bids, hatches eggs, steps sessions, watches item offers and renews the world's coins. | `world`, `engine` |
| `src/web` | The page, in React: keeps the player's wallet in the browser, and talks to the operator directly and to the coordination server when one answers. | `world`, `engine` |

The app also uses four workspace packages from `packages/`: `@arkade/beacon` (drand rounds, relays and signature checks), `@arkade/packet-state` (the sheet, state and roll records), `@arkade/signed-actions` (the digests a hero's owner signs) and `@arkade/keeper` (finding and completing Arkade transactions the operator accepted).

## Contracts

The Arkade Script sources are in `contracts/`:

- `contracts/kernel`: the world's own coins.
- `contracts/modules`: what a hero can enter (hunts, duels and death matches), the Forge, which sells items for TROPHY, and the item offer, a player's standing offer to trade items.
- `contracts/lib`: `fight.ark`, `gear.ark` and `genetics.ark`, libraries the contracts import, beside `auth.ark` from `packages/signed-actions/contracts` and `drand.ark` from `packages/beacon/contracts`.

| Contract | Source | Its coins |
| --- | --- | --- |
| `Hero` | `kernel/hero.ark` | One per hero: HERO units equal to the hero's serial, its sheet, state and roll records, a purse of sats, and a bag of up to six kinds of other assets. |
| `MintLane` | `kernel/mint_lane.ark` | One per lane: a HERO_CTRL unit and the lane's SEQ and GEN0 counters. It mints every egg, for an offer or after a breeding, and pays the lane's price, or its breeding price, to the treasury. A lane may also name one source world, and `immigrate` mints the hero retiring from it; a lane with no source names none. |
| `GenesisVault` | `kernel/genesis_vault.ark` | One per lane at genesis: that lane's HERO_CTRL, SEQ and GEN0, until the publisher binds the coin to the lane's script. |
| `Offer` | `kernel/offer.ark` | A funder's sats, spendable only on an egg minted in the same transaction and owned by the funder; the funder can cancel. |
| `Fund` | `kernel/fund.ark` | A funder's sats and the units of at most one asset, spendable only into a hero the funder owns; the funder can cancel. |
| `BuyOffer` | `kernel/buy_offer.ark` | A buyer's bid: sats for one hero at no more than a set price until a set time, spendable only beside that hero into a sheet naming the buyer, with the rest back to the buyer and no units to the seller; the buyer can cancel. |
| `Wilds` | `modules/wilds.ark` | Stock coins of sats and TROPHY: each hunt spends one beside the hero and pays a win's TROPHY to the hero's owner. |
| `Duel` | `modules/duel.ark` | Per-version pool coins, 330 sats each by default. `reveal` sets the fight seed, and each `run` advances four rounds. The run settles when the fight is decided or reaches the constructor's `roundCap`, paying the stake to the winner. |
| `DeathMatch` | `modules/death_match.ark` | Pool coins like the Duel's, for a duel whose owners both signed death: the loser of a decided fight is buried. |
| `Forge` | `modules/forge.ark` | Two per world that sells gear, each holding one GEAR_CTRL unit: a forge spends one beside the buyer's coins, mints one item of the kind asked for and burns that kind's price in TROPHY. |
| `ItemOffer` | `modules/item_offer.ark` | One per standing offer, holding exactly the units of one asset it gives (an ask) or sats alone (a bid): before `notAfter`, `fill` spends it beside exactly one other input and pays its maker at least the sats and exactly the units it wants at the output of its own index, and its maker can cancel at any time. |

`Hero.renew` and `Hero.keep` are batch renewal spend paths for a hero outside a session. Both require the renewal window to have opened and preserve the script, full value, all assets, sheet and state at the paired output. A proof that registers a base-layer output is refused. `renew` takes the owner's transaction signature and preserves the hero's roll record if present. `keep` checks signed consent against the key in the sheet. Act code 21 binds the world ID, hero serial, current epoch and consent deadline. The consent remains valid as the sequence advances and ends at the deadline or when a bump, transfer or sale advances the epoch. `keep` refuses an input carrying that hero's stage-0 roll and requires the renewed output to omit that hero's roll. A hunt outcome can still be read from its original transaction.

The publisher signs `MintLane.renew`, which registers a batch with virtual outputs only. It has no renewal window, so a lane the operator has swept renews at once. The paired output must keep the script, every sat, and the same HERO_CTRL, SEQ and GEN0 units.

```mermaid
flowchart LR
  vault["Genesis vault with control and counters"] --> bind["Publisher signs bind"] --> lane["MintLane control coin"]
  lane --> renew["Publisher signs renew"] --> next["Paired output with identical script, sats and assets"]
  direct["Direct payment to the same script"] --> other["Separate coin without the lane control unit"]
  renew --> refused["Rejected if any value or unit moves away, or the batch offboards"]
```

Coin life rules the contracts enforce:

- A session lasts at most `MAX_SESSION`, 21,600 seconds. A hero enters one only while its coin outlives the session's deadline by `MAX_SESSION` plus the world's renewal window, and a hero can renew only inside that window, so on an operator whose coins live about a day a hero can enter sessions only in part of each coin's life.
- `Fund.deposit` refuses a Fund coin within `FUND_FLOOR`, 7,200 seconds, of its expiry; `breed` and `mate` refuse a parent whose coin is inside its renewal window.
- `attest` takes exactly the hero and the reader coin, and its signature names the reader's outpoint (`readerOutpoint`); a plain `retire` spends the hero alone.
- `Hero.act` code 10, `BUY`, sells an idle hero on its owner's signed listing of serial, epoch, price and expiry to the `BuyOffer` at input 1, paying the price to the seller's program and moving the epoch on, so a bump, transfer or sale ends every listing; `BuyOffer.buy` refuses a bid coin within `BID_FLOOR`, 7,200 seconds, of its expiry, and the world layer's `buy` refuses one inside the hero's renewal window.

A hero leaves its world through `retire`, which takes the whole value of its coin to the payout program its owner signed and burns its HERO units. Either it exits alone — one input, and no sheet, state or roll written under its serial — or the owner's signature names a `destination`, a script hash the input at `destinationIndex` must run, and the records are that input's to pin. That input may be the hero's own: a hero naming its own `retire` is accepted, and its sheet leaves on a coin no contract reads (`M18` in `test/vm/attest_retire_test.go`).

`MintLane.immigrate` is that destination in a second world, built from the four values a lane commits to its one source: `srcHero`, `srcRetire`, `srcFloor` and `srcCeil`. The lane leads and the retiring hero follows at input 1. The lane checks that the hero's input runs the `Hero.retire` of `srcRetire`, that its units are of `srcHero` and within `[srcFloor, srcCeil]`, that its bag is empty, that the sheet and state at `slot` are its own, that it is idle, and that its sats are at most `CARRIER + PURSE_CAP` — 330 plus 1,000,000, the same cap `hero.ark` holds a purse to. It then mints that one serial, whole, at this world's Hero address for it, with the arriving purse; burns the source's units; leaves its own HERO_CTRL, SEQ and GEN0 where they were, so an arrival spends no part of the lane's supply; writes the sheet with the owner's payout program in this world, under a card the sheet's own key signed over this world's id; writes `left(state, 27)` and 84 zero bytes, so serial, xp, energy, fertility, breeds left, seq and epoch carry while the session fields clear; and refuses a roll. A lane with no source has an empty serial range and `srcRetire` of 32 zero bytes, so it refuses every `immigrate`: `test/vm/lane_test.go`'s `runImmigrate` table holds the accepted move, a no-source lane led against an Arkade input and against a plain one, and a refusal at each of the function's own checks. A stranger's asset on the immigrant's output, carried in on the lane (`I42`) or issued in the move (`I44`), is refused at "its serial and nothing else".

The world layer checks the entry rule before anything is signed: `checkEntryLife` throws `RenewFirst` ("Renew this hero first") from `enterHunt`, the duel and death-match orders and their acceptances, and `kernel.ts` mirrors the contracts' bound as `beforeRenewal`.

`test/contracts` holds three keyless stand-ins that tests spend beside a hero: `Immigrate` (a migration target for a retiring hero, which, given a serial, pins the three records such a destination writes), `Reader` (a reader a hero attests to) and `Rigged` (a session module).

### How long a module coin lives

Every output of an Arkade transaction expires with the earliest of its inputs, so a session step leaves the heroes and the stock or pool coin it spends at the shorter of their lives. Three rules keep that from cutting a session short:

- `Hero` lets a hero enter only a session whose deadline plus `MAX_SESSION` (21,600 s) plus the renewal window its coin outlives.
- Each `Wilds`, `Duel` and `DeathMatch` step requires its own coin to outlive the session's deadline by the renewal window, refusing with "stock outlives the session" or "session ends before the renewal window".
- A `Duel` or `DeathMatch` reveal, and each run that continues the fight, writes the heroes' life to packet 75 (`BOUND`, 4 bytes little-endian): the deadline plus `MAX_SESSION` plus the renewal window, cut to the pool coin's expiry at each step ("bound carried"). Every later step of the session reads it from both heroes' inputs and, once the clock is within `MAX_SESSION` plus the renewal window of that life, refuses a pool coin that outlives it ("pool coin left long enough").

A module reads only its own coin's expiry, so packet 75 is how a step learns the heroes' life. With it, a step accepted at time t leaves its pool coin either as long as it was or longer than t + `MAX_SESSION` + the renewal window, which still serves every session under way at t, since each ends by t + `MAX_SESSION` (`DL2`, `PD2`, `PD9`, `WL2` in `test/vm/pool_life_test.go`). A session on a short pool coin cannot carry that life into a fresh pool coin through its heroes (`DL4`, `PD6`), and a session can always lead with its own pool continuation, which expires with its heroes, until its deadline (`PD11`). `test/e2e/pool-life.e2e.ts` drives a duel and a death match on a pool coin older than their heroes, so the reveal and each continuing run carry that coin's own expiry and every step keeps it. A hunt is a single step from its entry, so stock coins carry no packet.

`usableDuelCoin` takes the heroes' life (`lifeOf`) and the latest time the step may be checked, and past the reveal picks only a coin the rule accepts, the longest-lived first; `usableStock` takes stock that outlives the hunt by the renewal window and keeps its 330-sat carrier, paying a second one on a win. While a duel or death match past its reveal has a life short of its deadline plus `MAX_SESSION` plus the renewal window, the coordination server does not renew the pool coins expiring between its deadline plus the renewal window and that life (`needs` in `src/world/sessions.ts`): a renewal would lengthen them past the life that session can lead with. Nor does it renew a pool coin created later than a minute before its last complete read of the hero coins, which may not show the step that made it. On a tick whose keep phase could not read every session, because a session's evaluation failed or because the scan left a hero coin unread, which may be a session's, it renews no pool coin at all: the needs it would pass over are not known. A hero coin that stays unreadable holds every pool coin back until a scan reads it, which the round says once in a `pools` line.

A pool coin that cannot serve the longest duel is already inside its renewal window: `poolWindow` is at least the renewal window plus `MAX_DUEL`, and `planManifest` adds an hour for the coordination server to renew in (68,400 s at a renewal window of 43,200 s); the stock window is at least the renewal window plus two hunts (50,400 s). The server renews the shortest-lived due coins first, though a coin from a batch it made within the hour waits out that hour (`RENEWED_SKIP`). On an operator whose coins live 86,016 s, a pool coin renews every 17,616 s and a stock coin every 35,616 s, about 1.1 renewals an hour for a development world's four pool coins, two stock coins and one lane coin; on coins that live 30 days, each coin renews about once in 29 days.

### Artifacts

[`contracts/build.mjs`](contracts/build.mjs) compiles each `.ark` in `contracts/kernel` and `contracts/modules` to `contracts/artifacts/<name>.json`, and each in `test/contracts` to `test/artifacts/<name>.json`. It drops the compiler's `updatedAt` stamp, so rebuilding an unchanged source gives the same bytes. The world layer and the page use the committed artifacts, so a contract change takes effect only once they are rebuilt:

```sh
pnpm artifacts          # compile and rewrite every artifact
pnpm artifacts:check    # compile and fail, one DRIFT line per file, on any difference from the committed artifacts
```

Both run the compiler that `ARKADEC` names, or `arkadec` on the `PATH`. CI builds `arkadec` at the commit pinned as `ARKADEC_REV` in [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml), the compiler the committed artifacts come from; another compiler revision can produce other artifacts, and so other addresses. Inside the app the same scripts are `pnpm --filter @heroes/app artifacts` and `artifacts:check`.

The module artifacts embed `contracts/lib/fight.ark`. Keep it and `src/engine/fight.ts` in step so predictions match the rules of the artifacts this build serves. Use `pnpm artifacts:check` and `pnpm fixture:check` to check the generated files.

### The manifest

The manifest identifies the world by its `genesis` and describes its operator, lanes, and [module list](#the-module-list). `planManifest` lists `wilds.1`, `duel.1`, and `deathMatch.1` with their initial pool plans, and `createWorld` funds those plans. The manifest requires `duel.roundCap`, which `planManifest` sets to 20 for `duel.1`. Each duel version's cap is a positive multiple of four through 20, so it ends on a run boundary and fits in a fight link.

### Moving a hero between worlds

A lane plan can set an explicit `id` and name a source world's manifest as `source`. The id sets the lane's native serial range; genesis still places the vaults in lane-plan order, and `instantiate` refuses two lanes with one id. `planManifest` writes the lane's `source` as the four values its script commits to, which `sourceOf(world)` reads from the source: its HERO asset id (`hero`), its `Hero.retire` script hash (`retireHash`), and the inclusive bounds `floor` and `ceil`, which cover every lane of the source and every range the source's own lanes admit. The manifest's `sources` array embeds the manifests those lanes name, for reading only. `openWorld` opens each embedded manifest with the same Arkade client and checks it as it checks its own, and the opened sources are `world.sources`. It refuses a lane whose source has no embedded manifest or whose embedded manifest does not reproduce its four values, an embedded manifest no lane names or listed twice, and one that names another operator.

Audit check 8 runs checks 1 to 4 of each source against its own manifest, and requires the source's HERO asset id, world id and serial range to be disjoint from this world's and from every other source's; a source's own sources are checked the same way. `auditFixed` runs it at start with checks 1, 2, 3, 5 and 6.

Open the receiving world's page with the wallet that owns the hero. **Move a hero here** on the roster lists that wallet's heroes from each embedded source. The panel gives the reason when a hero must hatch, finish a session, empty its bag, meet the purse limit or wait for a receiving lane. The retire signature names the receiving lane and the destination Hero program that receives the full coin value. The payout card signature authorizes the wallet's payout program in the receiving world. After the move the hero appears on the receiving roster with the same serial. Its source grave page says “Moved to another world.” The opener currently requires every embedded source to use the operator's live signer.

For a move under one operator, pass the same Arkade client as `Deps.client` when opening both worlds. The owner signs the source world's `retireDigest`, naming the receiving lane's `immigrate` hash and the same serial's Hero program in the destination world. The owner also signs a payout card for their program in the destination world. `immigrate` in `src/world/actions.ts` builds the two-input spend with the receiving lane first and the source hero second. It keeps the lane and its assets at output 0 and puts the hero's purse, same serial and carried records at output 1 under the destination's HERO asset. The source HERO units burn, and the receiving lane's SEQ and GEN0 stay the same.

`test/e2e/migration.e2e.ts` runs the move on the local operator between two worlds it creates: the immigrant keeps its serial and genome, carries `seq` and `epoch`, has its session fields cleared and then acts in the second world; the first world holds no hero, the lane's SEQ is unchanged, the second world passes its audit, and the move weighs 12,996 of the operator's `maxTxWeight` of 40,000. Before it, twelve altered moves are each refused at the input, file and line the test pins. In `test/vm/lane_test.go`, `I43` builds the retiring hero under another operator signer key: its address differs, its `retire` script does not, and the lane accepts it. That row proves the scripts; a move between two live operator keys has not been run.

`fateOf` reports `moved` for a hero whose last coin in a world was spent through its `retire` beside a `MintLane.immigrate` that names that world as its source and mints the same serial at output 1. A plain exit stays `retired`. The source world's server lists a moved hero among its graves, as it lists every serial that leaves its ledger. The Graveyard shows it under "Listed, but not dead" and `#/grave/<serial>` without a headstone, both as "Moved to another world."

### The module list

The manifest's optional `modules` list names each published version. Append a fresh `id` for each publication and keep the old entries for history. Only `status` may change after publication.

| Field | Holds |
| --- | --- |
| `id` | `<kind>.<n>`, such as `duel.2`, once in the list. |
| `kind` | `wilds`, `duel` or `deathMatch` for the modules this build knows; any name of letters and digits for one it does not. |
| `artifact` | The artifact's name in `contracts/artifacts`, without `.json`. |
| `codeHash` | That artifact's own `codeHash`. |
| `args` | The version's own constructor values, including `poolWindow` and `roundCap` for a Duel. The world supplies `heroAsset`, `worldId`, `beacon`, `beaconGenesis`, `beaconPeriod`, `renewWindow`, `publisher` and `gear` (`WORLD_WIDE`). |
| `script` | The module's output script: `5120` and its 32-byte program. |
| `pool` | The coins the publisher funds at that script: how many (`coins`), the `sats` of each and, for a stock, its `trophy` units. |
| `status` | `open`, `closing` or `closed`. |

`parseManifest` checks each entry's arguments against the bounds of the matching section, including the required `roundCap` for a Duel. It refuses an `id` or a `script` listed twice, a world-wide field in `args`, and a listed `wilds.1`, `duel.1` or `deathMatch.1` whose args differ from its section. The serializer sorts the argument keys so the served bytes stay canonical.

The `wilds`, `duel` and `deathMatch` sections supply the arguments for their `.1` entries. When a valid manifest omits `modules` or leaves out a `.1`, `instantiate` creates those entries from their sections and derives their scripts. `world.modules` holds each kind's `.1` followed by the other entries in manifest order. `moduleAt(world, program)` reads an entry by its program, and `world.wilds`, `world.duel` and `world.deathMatch` are aliases for each kind's first contract.

Each entry is in one of three states:

- **Derived.** The entry names an artifact this build has (`wilds`, `duel` or `death_match`). `instantiate` refuses the manifest unless the entry carries that artifact's `codeHash`, names the artifact's contract as its `kind`, and gives exactly the args the artifact takes besides the world-wide ones, each of its type, and unless every leaf of the artifact is a covenant function on the operator's key (`covenantOnly`). Then, after the lanes and the Forge, `openWorld` refuses it unless the recomputed script is the entry's `script`.
- **Listed with an unavailable artifact.** `moduleAt` returns the entry without a contract. For any session program this build cannot derive from the list, the page says "In a session" and gives it no module panel, prediction, replay link or auto-concession. `nextStep` leaves the session alone until its deadline passes or a hero's coin reaches its renewal window, then returns the heroes through `abort`.
- **Refused.** A kind's `.1` that this build cannot derive refuses the manifest in `instantiate`, since `world.wilds`, `world.duel` and `world.deathMatch` must exist.

### Sessions across versions

A signed arena order and its link carry the exact module program. After `duel.2` is listed, a valid `duel.1` order still fills under `duel.1`. At entry, the hero records the chosen program in `sessionModule`. The keeper selects stock and pool coins by entry. Every duel reveal and run uses a pool coin at that version's script as input 0 and recreates it at output 0. The coordination server renews each pool by its entry's window and checks session needs against that pool. `liveCheck` reports open entries with empty pools.

Select **Module version** when posting a duel or death match. The arena offers derived, open versions of the selected kind. The board and both signing sheets show the version ID and its rules. A duel's round cap governs predictions, concessions, and replays for the session. A hero can choose a different version for its next fight while keeping its serial and Hero output script in the same world.

Set an entry to `closing` to stop new posts while letting existing orders be accepted. Sessions continue stepping and the pool continues renewing. Once outstanding orders and sessions have finished, the publisher can set the entry to `closed` by hand. A closed entry receives no funding or renewals and remains in the list for history.

### Listing a version in an existing world

Prepare an entry file and a wallet with spendable funds for the pool. For example, a second duel in a world whose pool window is 68,400 seconds can use this entry:

```json
{
  "id": "duel.2",
  "kind": "duel",
  "artifact": "duel",
  "args": { "poolWindow": 68400, "roundCap": 4 },
  "pool": { "coins": 2, "sats": "330" },
  "status": "open"
}
```

1. Run `pnpm --filter @heroes/app list-module --manifest <manifest.json> --entry <entry.json> --esplora <url> --wallet-key <file>`. The tool derives `codeHash` and `script`, stages the extended manifest, and funds the new pool at that script. It replaces the manifest once the indexer shows the planned outputs and the original file still matches the bytes it read.
2. Restart the coordination server with the updated manifest. It opens the world and reads the bytes it serves as `/world.json` at startup.
3. Hash the updated manifest and rebuild any page pinned with `VITE_WORLD` using that digest. See [The page](#the-page) for the hash command.

In library code, `openWorld` can open another `World` from the extended manifest in the same process, as the module versions test does.

A manual status change also requires the restart and page rebuild. If an interrupted run leaves a `.listing` file beside the manifest, check that the process has exited before removing that file and running the command again. The tool counts matching spendable pool coins already visible at the new script when it retries.

### Gear

A world may sell gear: four kinds of item, bought with TROPHY at the Forge. The manifest's optional `gear` section names the gear genesis `txid`, which issues the control asset GEAR_CTRL as its group 0 (`ctrl`) and kind k as its group k; the four `kinds`, each a `name` and a `price` in whole TROPHY; and the Forge's `script`. `openWorld` refuses a `ctrl` that is not group 0 of `txid`, and recomputes the Forge from the world's TROPHY and the four prices, refusing a manifest whose `script` differs. The audit adds two checks: the gear genesis puts one GEAR_CTRL unit on each of the two Forge coins, issues one unit of each kind under it and nothing else; and every unspent GEAR_CTRL coin is a Forge coin holding one unit. A Forge coin that can no longer be spent or renewed is closed for forging, which the audit passes; `liveCheck` names it, as `txid:vout`, in `closedForge`.

`Forge.forge(kind)` takes the Forge coin at input 0, then one to seven of the buyer's coins, which consent by their own signatures, and makes two or three outputs before the extension: the Forge again at output 0 with its GEAR_CTRL unit and at least its sats, then whatever the buyer names. It mints exactly one unit of `kind`, burns exactly that kind's price in TROPHY and lets no other asset group change. No second coin at the Forge's script may be an input, and the Forge refuses to forge in the hour before its coin expires, which the publisher renews through `Forge.renew` as it renews a lane.

[`src/world/forge.ts`](src/world/forge.ts) builds the spend: `forgeSpec` and `buildForge` lay out a forge from a Forge coin and the buyer's coins, with the item, the buyer's sats and every unit not burned at output 1; `buildForge` also checks each buyer coin against the previous transaction attached to its input, refusing a coin that transaction does not hold the listed sats, script and units at; `signForge` signs the buyer's inputs with their identity, submits, checks the operator's answer and only then signs the buyer's checkpoints, and `forgeItem` finalizes what it returns; `MAX_GROUPS` is the asset-group cap the script enforces; `itemsOf` reads the catalog items a coin holds; `forgeCoins` lists the world's Forge coins and `renewForge` renews one. In `genesis.ts`, `issueGear` issues a catalog onto the Forge coins, `createWorld` does so when given `gear`, and `CATALOG` is the default catalog: Iron Blade, Oak Ward, Swift Boots and Lucky Charm for 6, 6, 4 and 9 TROPHY.

In the engine, `equip(block, kind)` in [`src/engine/fight.ts`](src/engine/fight.ts) returns the fighter block with the stat of `kind` raised: attack by 4% and defence by 8%, rounded down, and initiative and fortune by 2; any other kind changes nothing. [`src/engine/gear-vectors.json`](src/engine/gear-vectors.json) holds 91 `equip` vectors, each a block, a kind and the equipped block as 25-byte hex, for any implementation to check against. A unit test holds every kind, at levels 0, 10, 40 and 98, to beating the same hero unequipped more than half the time and at most 55% of the time, both seats averaged.

Items count in duels and death matches. Each hero declares at most one kind in the terms it signs: the challenger at byte 8 of its order's terms, after its band, and the acceptor at byte 0 of its acceptance terms; 0 declares none. `Duel` and `DeathMatch` take the gear genesis `txid` as their constructor field `gear`, zeros in a world without gear. A declared kind applies only while the declaring hero's own input holds at least one unit of it; another hero's unit, or a kind outside 1 to 4, changes nothing. `reveal` writes both heroes' equipped blocks, through `Gear.equip` in `contracts/lib/gear.ark`, into the stage-one records, so `run` and `bury` read them from there; `forfeit` and `reveal` rate the acceptor equipped against the challenger's band. The VM tables check `Gear.equip` against every vector in `gear-vectors.json`. A geared reveal, and a run that continues from equipped records, carry the heroes' life in packet 75 like any other (`DGL1` to `DGL4` and `MGL1` to `MGL4` in `test/vm/gear_test.go`); `DGB1` reveals the duel fixture's `gear.boots` session, which the challenger loses bare and wins once the acceptor's held Swift Boots apply.

In the world layer, `orderDuel`, `acceptDuel`, `orderDeathMatch` and `acceptDeathMatch` take an optional `item` and refuse, before anything is signed, a kind the hero's coin holds no unit of. `wielded` reads the kinds the modules will apply from the entry rolls and the heroes' coins, and `revealed` and the Death Match's `nextStep` take them; `reveal` takes the entry rolls. A posted order's text carries the item after the band, so it is 183 characters. `heldKind` is a declared kind while the hero's own coin holds a unit of it, and 0 otherwise.

The page lets a player declare an item, and predicts what the modules apply. The post form of either arena tab and the accept sheet each offer No item, the default, then each kind the hero's own coin holds, with its effect from `GEAR`; a hero that holds none is told to stash one from its bag, and a world without gear offers no choice. The sign sheet names the declared item and says it counts only while the hero still holds one when the fight is revealed, and a kind the hero no longer holds is refused before anything is signed (`ITEM_GONE`). Each board row names its order's declared item and rates the challenger with it while held, and the accept sheet's chance fights the challenger's held item against the acceptor's choice, changing with it. The duel and death match panels show each side's item, held or no longer held (`declaredOf`, `itemLine`). `decided` names the loser from `wielded`, `inBand` and `revealed` before the reveal, and from the records the modules wrote after it, so auto-concede signs only for a hero that loses with the items applied. `liveOf`, `settledOf` and the death panel's `deathLive` take the world and rate the acceptor equipped against the challenger's band; the board's practice fights give a challenger its held item (`acceptorChance`); `itemsOf` reads each side's item and `replayOf` puts it in the fight link. `itemIn` in `src/world/graves.ts` reads the item a stage record's equipped block holds, so a zero-stake duel's winner is replayed with the items the module applied, and the History and Grave replay links carry them. A fight link's hero side is `genome.level`, or `genome.level.item` with an item from 1 to 4, and the replay equips that corner and names the item's effect in its title.

### World map

Open **Play** and pick a destination to travel directly. Choose **Scout map** to send Pip around the six landmarks first. Each stop explains what you can earn, spend or lose. **How it works** opens the matching Field Guide chapter over the map. **Quick travel** restores the direct links.

Summon shows the total including the sats kept in the hero. Pip only shows a shortfall when the balance is known and fresh. An existing egg or payment takes priority over a new quote. Visiting a destination opens its page without starting a fight or paying.

### Field guide

Open **Guide** beside Pip during play to read the chapter for your current activity. You can step through the story, inspect a transaction, browse script functions and jump to their scenes. **Back to game** closes the guide with your choices intact. The activity stays open underneath, so deadlines still run. Copying a guide link includes only the guide chapter, step, view and script selection.

Choose **How it works** on the title screen or open `#/guide`. Pick a champion and follow a chapter in **Story**, then switch to **Transactions** at the same step to see the approvals, inputs, outputs and script checks. The diagrams group related records and omit supporting inputs and outputs. The guide runs without a wallet, signing or a connection to a world.

In **Transactions**, pick any box or underlined term to ask Pip about it. For example, open `#/guide?chapter=summon&step=2&view=tx` and choose **Egg · 330 sats**, then **Treasury fee** to see how the payment splits. Press Escape or close the explanation to return to the story. This also works inside script previews.

**Browse scripts** loads the Arkade Script files bundled with this build. A live session may use an earlier module version. Copy the current link to share a chapter, step or function. For example, `#/guide?chapter=summon&step=2&view=tx&script=mint_lane.summon` opens `MintLane.summon` and links back to the egg transaction. Run `pnpm --filter @heroes/app test:web:guide` with Chrome installed to check both screen sizes.

Select **See in game** in the script library to preview the scenes that cite that file or function. The scene counter opens a list. A function with no direct citation shows a notice and the file’s other scenes. Switch between **Story** and **Transactions** to follow the same action. **Copy scene** shares a link to that step and view. **Open chapter** continues there, while **Back to code** keeps your place in the source. These links follow the guide’s examples and don’t attempt to trace every call in a script.

### Practice hatch

On an empty **Roster**, tap the egg or focus **Practice hatch** and press Enter. Each hatch introduces one of the three Sky Trials champions. Choose **Hatch another** to cycle through them or **Play as** to take that champion into the trials. These are free previews. They leave the roster unchanged and don’t predict the outcome of a paid summon.

**How summoning works** opens the Field guide at the egg reservation. The roster shows the amount still needed or opens a separate review when the wallet can cover the cost. During an outstanding payment it shows the payment status and any recovery action instead.

### Music and sound

The music note toggles the score. The speaker toggles sound effects. Both start off and the browser remembers each choice independently. Tap or press a key after reloading to start the music again. The controls are also inside the Practice yard.

The [theme](src/web/audio/score.ts) keeps its place as fights add drums, bass runs and faster harp notes. Practice hits, replays and individual moves use [synthesized effects](src/web/audio/effects.ts). A new relic mark has its own fanfare, with a longer one for completing the mantle. Hiding the tab silences both channels. All sound is generated locally.

### Sky Trials

Select **Try moves** on the title screen or under your champion before a gate. In the **Practice yard**, switch heroes, tap a move to see it land and try different relics. The three moves repeat in the order shown. Crossed-out damage shows the same hit without the relic. The dummy uses the next opponent’s defence. The preview shows ordinary hits before rolls or shields, the chance of a critical hit if the attack lands and the chance to go first. It doesn’t reveal the fight’s rolls.

**Take to gate** carries both choices into the draft. **Use loadout** updates the current draft. Close the yard to discard your changes. Practising leaves points, marks and relic cooldowns alone.

Open `#/trials` to play a five-gate daily challenge without a wallet or operator. The date in UTC determines opponents and combat rolls. Pick one of three champions and a relic before each fight. Every relic gives up one stat to improve another and rests for one gate after a win. A loss lets you change your choices. The [course generator](src/web/trials.ts) checks that every gate has winning combinations with at least two different relics.

After a defeat, the coach points out the knockout move or compares the fraction of health each fighter kept at the bell. Use the arrows to preview relic swaps against what you wore. The comparison shows changed normal hits, starting HP and first move odds. It favors the attack that knocked you out when showing incoming damage. Normal hits exclude random variation, critical hits and shields. The odds cover all initiative rolls. Your actual rolls stay fixed.

Choose **Equip** to take the relic back to the loadout or **Change loadout** to pick another hero. The coach skips resting relics and combinations that already lost at this gate. It never simulates another attempt to find a win. The tab remembers losses across reloads. Previews and replays leave your score, collection and cooldowns alone. Clearing the gate erases those notes.

The title screen and Play map resume today’s run at the next gate. The last winning hero starts selected and you can change heroes before entering. Choose **View victory** to replay any cleared gate from the podium without changing scores or rewards. **Beat your best** starts another run against your record. A friend’s link starts with their target. After clearing the course you can also choose **Rematch rival** to race them again.

When both targets are available, switch between **Rival** and **Personal best** in **Compare runs**. This changes the pace and replays without restarting the run. The tab remembers your choice for that challenge across reloads. **Share run** sends your current progress and **Share best** sends your record when it differs. Both share your own winning choices and any costume you’re wearing.

Open **Plan** before a gate to see how many points put you ahead of your target after that gate. A 47-point lead going into a 183-point gate means you need 137 points to stay ahead. Pick a finishing round to see the minimum HP you would need to keep in a win. Switching heroes or relics updates the example. Whole HP can round the score above the target.

**Tie** means even full health would only draw level in that round. **Short** means full health would still leave you behind. These are scoring examples. The planner uses the two scores and your maximum HP without simulating the fight or showing your rival’s choices.

Select **Compare runs** to see a rival’s target for each gate. Clear the gate to reveal both champions, their relics and the two replays. The crown marks the higher score at that gate. Each win earns 100 points, plus one per full percent of HP left and ten per unused round out of five. Compare against a personal best the same way, or select your score in a solo run to review the gates you cleared. Watching a replay keeps your marks, score and relic cooldown intact.

Clear more gates, then maximize remaining HP and rounds saved. The browser stores the current run, personal best and a collection of 12 champion and relic marks. Winning with all four relics on a champion unlocks its gilded appearance. Shared challenge links encode winning choices. The recipient’s game replays them to calculate the target score and show who leads after each gate. This is friendly competition, with no identity check, online rewards or wallet changes.

Select **Mantle** beside the relics to compare your champion’s base and gilded looks. A star marks each relic you’ve won with. Equip any available relic from the preview, or open another champion in **Relic collection** to choose a new pairing. The fourth distinct win reveals that champion’s mantle on the result screen. Replays and duplicate wins grant no extra marks. Open tabs refresh the collection between fights and merge saved marks before recording a win.

Run `pnpm --filter @heroes/app test:web:mantle` with Chrome installed to exercise the collection, unlock, replay and reload on phone and desktop layouts.

### Sharing a Form book

From **Roster**, open **Form book** and select **Share book**. Choose a hero for the cover and use **Preview link** to see the snapshot or **Share snapshot** to pass it on. The link carries the body types in your roster and the cover’s six visual choices. It leaves out hero numbers, duplicate counts, hidden genes, gear and wallet data. Anyone can edit a link, so a snapshot can’t prove ownership.

Guests can open a shared book without a wallet, remix a look or wear it in Sky Trials for free. The cover uses the chosen hero’s appearance. The rest use gallery designs. With a loaded roster, **In both** shows your overlap and **Missing** shows what you lack. Choose **Find this form** to go straight to its entry in your own book.

### Body odds in the Form book

Choose **Find a pair** on a missing form to compare up to three pairings with the highest chance of hatching it. On a form you already own, the finder looks for any missing body. Pick another pair to compare its likely discoveries, or tap a discovery to find the best pair for that body. Related parents increase mutations and reduce starting vitality.

The finder compares ready heroes in your own roster, excludes paid stud offers and counts each pair once. The hero with the larger purse pays as dam. The pair appears only if that purse can cover the egg and fee. **Preview pair** opens Breed with both heroes selected. You can change either parent. No use or payment is committed by previewing a pair.

Choose a missing body in the **Form book** and follow its link to breeding. Pick a parent to compare each available partner’s chance of passing on that body. With both parents selected, **Body odds** lists all 48 bodies. Use **Missing** to narrow the list to gaps in your current roster. Pick a new goal or clear it to see the combined chance of adding any missing body. Reloading restores the goal from the link.

The forecast counts the same visible body rolls as hatching, including hidden genes, kinship and mutations. Colours and other features can vary. Each percentage is rounded and applies to one egg. The sample portraits show possible looks, so counting portraits won’t tell you the odds. Exploring a pairing is free and leaves the breeding approval and cost unchanged.

### Gallery costumes

Tap the star on a shared Form book or **Save look** in the gallery to keep up to 12 costumes in **Wardrobe** on this browser. The star turns gold when a look is saved. The wardrobe stores the six visual choices for each look. Saving a costume leaves your roster, stats and collection marks unchanged.

Open **Wardrobe** and pick a portrait to preview it. **Use look** loads the selection into the editor. Close the wardrobe to keep editing the original draft. If the wardrobe fills up, choose **Remove** and confirm the look to discard before saving the draft. **Share** sends a link to the selected look alone. Keep a link if you want to move a look to another browser.

When the browser blocks storage, guest pages and free trials still open. You can share a look to keep it. Online play stays closed until the browser can read site storage again and you reload.

Follow **Remix look** from the Form book, or open `#/gallery` as a guest. Pick the body, mantle, crest and finishes, then choose **Play trials in this look**. In Sky Trials, **Style hero** opens the gallery for your selected champion. Returning keeps the course, rival and selected relic if it is available.

**Use original** restores the champion’s usual portrait, including any unlocked gilded mantle. Select another champion and choose **Wear look** to move the costume. Scouting, battles and gate replays show the current outfit. Stats, marks, cooldowns and scores still come from the original champion and relic.

**Share look** sends only the six design choices. **Challenge a friend** includes the active costume and champion with the daily challenge. The browser checks the rival’s score from the gate choices. No roster serial, genome or wallet is needed. Run `pnpm --filter @heroes/app test:web:costume` to test both phone and desktop in Chrome.

### Practice and fight review

In **Compare heroes**, pick a rival, then try **Both at level 10** to see how the two builds match up at equal levels. Choose **Try gear** beneath either fighter to borrow an item for practice. Each option shows the stat gain and the change in wins compared with leaving that slot empty. All five options use the same 256 fights and keep the rival’s gear fixed.

**Share matchup** carries both hero records, the level setting and both gear choices. At current levels, the comparison follows the heroes as they grow. **Spar for free** rolls a fresh fight. **Share replay** preserves that fight’s rolls, levels and items so a friend can watch without a wallet. Borrowed gear never enters the bag or a paid match.

After an arena replay, choose **Free rematch at level 10** to play either side with one borrowed item. The original fighters keep their positions and rolls for up to four rounds. Win to share a challenge. The recipient’s browser checks the chosen side and item, replays the fight and calculates the score. Practice leaves XP, inventory and stakes untouched.

Before a rematch or a Sky Trials fight, **Scout** compares move order, damage, critical hits and initiative with and without gear. The odds cover all possible initiative rolls. Retrying the same matchup keeps its rolls.

After any fight, **Review moves** opens at the knockout or the last change of lead when there was one. Tap or drag the HP chart, use the arrows or press Home and End to inspect individual moves. The chart compares remaining HP as a percentage of each fighter’s starting health. The badge shows HP actually lost, so a finishing blow can deal more damage than the badge shows.

**Play moment** winds the health bars back and shows just that move in slow motion. Stop it, scrub to another move or press Escape to return to the result. With reduced motion enabled, the stage switches between the before and after states without the animated effects.

Use **Share moment** in a public replay, practice fight, spar or settled hunt. The link opens paused at the selected move. It contains the usual replay data plus a move number. The recipient can watch the whole fight without a wallet. **Copy link** in the replay header follows the selection. Go **Back to result** to copy the whole fight. Sky Trials and Arena Remix use their own battle rules, so their moves play locally and their challenge links stay separate.

### Hunt planning

Follow a hero’s mastery goal to open the corresponding element and depth. The path shows earned marks with stars. Gold diamonds show the marks a win would add at the chosen depth. Select a diamond, use the range control for any depth, or switch to **Presets**. The forecast separates training points on entry from the extra points for winning. If older fights are missing, **Check older fights** before relying on the score.

Expand the XP bar to compare the hero’s current base stats with the next level that changes them. **Scout for free** uses the projected entry level without spending energy or granting rewards. Choosing a mark only updates the plan. Starting a hunt still requires approval.

Once the hunt settles, let the replay finish or press **Result »**. The XP bar shows the levels earned on entry, the distance to the next level and any victory loot. Entry XP stays with the hero even after a loss or a return at the deadline.

Open **See gains** to check which base stats improved. On a settled fight the **What if** row runs the same creature and rolls through the engine at your old level. The **Hunt** row shows how the actual fight ended. A level can leave all seven stats unchanged. In that case **Preview** shows the next level that improves them. At the level cap the bar stays full.

**Plan another hunt** returns to the last zone and depth unless you came through a link with its own selection. Looking at results, replaying and planning leave your rewards and energy unchanged.

Run `pnpm --filter @heroes/app test:web:hunt-trail` with Chrome installed to check this journey and a full three-round replay with the Hunt clocks running on the local game fixture.

Select **Hunt trophies** on a Forge recipe or **Choose gear goal** in a hunt. The gold bar shows TROPHY in the wallet and the striped extension previews one win. Compare how many wins each recipe would take at this depth. When a deeper hunt could cover the shortfall in one win, try that depth to check the odds before deciding. Gear has no effect on a hunt.

Switching hunters keeps the goal. Tap the item in the planner or on the result screen to return to the same recipe with the chosen hero. A covered price means the wallet holds enough TROPHY. The Forge still checks the coins and availability and asks for approval before any purchase. Run `pnpm --filter @heroes/app test:web:forge-goal` to check this path in Chrome using the local fixture.

### Gear trials

Select **Test all gear** in the Forge. Face a bare copy of your hero or choose a rival from your roster. Switch between **Challenge** and **Accept** to see how winning initiative and health percentage ties changes the fight. **Equal levels** lets you compare different heroes at level 10. Trials use this world’s duel round limit.

Each recipe faces the same 256 practice draws as **No gear**. The change in wins is the number gained minus the number lost. Pick an item and select either count to replay a fight where it mattered. Switch between the item and **No gear** to see the same draw both ways. Choosing a recipe in the trial selects it in the Forge. Practice costs nothing and awards no XP, mastery or gear.

### Mastery

On your hero’s **Play** or **Record** tab, compare the next hunt with a full duel. Each route shows your score now and after a win. A crown marks a new title. Hunts separate the Training point earned on entry from the Wilds points earned on victory. If you have cleared the nearby marks, the route counts hunts to the next Training point.

The duel route suggests the first unmarked item in catalog order that your hero carries and can use for a stat increase. Its rating requirement includes the bonus. A new rival means a new hero from another wallet you haven’t beaten yet. Follow either route to review the setup. Nothing starts or posts until you confirm. Complete a partial record to see both forecasts.

In **Arena → Duels**, pick a hero and one item from its bag. The preview shows the rival rating needed for mastery, the stat change and the title you could reach by winning a full duel against a new hero from a new wallet. Stars mark items already used in qualifying wins. A repeat win can add a missing item mark. Each distinct rival unlocks credit for one mark, including ones saved from earlier wins. Select **Check older fights** to complete a partial record before comparing points.

**Set up mastery duel** prepares a challenge with no stake, ratings within 10% and auto-concede off for that post. It leaves the acceptance setting alone. Review the terms before posting. The other player controls their own auto-concede setting.

**Scout** an open duel or a challenge from a link to pit your fighter against that specific rival. Compare 256 practice fights per loadout. Items that put you outside the posted rating range are disabled. The preview checks the rival’s rating, hero and wallet against your record. A repeat win can still save an item mark for later. If an item’s bonus rounds to zero, the battle record shows no gear and awards no new item mark. Concessions earn no mastery.

**Accept with** checks both heroes again and opens the signature review with your selected item. Check the stake and time limit there. You can change items or cancel. Practice results are estimates. Scouting costs nothing, signs nothing and leaves both auto-concede settings alone.

The hero record and comparison view calculate [Mastery](src/web/mastery.ts) from XP and the hero's past outings in this world. A title follows the hero when it changes hands. Titles leave combat stats, Forge prices, signed orders and the XP awarded on entry unchanged.

| Track | Points | How to earn them |
|---|---:|---|
| Training | 20 | Reach level 1 for the first point and level 98 for the last. Levels still require 25 × level² XP. |
| Wilds | 32 | Each element has four marks at depths 1, 8, 18 and 32. The deepest win earns every mark it clears. |
| Arena | 28 | Earn seven points per rival for up to four distinct heroes from four other wallets. Win a duel against at least 90% of your equipped rating. |
| Equipment | 20 | Earn five points for each different item that affected your stats in a qualifying win, up to one credit per distinct rival. |

Both duelists should turn off auto-concede so the fight runs to completion. A friendly duel with zero stake counts. Concessions, forfeits, death matches and practice fights earn no mastery. Two heroes using the same owner key cannot earn points against one another. Different keys can belong to one person. In worlds without gear, depth 4 is an extra Wilds mark and each rival earns ten points.

[History](src/world/graves.ts) reads up to ten outings and thirty transactions per page. **Check older fights** extends the score and history together. A partial score is a lower bound. Checked pages stay in memory while browsing recent heroes. Reloading or visiting a shared link can require checking older pages again.

### Item offers

The world layer fills an item offer whole, and only with an item offer of its own, funded first, so no wallet coin is ever an input of a fill. [`src/world/items.ts`](src/world/items.ts) builds them: `itemOffer` makes the contract with `world.ts`'s `program` from the eight `ItemTerms`, with `NO_ASSET` on a side that moves sats only, and refuses the terms `itemTermsRefusal` names; `itemFunding` is the payment that funds an offer with exactly the units it gives; `mirror` gives the offer that fills another and the sats its coin must hold; `fillItems` spends two crossed offers and pays each maker exactly what it wants, refusing two offers that pay one program and a coin that holds other units than it gives (`holds`) or is too near its expiry or its offer's `notAfter` (`itemNearFloor`, with `ITEM_FLOOR` at 7,200 seconds); `cancelItemOffer` takes a coin back whole to its maker; and `itemTermsJson` and `decodeItemTerms` are the terms' wire form. The coordination server watches each registered item offer's address and lists its coins on `GET /api/items`. `test/vm/market_items_test.go` runs the honest fill, each side of the mirror, a refusal at each `require`, the cancel and the exit path on the VM; `test/e2e/market-items.e2e.ts` fills an ask with its mirror bid, has a payment one sat short refused and cancels a second ask on the operator; and `src/world/items.test.ts` and `src/server/items.test.ts` are the unit tests.

### Fixtures

[`test/vm/fixture.ts`](test/vm/fixture.ts) writes the twelve JSON files in `test/vm/testdata`: the records, digests and signatures that the TypeScript side computes, which the Go VM tables feed to the compiled scripts.

```sh
pnpm --filter @heroes/app fixture   # rewrite test/vm/testdata/*.json
pnpm fixture:check                  # recompute and fail, naming the file, on any drift
```

Run `fixture` after changing anything in `src/engine` or `src/world` that these files encode, such as a record layout or a digest, and commit the rewritten files with the change. The two `.ark` files in `test/vm/testdata` are hand-written wrappers that expose the libraries to the VM tests; `fixture` leaves them alone.

## Running it

Run an app script from the root with `pnpm --filter @heroes/app <script>`, or with `pnpm <script>` inside `apps/heroes`. Two things to know:

- `server` is also one of pnpm's own commands, so that script needs `run`: `pnpm --filter @heroes/app run server`.
- pnpm hands a `--` on to the script, so put a script's arguments straight after its name: `pnpm --filter @heroes/app balance 2000 6`, not `balance -- 2000 6`.

| Script | What it does | What it needs |
| --- | --- | --- |
| `typecheck` | `tsc --noEmit` over `src`, `test`, `tools` and `vite.config.ts`. | |
| `test` | The unit tests, `src/**/*.test.ts`, on Node's test runner. | |
| `test:vm` | `go test ./test/vm/...`: the contract tables on the Arkade Script VM. | Go, `ARKADEC` |
| `artifacts` | Compiles the contracts and rewrites the artifacts. | `ARKADEC` |
| `artifacts:check` | Fails on any artifact drift. | `ARKADEC` |
| `fixture` | Rewrites the VM fixtures. | |
| `fixture:check` | Fails on any fixture drift. | |
| `build` | Builds the page into `dist/`. | the `VITE_*` variables the page should carry |
| `dev` | Vite's dev server for the page, on `http://127.0.0.1:5300` or the next free port. | a world to load, `VITE_EXPLORER`, and `HEROES_SERVER` to reach a coordination server |
| `server` | The coordination server; start it with `run server`. | a world and its operator, `HEROES_MANIFEST`, `HEROES_DB` |
| `genesis` | Creates a world. | a regtest stack for operator notes, or an operator, a Bitcoin Esplora endpoint and a funding key file for [public genesis](../../deploy/README.md#create-the-mutinynet-world) |
| `list-module` | Lists a version and funds its pool in an existing world. | the world manifest, a listing entry, a Bitcoin Esplora endpoint, and a funding key file |
| `balance` | `balance [pairings] [rounds] [--seed seed]` measures fight outcomes, capped decisions, gear, matchmaking bands, gen-0 rarity, progression and hunts per Forge item. Defaults to 4000 pairings, the game's 20-round duels and death matches and 3-round hunts, and seed `sim`. The optional round count applies to the original fight tables. Rates include 95% intervals. | |
| `lineage` | `lineage [children] [generations] [--seed seed]` measures rarity, hidden alleles, breeds, cooldowns, mutations and death match absorb. Defaults to 4000 children per generation, 16 generations and seed `sim`. Rates include 95% intervals. | |
| `test:e2e` | The end-to-end suite, `test/e2e/*.e2e.ts`, one file at a time. | a regtest operator, `docker`, `ARKADEC`, `HEROES_E2E_STACK`; `HEROES_E2E_EXECUTOR` for the executor tests and `HEROES_E2E_EXECUTOR_ADMIN` to register the keep template |
| `test:e2e:keep-after-hunt` | Runs `test/e2e/keep-executor-after-hunt.ts` separately. | the same operator and executor settings as `test:e2e` |
| `test:e2e:ln` | The Lightning end-to-end test, `test/e2e/*.ln.ts`. | as `test:e2e`, and `HEROES_E2E_LN_STACK` |
| `test:web` | The two-player browser walkthrough. | a regtest operator, `docker`, Google Chrome, `HEROES_E2E_STACK`, `HEROES_E2E_EVIDENCE` |
| `test:web:spend` | One summon and one hatch submitted from a Chrome page through the world layer. | as `test:web` |
| `test:web:trials` | Daily challenge, defeat, replay, cooldown, collection, saved run and sharing between browsers. | Google Chrome |
| `test:web:training` | Practice hits, relic tradeoffs, draft choices, cooldowns and saved progress on phone and desktop. | Google Chrome |
| `test:web:first-hatch` | Empty roster, free champion reveals, Trials handoff, guide and summon payment states using local fixtures. | Google Chrome |
| `test:web:audio` | Music and effects, mute, saved preferences, combat and browsers without audio. | Google Chrome |
| `test:web:duel-mastery` | Duel setup, matchup scouting, gear points, linked challenges and unsigned review with local fixtures. | Google Chrome |
| `test:web:race` | Rematch targets, hidden builds, gate scores, both replays, current and best challenge links, partial runs and invalid links. | Google Chrome |
| `test:web:scenes` | Script references, scene previews, transaction diagrams, chapter links and returning to the same line. | Google Chrome |
| `test:web:pocket-guide` | In-game guide, chapter and script navigation, keyboard focus and keeping hunt and duel choices. | Google Chrome |
| `test:web:world-map` | Map scouting, direct travel, destination guides, prices and pending summons on touch and desktop. | Google Chrome |
| `test:web:costume` | Wardrobe saves, sharing and storage restrictions, gallery designs through scouting, fighting, scoring and guest challenges. | Google Chrome |
| `test:web:body-odds` | Form book goals, ranked pair previews, kinship, low purses, missing bodies and rare outcomes with fixture heroes. | Google Chrome |
| `test:web:showcase` | Share a local snapshot, browse as a guest, try the cover costume and compare with another roster. | Google Chrome |
| `test:web:spar` | Fixture matchups, level and gear previews, shared sparring links and guest replays at phone and desktop sizes. | Google Chrome |
| `test:web:forge-goal` | Recipe tracking, trophy projections, depth changes and switching heroes on the local fixture. | Google Chrome |
| `test:web:gear-trials` | Compare gear on both sides, replay changed results and try roster rivals at current or equal levels. | Google Chrome |
| `test:web:replay` | The fight replay page, checked against the engine. | Google Chrome, `HEROES_E2E_STACK`, `HEROES_E2E_EVIDENCE`; no operator |
| `test:web:moment` | Move sharing, slow motion, stops, knockouts and malformed links in guest replays. | Google Chrome |
| `test:web:act` | Runs the named acts in `test/web/acts` or all acts with no names. | as `test:web`, `HEROES_E2E_LN_STACK` for `ln` and `wallet`, `HEROES_E2E_EXECUTOR` for `renewal` and `keep`, and `HEROES_E2E_EXECUTOR_ADMIN` to register the keep template |

The root `package.json` runs the workspace: `pnpm typecheck`, `pnpm test` and `pnpm build` cover every package; `pnpm test:vm` runs `go vet ./...` and `go test ./... -count=1` over every Go package in the repository; `pnpm gate` runs typecheck, test, build, `artifacts:check`, `fixture:check` and `test:vm` in that order, and is what CI runs.

### Environment variables

| Variable | Read by | Meaning |
| --- | --- | --- |
| `ARKADEC` | `contracts/build.mjs`, the VM tests, the end-to-end suite | Path to the `arkadec` binary; `arkadec` on the `PATH` when unset. |
| `HEROES_MANIFEST` | the coordination server (required) | The world's manifest, as `genesis` writes it. |
| `HEROES_DB` | the coordination server (required) | A SQLite database for registered offers and bids, watched item offers, the order, stud and listing boards, graves, and the renewals of the world's own coins; created when missing. |
| `PORT` | the coordination server | Port to listen on: 5310 when unset, `0` for any free port. |
| `HEROES_TICK_MS` | the coordination server | Milliseconds from the end of one round of work to the start of the next: 2000 when unset. |
| `HEROES_WEB` | the coordination server | A built page (`dist`) to serve beside the API. |
| `HEROES_ADMIN_HOST` | the coordination server | Bind address for the operator console. Defaults to `0.0.0.0`. Set `127.0.0.1` for loopback access only. |
| `HEROES_ADMIN_PORT` | the coordination server | Port for the operator API and console. Defaults to `5311`. |
| `HEROES_ADMIN_WEB` | the coordination server | Operator build directory. Set to `dist-operator` to serve the console. |
| `HEROES_PUBLISHER_KEY`, `HEROES_PUBLISHER_KEY_FILE` | the coordination server | The publisher's secret key in hex, or a path to it; it must match the manifest's publisher. Without either, nothing is renewed and `/api/ready` says so in `warnings`. |
| `HEROES_SERVER` | `vite.config.ts` | A coordination server's URL; Vite's dev server proxies `/api` and `/world.json` to it. |
| `VITE_EXPLORER` | the page, when Vite serves or builds it | The Esplora URL the player's wallet uses. The Mutinynet Arkade Explorer URL also adds a wallet link and selects the SDK's Mutinynet Esplora API for Bitcoin reads. The page needs this setting to open the wallet. |
| `VITE_LNURL` | the page | Base URL of the lnurl-server that provides the wallet's Lightning address. The domain must allow random allocation for new wallets and self allocation for chosen names. |
| `VITE_SOLVER`, `VITE_SOLVER_CARD` | the page | A swap solver's URL and its signed card as JSON. Set both to pin the solver. Public worlds without a pin use registry discovery. Regtest shows Lightning only with a pin. |
| `VITE_WORLD` | the page | The SHA-256, in hex, of the exact bytes of `/world.json`; with it the page opens only that world (see [The page](#the-page)). |
| `VITE_EXECUTOR` | the page | An executor's public base URL for automatic wallet and hero renewal while the page is closed. |
| `HEROES_E2E_STACK` | `test:e2e`, `test:e2e:ln`, `test:web`, `test:web:spend`, `test:web:replay`, `test:web:act` | Path to the [stack file](#the-stack-file) of a regtest operator. |
| `HEROES_E2E_EVIDENCE` | the same | Directory for the logs, screenshots and worlds a run creates. The listed browser scripts require it. The end-to-end suite falls back to `heroes-e2e` in the system's temporary directory. |
| `HEROES_E2E_LN_STACK` | `test:e2e:ln`, the `ln` and `wallet` acts | Path to the [Lightning stack file](#the-lightning-stack-file). |
| `HEROES_E2E_EXECUTOR` | `executor.e2e.ts`, both keep executor tests, the `renewal` and `keep` acts | The public base URL of an executor on the stack's operator. Without it `executor.e2e.ts` skips its tests. The other listed checks require it. |
| `HEROES_E2E_EXECUTOR_ADMIN` | both keep executor tests and the `keep` act | The executor admin base URL for `POST /v1/artifact` and `POST /v1/template`, for example `http://127.0.0.1:44191` on the local stack or `http://localhost:7281` in CI. |
| `HEROES_E2E_KEEP_TEMPLATE` | both keep executor tests and the `keep` act | Optional ID of an existing keep template. The tests use it in place of admin registration. The `keep` act expects the same ID as the page. |
| `HEROES_CONTRACTS_DIR` | the end-to-end suite | Where its debug builds find the kernel sources: `contracts/kernel` when unset. |
| `HEROES_FUZZ`, `HEROES_FUZZ_OUT` | `TestFuzz` in `test/vm` | A case list from `test/vm/fuzz.ts` to replay on the VM, and where to write the calls on which the VM and the engine disagree. |

### A development world

```sh
pnpm --filter @heroes/app genesis --stack <stack.json> --out apps/heroes/.world
```

With `--stack`, [`tools/genesis.ts`](tools/genesis.ts) funds a fresh regtest wallet with an operator note. It creates a one-lane world on the operator the [stack file](#the-stack-file) names. Lane 0 has SEQ and GEN0 supplies of 1000, a price of 10,000 sats, a breeding price of 5,000 sats and the funding wallet as treasury. The world starts with two Wilds stock coins of 100 TROPHY each, the default gear catalog on two Forge coins, two pool coins each for `Duel` and `DeathMatch`, and a renewal window of 43,200 seconds. `--stock-coins <n>`, `--stock-sats <sats>` and `--stock-trophy <units>` change the stock. It writes three files to `--out`:

- `manifest.json`, the world's manifest, which [lists](#the-module-list) `wilds.1`, `duel.1` and `deathMatch.1` with their pools;
- `publisher.key`, the publisher's secret key, with which the coordination server renews the world's coins;
- `funding.key`, the funding wallet's secret key; that wallet also receives the lane's treasury payments, and the coordination server never reads it.

It then reopens the written manifest and audits the world. These keys are for development only; git ignores `.world/` directories and `apps/heroes/public/world.json`. Relative `--stack` and `--out` paths resolve against the directory pnpm was started from.

### The coordination server

```sh
HEROES_MANIFEST=.world/manifest.json HEROES_DB=.world/heroes.db HEROES_PUBLISHER_KEY_FILE=.world/publisher.key \
  pnpm --filter @heroes/app run server
```

pnpm runs the script in `apps/heroes`, so relative paths in these variables resolve against that directory. The entry point is [`src/server/main.ts`](src/server/main.ts), which reads the variables in the table above. The server answers 503 on `/api/ready` while it opens the world. Once it confirms the operator's signer and network and opens its database, it logs a `listening` line. Every log line is one JSON object on stdout. Then, every `HEROES_TICK_MS`, it:

1. finalizes accepted Arkade transactions spending a hero, a lane control coin, or a watched item offer coin, after giving the original submitter time to finish. For Forge purchases, it retries after the buyer's wallet hands off the fully signed checkpoints, and gives a purchase up once two reads in a row show the operator no longer lists it as pending;
2. waits until the world passes its audit, answering 503 with the blockers on `/api/ready` until then; a lane whose control coin can no longer be spent or renewed is closed, which the audit passes and its log line lists by id under `closed`. Once it has passed, each round runs checks 4 and 7 again (`liveCheck`; `auditFixed` runs checks 1, 2, 3, 5, 6 and 8 at start). A lane or Forge coin closed since is logged in a `live` line under `closed` or `closedForge`, and a closed lane is neither summoned on, renewed nor registered for. A unit outside the lanes and the Forge, or a second one at either, found by two checks since the last passing one fails the audit as at start; a unit the check cannot locate changes nothing, until three checks running cannot: from the third on, each check reads every coin that ever held that asset until one locates it (`runningCheck`), and a unit out of place there counts towards the audit like any other. Each check reads the control coins the operator lists as spendable or renewable, then, for a unit still missing from those, the coins a submitted transaction spends, each of which holds its unit at its own script, then the coins the last check found units in; the audit run at start, one retried after a failure, and every check from the third running that cannot locate a unit look through every coin that ever held a control asset. A lane or Forge coin a submitted transaction spends, or one the operator swept, reads busy: it is neither closed nor a stray, nothing summons on it, and it takes a summon again as soon as it is free. A control coin the listing flags closed closes its lane, or that Forge coin, whether or not the listing also shows it spent;
3. reads every hero coin, prunes the boards of each item its hero no longer honours or whose hero two complete reads in a row lack, and records as graves the heroes no longer there; then reads the coins at each watched item offer's address and lists the unspent coins holding exactly the units their offer gives;
4. summons each registered offer once an open lane's price plus the 330-sat carrier sits at its Arkade address;
5. sells each listed hero to the first registered bid whose coin covers the listed price, a page's grace after that coin appears, one sale a hero a tick, skipping and logging once a bid past its expiry, a bid by the hero's own owner, or a bid coin or hero coin inside the renewal window;
6. hatches each egg once its drand round is out;
7. takes the next step nobody else needs to sign for in each hunt, duel and death match: a hunt's beacon step, a fight's forfeit, reveal and run, a death match's burial, and the release of heroes whose session passed its deadline;
8. with the publisher's key, renews lane and Forge controls, Wilds stock, and `Duel` and `DeathMatch` pools as their contract windows open. The round includes recoverable swept controls, TROPHY-bearing stock, and combat pools. Pools still needed by sessions, or whose sessions could not all be read, wait (see [How long a module coin lives](#how-long-a-module-coin-lives)). Each successful renewal logs its batch commitment.

The server schedules healthy lane and Forge controls in their final 24 hours. It submits a swept lane immediately. A swept Forge coin waits for its contract's 24-hour window. The number of lanes is fixed by the world's issued control units.

The server stops watching an offer, bid or item offer when two consecutive complete reads of its address show no qualifying unspent coin. A summon offer needs a coin worth a lane's price plus the carrier, a bid needs at least its maximum price plus the carrier, and an item offer needs a coin holding exactly the units it gives. A read that shows a qualifying coin clears the miss count. A failed or unanswered read leaves the count alone, and a restart starts the count fresh. Each table holds up to 10,000 registrations and answers 503 for a new registration while full. After dropping an item offer, the server keeps looking for transactions to complete at that address until two complete reads show none pending.

A round of renewals takes, soonest to expire first within each group: the lane and Forge coins holding their control unit; the stock coins holding TROPHY; the world's own stock and pool coins; then at most four other coins at those addresses, since anyone can pay a coin to them. A coin refused in the last minute is left out before those four are chosen, so it holds no place. The world's own coins are told from the ledger alone: a coin at output 0 of a transaction whose input 0 spent, through its checkpoint, a coin at the same script, which only that module's covenant can make; or the coin a renewal of an own coin made, the one coin of that batch at that script and value, which `HEROES_DB` keeps across restarts. A round starts no further coin once it has made 60 reads, one coin taking at most three; a coin whose reads all answered is not read again, and one whose read failed is read in a later round. A coin not yet read counts as another's. A pool coin paid in when the world was created is another's until a step spends it. Each round that renews or reads logs a `round` line: the coins listed, the world's own, those still unread, and the reads and milliseconds it took. A `round` line with `pools` says the rounds have begun passing over every pool coin because the keep phase could not read a session, or are renewing them as they fall due again.

| Route | Answer |
| --- | --- |
| `GET /api/health` | `{"ok":true}`; the page calls it to learn whether a coordination server is there. |
| `GET /api/ready` | 200 once ready, 503 with `blockers` until then. Either answer may carry `warnings`: without the publisher's key nothing is renewed, and with every lane swept or closed nothing can be summoned. |
| `GET /world.json` | The manifest. |
| `GET /api/control` | `{"coins": [...]}`: the coins, as `txid:vout`, where the last passing check found each HERO_CTRL and GEAR_CTRL unit. The page reads them only as places to look. |
| `GET /api/heroes?owner=<key>` | The heroes whose owner key is `key`, 32 bytes of lowercase hex. |
| `GET /api/heroes/<serial>` | One hero: its coin and its records. |
| `POST /api/forge-finishes` | Only on a world with a Forge. Takes a buyer's handoff, `{"arkTxid": ..., "checkpoints": [...]}`, for a Forge purchase the operator lists as pending, and finalizes it when the buyer's page has not; 202 once queued, 400 when the checkpoints do not authorize that purchase, 409 when the operator does not list it, 503 while the world opens, when a read fails, or while 16 purchases wait. |
| `POST /api/offers` | Registers a paid offer, `{"destination": ..., "lane": ...}`, for the coordination server to summon; 410 when that lane is closed. |
| `GET /api/orders`, `POST /api/orders` | The board of signed fight orders, one per hero. |
| `GET /api/studs`, `POST /api/studs` | The board of studs offered for breeding, one per hero. |
| `GET /api/listings`, `POST /api/listings` | The board of heroes listed for sale, one signed listing per hero. |
| `POST /api/bids` | Registers a paid bid, `{"destination": ..., "serial": ..., "maxPrice": ..., "notAfter": ...}` as decimal strings, for the coordination server to match; the server rebuilds the bid's address from these, and answers 409 while every coin there is inside the renewal window. |
| `GET /api/graves` | Serials of heroes that left the ledger, newest first. |
| `POST /api/items` | Watches a paid item offer, `{"address": ..., "giveAsset": ..., ...}` with its eight terms as strings, once the operator lists an unspent coin at that address holding exactly the units it gives; 400 when the terms do not make that address or either side names an asset other than this world's items and TROPHY, 402 before it is paid, 409 when the offer is a minute or less from its `notAfter` or its coin is too near expiry to fill. |
| `GET /api/items` | `{"items": [...]}`: each watched item offer coin a page may fill now, with its offer's terms and script. |

Hero reads carry `X-Heroes-Stale: 1` while the coordination server's view of the ledger is out of date. Every refusal is a fixed text that repeats nothing the request sent.

### The page

```sh
HEROES_SERVER=http://localhost:5310 VITE_EXPLORER=<esploraUrl> pnpm --filter @heroes/app dev
```

The page fetches `/world.json` from its own origin, checks that world against the operator its manifest names, audits it, and only then shows the game. On every refresh it runs checks 4 and 7 again, and summons each payment on the first lane of its price that the latest check found neither closed nor busy, showing each closed lane as closed; a busy lane takes a payment again shortly, so the page says nothing of it and spends no summon try on it. With every lane closed the game still opens, with nothing to summon. A unit outside the lanes and the Forge, or a second one at either, found by two checks since the last passing one stops summoning, breeding and forging, with the audit's sentence shown, until a check passes; what players do with their own coins goes on. A unit the page cannot locate on three checks running is read from every coin that ever held it, from the third check on, and one out of place there counts like any other. A world that failed its audit runs no check at all. A world that fails its audit at start opens no screen of the game, and still opens the player's wallet beside the failure, with their payments in flight and a way to take those sats back. With `HEROES_SERVER` set, Vite proxies `/world.json` and `/api` to that coordination server, and the page registers its offers there and reads the boards; at start it asks `/api/control` where the server last found each control unit, and reads those coins itself. A registration the server answers 409, its coin too near expiry to summon with, is final: the page stops summoning that coin and asks the player, in its own words, to take the sats back and pay again. One it answers 410, its lane closed, is not registered again, and counts only while the page's own check has that lane closed too: then the page summons the payment on an open lane of its price, and with none asks the player to take the sats back. Until the page's own check agrees, it keeps the offer and says nothing about it. Without a coordination server, put a manifest at `apps/heroes/public/world.json`, which Vite serves as `/world.json`. On regtest, `VITE_EXPLORER` is the stack file's `esploraUrl`.

The wallet the page keeps sends in two steps (`oneShotSubmit: false`): it submits, checks the operator's signatures on the transaction it answers with, and sends the checkpoint signatures in a second call, after that check.

In code, `auditFixed(world)` runs checks 1, 2, 3, 5, 6 and 8, and `liveCheck(world, hints, fallback)` runs checks 4 and 7 and returns a `Live`: the `closed` lanes, the `closedForge` coins, the `busy` lanes, the `busyForge` coins and the coins it found the units in, `seen`; `UNCHECKED` is the `Live` a page or server holds before its first check. `isStray(e)` tells a unit out of place from one the check could not locate, and `coinsOf` reads coins by outpoint. The page's `Game` gives the latest check's `closed`, `busy`, `closedForge`, `lane` and `cost`, and `Snapshot.halted` holds the audit's sentence while summoning, breeding and forging are stopped; `controlHints()` reads `/api/control`.

Its screens are hash routes: the roster at `#/`, `#/play` (one card per mode), `#/summon`, `#/wallet`, `#/hero/<serial>` (the hero's sections: Play with its session, hunt and practice fight; Kit with its purse and bag; Record with its history and the proof of its roll; Manage with give, withdraw all and retire), `#/family/<serial>` (a family tree), `#/compare/<serial>?with=<serial>` (two heroes side by side), `#/hunt`, `#/arena` (the duel board, its challenges and links), `#/arena?mode=death` (death matches), `#/breed` (your pairs and the stud board), `#/forge` (the catalog, its forge sheet and links to your idle heroes' bags), `#/market` (hero listings) and `#/market?tab=items` (item offers), `#/graveyard` and `#/grave/<serial>` (a headstone with its cause and lineage), and `#/fight` (a replay with its proof).

The roster offers [hero moves](#moving-a-hero-between-worlds) whenever the opened world names a source. The page reads those heroes with the same wallet key it uses in the current world.

The page takes the player's program, which hero sheets, payouts, the hero code and the player's `Offer` name, from the wallet's own address, `getOwnAddress()`. The wallet page's assets and a bag's wallet totals, both from `walletAssets`, add up the spendable coins at every script `getWalletScripts()` answers.

With `VITE_LNURL` set, Wallet shows a Lightning address under **Your address**, with a copy button. It receives sats over Lightning or Arkade, and heroes in this world. Wallet looks up the addresses owned by the wallet's key and uses the oldest active Lightning address on that domain, or claims a server-assigned one when it owns none. Restoring the same wallet can recover that address from the directory. **Claim this name** adds a second address with a name you choose. This browser shows that name first while the wallet still owns it, and the original address keeps working.

The Arkade address and hero code remain available. Wallet shows the Arkade address while it checks the directory, when `VITE_LNURL` is unset, and if the directory request fails. After a failure, **Retry** checks again. [`src/world/handles.ts`](src/world/handles.ts) binds the wallet's own Arkade address and this world's hero code to the Lightning address. It preserves any codes already registered for other worlds on that address.

The arena has a tab for duels, `#/arena`, and one for death matches, `#/arena?mode=death`. Each lists the open challenges of its kind, your own with a copy link and Withdraw all, and a form to post one that stays open for up to 24 hours, as long as the hero's coin allows. A challenge link, `#/arena/accept?o=<order>`, opens on the tab of the challenge's kind. A death match takes only a hero with at most six kinds of assets in its bag besides HERO, and its sign sheets say what the hero can lose, that it can die, and what it can take from the loser. The hero page follows the match from its start to the burial and shows what the winner took. The page takes each step of a match while it is open, and the coordination server takes any step no page took within its grace.

The Market is under Play. On Heroes you can sign a listing for an idle hero or pay for a bid that ends within one day or when the listing ends, whichever comes first. The coordination server sells a listed hero when a registered bid covers the price. The price goes to the seller's wallet and the hero goes to the buyer's roster. A bump, transfer or sale ends the listing. On Items you can offer sats, gear from the world's catalog or TROPHY and take an offer through separate funding and fill sheets. The page remembers funded takes and your own bids and offers in this browser. You can cancel a waiting bid or offer, and the open game returns its coin to your wallet when it enters the hero renewal window.

The Forge lists each kind of the catalog with its effect from the engine's `GEAR` table, its price in TROPHY from the manifest and how many your wallet holds, under your TROPHY balance and a callout that items count in duels and death matches for a hero that holds one and declares it when it posts or accepts, and that hunts are fought as if no hero carried one. Forge takes the fewest wallet coins that hold the price, at most `MAX_BUYER_COINS` and within the `MAX_GROUPS` asset groups the script allows: a coin whose other kinds would take the count past the cap is skipped, and a row no choice within the cap can pay says so. It checks each chosen coin against the transaction that paid it, the sats, the script and the units of every asset at that output, before it shows a sheet, and says a coin does not hold what the listing says instead of opening one. Its sheet shows the two digests per coin that a forge asks the wallet's key for, one for the coin's input and one for its checkpoint; the signer it hands out signs those and nothing else. It signs those checkpoints only once the operator's answer names the transaction submitted, carries a final transaction signed by every key each input's leaf names, returns only checkpoints built here and has signed the Forge's own; otherwise it signs nothing more, finalizes nothing and says either that the answer is not the forge it submitted or that it is not signed by every key the leaves name. A forge whose checkpoints it has signed is kept in this browser and finalized again from each refresh, until that goes through or the ledger lists the forge's outputs. The page says the Forge is busy while no Forge coin can be spent right now, and closed once the live check found every Forge coin closed; it reads only the spendable Forge coins. Once your wallet holds an item, each idle hero links to its hero page's bag. A world whose manifest has no `gear` has no Forge, and its Play card says so.

`pnpm --filter @heroes/app build` writes the page to `apps/heroes/dist`, with the `VITE_*` variables fixed at build time. A coordination server started with `HEROES_WEB=dist` serves that build, `/world.json` and the API from one origin.

With `VITE_WORLD` set at build time, the page opens only the world whose `/world.json` has that SHA-256. It hashes the bytes it fetched before parsing them; on any other digest it opens nothing and shows one sentence naming the digest it was built for and the one it was served, with no Try again. It reads the value in lowercase, ignoring space around it, and a value that is not 64 hex digits opens no world: the page says so before it fetches `/world.json`. Unset or empty, it checks nothing. In `src/web/wallet.ts`, `pinnedWorld(env)` reads the value and `worldRefusal(bytes, pin)` returns the page's sentence, or undefined when the bytes match or there is no pin. The value is the SHA-256 of the bytes the page will be served:

```sh
sha256sum apps/heroes/public/world.json | cut -d' ' -f1                # a static manifest
curl -s http://localhost:5310/world.json | sha256sum | cut -d' ' -f1   # a running coordination server
```

The coordination server serves the exact bytes of its manifest file after opening the world. Hash that file directly when setting `VITE_WORLD` for a deployment.

The Mutinynet image sets `VITE_EXECUTOR` by default. When the wallet opens with a valid executor URL, `openPlayer` starts renewal registration in the background. The Wallet page refreshes its receive address after registration, and registration failures leave the wallet open. A live registration uses the SDK's alternate receive address returned by `getAddress()`. The executor can renew coins at that address during its watch. Hero sheets, payouts, hero codes and Lightning address registration still use the wallet's own address.

Registration allows zero sats in fees. Its window is the manifest's `renewWindow`, capped at one second less than the VTXO lifetime if the operator reports a lifetime. On arkd v0.9.27 it uses the manifest's window.

The SDK pays its own change and renewals of `maxFee` plus dust (330 sats on regtest) or less to the own address, since the executor cannot renew them. An open page renews a coin at the twin itself once half the window is left, to the own address unless the coin carries assets; the executor renews it after the window opens, at the latest by the coin's expiry less the executor's `EXECUTOR_RESERVE`, 15 minutes by default. A Lightning address (`publishHandle`) names the own address. The wallet page shows the twin under **Your Arkade address** while the watch is live.

In an audited world with `VITE_EXECUTOR` configured, the browser registers renewal permission automatically when the wallet reads an owned, idle hero. The authorization lasts 30 days. An open wallet replaces it during its final day or when it reads a new epoch after a bump, transfer or sale. An open wallet also renews heroes directly when they enter the renewal window.

[`src/world/keep.ts`](src/world/keep.ts) exposes the consent digest, Hero constructor and deadline variables, consent sealing and delegation registration. It encrypts the signature to the `sealingPubkey` from the executor's public `/v1/info`. [`contracts/templates/keep.json`](contracts/templates/keep.json) uses the sealed signature only as the `keep` witness and schedules at the source expiry minus `renewWindow`. It keeps the full value, script and assets. Its packet expressions select this serial's 122-byte sheet and 111-byte state for output 0. The output has no roll packet.

Register the Hero artifact and keep template before enabling hero renewal on an executor. [`tools/register-keep.ts`](tools/register-keep.ts) takes its admin base URL and prints both registration IDs. The page uses the keep template ID in `src/world/keep.ts`.

```sh
pnpm --filter @heroes/app exec tsx tools/register-keep.ts <executor-admin-url>
```

### Operator console

After building the app, set `HEROES_ADMIN_WEB=dist-operator`. The console has no login and answers every request that reaches its port: `http://127.0.0.1:5311/` on the server, its IP address, or a domain pointed at the port. Set `HEROES_ADMIN_HOST=127.0.0.1` to keep it on loopback. On loopback it answers only an IP address or `localhost` on its port, so a web page cannot rename itself to reach the console through a tunnel. The startup log lists the listener under `adminBind` and a local client URL under `adminUrl`. For container access, see the [operator console deployment guide](../../deploy/README.md#operator-console). Settings and recent activity live in `HEROES_DB`, scoped to the world.

- The ledger census shows current heroes, owners, eggs, and active sessions. Activity counts successful actions handled by the coordination server over the displayed window, up to 24 hours. Players can also act directly, outside that count.
- Gross lane receipts use finalized lane counters and the lane's summon and breeding prices. The console shows how many lanes could be verified. Net profit requires expense records and reconciliation.
- Lane diagnostics show the last audited control outpoint, expiry, inventory, and separate summon and breeding blockers. Set **Concurrent summon lanes** to process matching payments in parallel, with one payment per lane per keeper round. The default is one. The preferred lane gets first pick, followed by the other lanes in manifest order.
- Saving world lore publishes it to the welcome screen. Dungeon presets appear on Hunt and set a name, description, element, and depth within the current Wilds rules. Changes to rewards or combat rules require a game module change.

## Tests

### Without an operator

- **Unit tests**: `pnpm --filter @heroes/app test` runs `src/**/*.test.ts`. Run a single file with `pnpm --filter @heroes/app exec tsx --test src/engine/fight.test.ts`.
- **VM tables**: `pnpm --filter @heroes/app test:vm`. The Go tests in `test/vm` compile the contracts with `arkadec`, run their Arkade Script on the emulator's VM through `packages/vmtest`, and take their inputs and expected records from `test/vm/testdata`. One test: `go test ./apps/heroes/test/vm -run TestWildsHunt`. `market_test.go` holds the sale's rows, each naming the statement of `Hero.act` and of `BuyOffer.buy` that refuses it.
- **Fuzzing**: [`test/vm/fuzz.ts`](test/vm/fuzz.ts) writes random library calls with the engine's answers, of kind `fight`, `genetics`, `outside` or `levels`, and `TestFuzz` replays them on the VM; without `HEROES_FUZZ` it is skipped. Go runs the test in `test/vm`, so pass absolute paths:

  ```sh
  out="$(mktemp -d)"
  pnpm --filter @heroes/app exec tsx test/vm/fuzz.ts fight 1000 my-seed "$out/cases.jsonl"
  HEROES_FUZZ="$out/cases.jsonl" HEROES_FUZZ_OUT="$out/disagree.txt" go test ./apps/heroes/test/vm -run TestFuzz -count=1 -v
  ```

- **Sky Trials** runs in Chrome with `pnpm --filter @heroes/app test:web:trials`. No operator, stack file or evidence directory is required.
- **Fight replay**: `pnpm --filter @heroes/app test:web:replay` needs Google Chrome and the two `HEROES_E2E_*` variables above, but no operator: it reads the stack file only for its URLs.
- **Everything CI runs**: `pnpm gate`.

### With a regtest operator

The other tests need a regtest operator on this machine, the stack file that describes it in `HEROES_E2E_STACK`, and a `docker` command that reaches the operator's container. Each test file and each act creates a world of its own on the operator and funds its wallets with operator notes, so runs do not depend on each other. Eggs hatch and fights resolve on drand rounds fetched from the public drand relays, so these runs also need the internet.

- **End-to-end suite** (`test:e2e`): each file in `test/e2e` drives part of the game through real Arkade transactions on the operator, one file at a time. Most files also compile the contracts with `arkadec --debug`, so that a refusal names the `require` that failed. A run writes an HTTP log and evidence JSON to `HEROES_E2E_EVIDENCE`; `server.e2e.ts` runs the coordination server as a child process, `market.e2e.ts` lists a hero, lets the server sell it to a registered bid, and cancels a second bid, and `migration.e2e.ts` moves a hero between two worlds on the one operator. Run a single file with `pnpm --filter @heroes/app exec tsx --test test/e2e/duel.e2e.ts`.
- **Two duel versions** (`module-versions.e2e.ts`) lists `duel.2`, fills an earlier `duel.1` order, and interleaves live fights on the two pools. It checks settlement against each version's cap, checks a hero's script across versions, and records the step weights by version. Run it with `pnpm --filter @heroes/app exec tsx --test test/e2e/module-versions.e2e.ts`.
- **Hero renewal by consent** (`keep.e2e.ts`): a proof builder renews a hero directly with the operator after the wallet closes. The test checks its later expiry, exact continuation and refusal of the previous epoch's consent after a bump. Run it with `pnpm --filter @heroes/app exec tsx --test test/e2e/keep.e2e.ts`.
- **Executor hero renewal** (`keep-executor.e2e.ts`, in `test:e2e`) hatches a hero, gives it a bag asset, closes its wallet and checks the executor renews it with a later expiry and the same script, value, assets, sheet and state. The file registers the Hero artifact and template when `HEROES_E2E_KEEP_TEMPLATE` is unset.
- **Executor hero renewal after a hunt** (`keep-executor-after-hunt.ts`) checks that the renewed hero has its sheet and state and omits the hunt roll. Hero's hunt entry requires its coin to outlive the session deadline by 21,600 seconds plus `renewWindow`. With the test's stock and hero setup, the after-hunt renewal window is at least 21,600 seconds away, so the case runs apart from `test:e2e`. Run it with `pnpm --filter @heroes/app test:e2e:keep-after-hunt`.
- **Lightning** (`test:e2e:ln`): `test/e2e/lightning.ln.ts` pays and receives over Lightning through a swap solver and claims a handle on an lnurl-server, both named by the Lightning stack file in `HEROES_E2E_LN_STACK`.
- **Renewal while away** (`executor.e2e.ts`, in `test:e2e`): it needs an executor on the stack's operator, its base URL in `HEROES_E2E_EXECUTOR`, and skips its tests without it. A wallet registers with the executor, a second wallet pays 1,000 sats and 21 units of an asset it issued to its twin, both close, and the test waits for the executor to renew that coin: the same script and assets, a value of at least the old one less `MAX_FEE`, and a later expiry. A wallet then reopened from the same key holds it and still receives at the twin. The window the test asks for makes the coin due three minutes after it lands, and the test fails if the coin is not renewed 15 minutes after that. An executor renews a coin by the later of its due time and its expiry less `EXECUTOR_RESERVE`, earlier only when another coin it watches forces a batch first, so one with the default reserve of 15 minutes may wait until 15 minutes before the coin expires, about 23.6 hours after its batch on an operator whose coins live 86,016 seconds, and the test then fails. Run it against an executor started with `EXECUTOR_RESERVE=24h`, as CI does:

  ```sh
  HEROES_E2E_EXECUTOR=http://localhost:7280 pnpm --filter @heroes/app exec tsx --test test/e2e/executor.e2e.ts
  ```

- **Browser** (`test/web`): these scripts drive the Google Chrome on the machine through `playwright-core`, which brings no browser of its own. Each run writes its log, screenshots and worlds to a new directory under `HEROES_E2E_EVIDENCE`, and fails on any console error or warning, failed request, or request to an origin other than the page, the operator, the explorer, the drand relays, the Lightning stack and the executor in `HEROES_E2E_EXECUTOR`.
  - `test:web` (`walkthrough.ts`): two players in two browser contexts create and fund wallets, summon across a reload and give a hero, then go through the cancel and the refusals; a second part runs with a coordination server.
  - `test:web:spend` (`spend.ts`): one summon and one hatch submitted from a page through the world layer.
  - `test:web:replay` (`replay.ts`): the fight replay page at 1280 and 390 pixels, against the engine; no operator.
  - `test:web:act` (`acts/run.ts`) runs the acts named on the command line, or all of them, each against a new world. The acts are `arena`, `breed`, `death`, `fight`, `forge`, `graves`, `hero`, `hunt`, `keep`, `ln`, `market`, `move`, `purse`, `renewal`, `shell` and `wallet`. The `arena`, `breed`, `death`, `graves`, `market`, `shell` and `wallet` acts also start a coordination server. The `ln` and `wallet` acts need `HEROES_E2E_LN_STACK`. With `HEROES_E2E_EXECUTOR`, `renewal` verifies the wallet switches its Arkade receive address and receives a note there, and `keep` verifies automatic hero registration after hatch and again after a bump. The `arena` and `death` acts each add an item to their heroes, then declare it when posting and accepting a challenge. The `market` act uses two wallet origins to list and buy a hero, cancel a second bid, take an item offer and cancel an offer.
  - `pnpm --filter @heroes/app test:web:act move` creates a source world with a hatched hero and a second world with a lane that names it. One browser wallet signs both parts of the move from the receiving roster. The act checks the hero's arrival and the moved status on its source grave page at 1280 and 390 pixels.

#### The stack file

A JSON object describing a running regtest operator. Nothing in the repository writes it; write it for the operator you run.

| Field | Used for |
| --- | --- |
| `arkdUrl` | The operator's URL, for its API and its indexer. |
| `esploraUrl` | The regtest Esplora, for Bitcoin reads and, in browser runs, the page's `VITE_EXPLORER`. |
| `containerPrefix` | The prefix of the operator's container name: a note is minted with `docker exec <containerPrefix>arkd arkd note --amount <sats>` and redeemed in a batch swap. |
| `signerPubkey` | The operator's signer key; part of the shape, read by nothing. |

#### The Lightning stack file

`HEROES_E2E_LN_STACK` names a JSON object with `solver` (the swap solver's `url` and its signed `card`), `lnurl` (an lnurl-server's `baseUrl` and the `domain` of its handles) and `commands`: the argument lists that run `lncli` on a second Lightning node for `makeInvoice`, `payInvoice` and `lookupInvoice`, with `{sats}`, `{memo}`, `{bolt11}` and `{hash}` filled in by the tests.

## Layout

| Path | Holds |
| --- | --- |
| `contracts/kernel`, `contracts/modules`, `contracts/lib` | The Arkade Script sources. |
| `contracts/artifacts` | The compiled artifacts, committed. |
| `contracts/build.mjs` | Builds and checks the artifacts. |
| `src/engine`, `src/world`, `src/server`, `src/web` | The four layers. |
| `src/web/pages`, `src/web/panels`, `src/web/ui`, `src/web/render` | The page's screens, the panels inside them, shared components, and the creature drawings. |
| `test/contracts`, `test/artifacts` | Stand-in contracts for tests, and their artifacts. |
| `test/vm` | The Go VM tables, the fixture and fuzz writers, and `testdata`. |
| `test/e2e` | The end-to-end suite; `lib/` holds its environment and its Arkade and Lightning helpers. |
| `test/web` | The browser scripts, their shared `kit.ts` and `lib.ts`, and the acts in `acts/`. |
| `test/bind-signature.ts`, `test/board-items.ts`, `test/listing.ts` | Helpers the unit tests share; `listing` gives a stub world the module map `instantiate` would. |
| `test/manifests` | `pre-modules.json` checks refusal of a manifest missing `duel.roundCap`. `no-module-list.json` checks that this build derives the `.1` entries from the sections. |
| `tools` | `genesis.ts`; the `balance.ts` and `lineage.ts` simulations; `regtest.ts`, the stack and note helpers that `genesis` and the tests share. |
| `index.html`, `vite.config.ts` | The page's entry and Vite's configuration. |
| `dist` | The built page; ignored by git. |
