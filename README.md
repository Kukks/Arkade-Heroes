# Arkade Heroes

A collectible-hero game on [Arkade](https://docs.arkadeos.com). Every hero is an asset its owner holds, with a genome of expressed and recessive genes. Heroes breed, train, hunt, duel for stakes and, in a death match, die for good, and the survivor may take some of the slain hero's traits. Randomness comes from a public beacon, so anyone can replay and check any fight.

The rules live in Arkade Script contracts compiled with `arkadec`; the TypeScript side builds, checks and replays what the contracts allow. Players keep their keys. The server only coordinates: it can finish steps anyone could finish and list what the ledger already shows, but it cannot move a hero, a stake or a reward that the contracts would not move.

The earlier .NET proof of concept is kept unchanged on the [`archive/dotnet`](https://github.com/Kukks/Arkade-Heroes/tree/archive/dotnet) branch.

## Status

Runs end to end against a local regtest operator. A world exists on Mutinynet ([`deploy/mutinynet/manifest.json`](deploy/mutinynet/manifest.json)), and one image serves its page and coordination server ([deployment guide](deploy/README.md)). Not for real funds: nothing here has been audited.

Built and tested at this commit:

- **Kernel contracts** (`apps/heroes/contracts/kernel/`): `Hero` (identity; owner-signed actions through one `act`: transfer, withdraw, deposit, train, bump, a sale at a signed listing's price, and stash and unstash for the hero's bag of assets; `attest`, `retire`; `keep`, a renewal anyone holding the owner's signed consent can submit, which keeps the hero's script, value, assets and records, and whose consent ends at its expiry or at the hero's next bump, transfer or sale; the session hook that lets a hero follow a module's rules until a deadline, entered only while the hero's coin outlasts the longest session before its renewal opens), `MintLane` and `Offer` (a paid summon mints an egg; neither accepts a coin too near its expiry; the publisher can renew a lane at any time, a swept one included; a lane that names a source world takes in a hero retired there to it, with its serial, genome, sequence and epoch), `BuyOffer` (a bid for one hero at no more than a set price until a set time: the seller gets the price and the rest goes back to the buyer), `GenesisVault`, `Fund`.
- **Modules** (`contracts/modules/`): `Wilds` (a hunt against a creature drawn from the beacon, loot paid from stock), `Duel` (two heroes, one stake, started from a signed order and settled by the loser's own signature or by running the fight in the script) and `DeathMatch` (a duel to the death: the loser is burned, its stake goes to the winner, and the survivor may absorb some of its traits), a duel's round cap being part of its script; and the `Forge`, which mints one of four items for its price in TROPHY and burns that price. A duel or death match applies an item each hero declared in the terms it signed, if the hero's coin still holds that item when the fight is revealed. `ItemOffer` is a standing offer to trade items for sats or for another item, filled whole when two offers cross. Each step leaves the stock or pool coin it spends living long enough for every session under way. A world's manifest lists each module version it runs, with its script and code hash, and each version has pool coins of its own: two versions of a module settle sessions side by side, and an order signed under one still fills under its rules after another is listed.
- **Breeding and death**: two parents make an egg whose child genome is mixed in the script from both parents and the beacon, with the roll recorded on the egg; a hero whose owner signed a deadly session can be killed by its module.
- **World layer** (`apps/heroes/src/world/`): opens a world from its manifest (refusing one that leaves players less than six hours to renew, or a lane whose source world differs from its script), audits its supply (a mint lane whose control coin can no longer be spent closes, and the rest of the world plays on; a lane or Forge coin that a transaction still being completed spends reads busy, not closed) and checks again on every refresh where the world's control units sit, reads heroes from the ledger, builds every spend, checks signed orders and stud offers, decides the next keyless step of any session, and receives and pays over Lightning with `name@domain` handles.
- **Server** (`src/server/`): summons paid offers, hatches eggs, finishes accepted transactions and the Forge purchases whose buyers handed it their signed checkpoints, summons on a free lane while another is busy, renews the world's own coins ahead of anyone else's at the same addresses, each module version's pool coins apart, takes every step of a hunt, duel or death match that needs nobody's signature (a death match's burial included), sells a listed hero to a registered bid that covers its price, frees heroes whose session passed its deadline, and lists heroes, orders, stud offers, graves and the item offers registered with it that trade this world's items or TROPHY, keeping each registration only while its coin exists. It renews no pool coin in a round that could not read every session. It refuses an offer too near expiry to summon and any registration body over 1 KB.
- **Page** (`src/web/`): it can be built for one world and then refuses any other; the play hub, a signing sheet that says what each signature allows, a session strip on every screen, the wallet with assets, handles and Lightning (through the network's solver registry unless the build names one), whose default receive address is a Lightning address the lnurl-server assigns, taking sats over Lightning or Arkade and heroes, and whether an executor renews its coins while the page is closed, summon, hatch, roster, a hero's sections (purse, withdraw all, the bag with stash and unstash, its record, retire, and renewal by an executor while the owner is away, signed again after a bump or when the hero comes back to the wallet), give a hero by code or handle, move a hero here from a world this one names as a source, the hunt, the arena where heroes post, accept and fight duels and death matches with the item each declares, under the rules of the module version each order names, a market screen for heroes and items, breeding with a stud board, the forge, the graveyard with each hero's headstone (a hero retired into another world reads as moved), a hero's history, and the fight replay with its staging and proof.
- **Measurements** (`apps/heroes/tools/`): `balance` and `lineage` measure fight outcomes, gear, matchmaking bands, rarity, progression, breeding and hunts at the parameters the game ships with.
- **Deployment** ([`deploy/README.md`](deploy/README.md)): one image serves the page and runs the coordination server, with its port, volume, variables and health check; a world on a public network is created from a funded wallet key; `list-module` adds a module version to a running world, funding its pool coins and then replacing the manifest once the operator lists them; `register-keep` registers the executor template for `keep`.
- **Reusable packages** (`packages/`), each with a README of its API, tests and limits: [`beacon`](packages/beacon/README.md) (drand verification in TypeScript and Arkade Script), [`keeper`](packages/keeper/README.md) (completes Arkade transactions an indexer still lists as pending), [`packet-state`](packages/packet-state/README.md) (fixed-width records), [`script-math`](packages/script-math/README.md) (Arkade Script's integer and byte builtins in TypeScript), [`signed-actions`](packages/signed-actions/README.md) (domain-separated digests for signed messages), and [`vmtest`](packages/vmtest/README.md) (a Go harness that runs contracts on the Arkade Script VM and pins every refusal to its `require`).

In progress: moving heroes across a change of the operator's signer key, and further server and kernel hardening.

CI runs `pnpm gate` and builds the image on pull requests and pushes to `main`. On `main`, successful checks trigger the [Mutinynet deployment](deploy/README.md#deployments-from-main). A separate workflow runs the operator end-to-end suite against pinned regtest services.

The Mutinynet world is served to players at <https://heroes.mutinynet.arkade.sh>.

## Layout

| Path | What |
|---|---|
| [`apps/heroes/`](apps/heroes/README.md) | The game app; its README covers its scripts, environment variables, tests and layout |
| `apps/heroes/contracts/` | Arkade Script sources (`kernel/`, `modules/`, `lib/`) and their compiled `artifacts/` |
| `apps/heroes/src/engine/` | Pure game rules (fight, genome, breeding) that the contracts mirror |
| `apps/heroes/src/world/` | World layer: manifest, ledger reads, audit, spend builders |
| `apps/heroes/src/server/` | Coordination server (Hono, SQLite) |
| `apps/heroes/src/web/` | The page (React, Vite) |
| `apps/heroes/test/vm/` | VM tables: every contract refusal reached by a row |
| `apps/heroes/test/e2e/` | Runs against a real operator |
| `apps/heroes/test/web/` | Two-player browser walkthroughs (Playwright) |
| `packages/` | Packages meant for other Arkade projects, each with its own README |

## Running it

Needs Node 24, pnpm 10, Go (version in `go.mod`) and `arkadec` built from [arkade-os/compiler](https://github.com/arkade-os/compiler) at the commit pinned in `.github/workflows/ci.yml` (`ARKADEC_REV`), on `PATH` or named by `ARKADEC`.

```sh
pnpm i
pnpm gate        # typecheck, unit tests, build, artifact and fixture checks, VM tables
```

The end-to-end and browser tests need a local Arkade regtest operator ([arkade-regtest](https://github.com/ArkLabsHQ/arkade-regtest)) and a JSON file describing it (`arkdUrl`, `esploraUrl`, `containerPrefix`, `signerPubkey`):

```sh
export HEROES_E2E_STACK=path/to/stack.json HEROES_E2E_EVIDENCE=path/to/evidence
pnpm --filter @heroes/app test:e2e    # operator end-to-end
pnpm --filter @heroes/app test:web    # two-player browser walkthrough (installed Chrome)
pnpm --filter @heroes/app test:web:act purse   # one screen's browser act
```

The `wallet` and `ln` acts also need a Lightning stack described by `HEROES_E2E_LN_STACK`.
