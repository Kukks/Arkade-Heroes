# Arkade Heroes

A collectible-hero game on [Arkade](https://docs.arkadeos.com). Every hero is an asset its owner holds, with a genome of expressed and recessive genes. Heroes breed, train, hunt, duel for stakes and, in a death match, die for good, and the survivor may take some of the slain hero's traits. Randomness comes from a public beacon, so anyone can replay and check any fight.

The rules live in Arkade Script contracts compiled with `arkadec`; the TypeScript side builds, checks and replays what the contracts allow. Players keep their keys. The server only coordinates: it can finish steps anyone could finish and list what the ledger already shows, but it cannot move a hero, a stake or a reward that the contracts would not move.

The earlier .NET proof of concept is kept unchanged on the [`archive/dotnet`](https://github.com/Kukks/Arkade-Heroes/tree/archive/dotnet) branch.

## Status

Runs end to end against a local regtest operator only. Not for real funds: nothing here has been audited.

Built and tested at this commit:

- **Kernel contracts** (`apps/heroes/contracts/kernel/`): `Hero` (identity; owner-signed actions through one `act`: transfer, withdraw, deposit, train, bump, and stash and unstash for the hero's bag of assets; `attest`, `retire`; the session hook that lets a hero follow a module's rules until a deadline), `MintLane` and `Offer` (a paid summon mints an egg; neither accepts a coin too near its expiry), `GenesisVault`, `Fund`.
- **Modules** (`contracts/modules/`): `Wilds` (a hunt against a creature drawn from the beacon, loot paid from stock), `Duel` (two heroes, one stake, started from a signed order and settled by the loser's own signature or by running the fight in the script) and `DeathMatch` (a duel to the death: the loser is burned, its stake goes to the winner, and the survivor may absorb some of its traits).
- **Breeding and death**: two parents make an egg whose child genome is mixed in the script from both parents and the beacon, with the roll recorded on the egg; a hero whose owner signed a deadly session can be killed by its module.
- **World layer** (`apps/heroes/src/world/`): opens a world from its manifest, audits its supply, reads heroes from the ledger, builds every spend, checks signed orders and stud offers, decides the next keyless step of any session, and receives and pays over Lightning with `name@domain` handles.
- **Server** (`src/server/`): summons paid offers, hatches eggs, finishes accepted transactions, renews the world's own coins, finishes hunts and duels nobody finishes, and lists heroes, orders, stud offers and graves.
- **Page** (`src/web/`): the play hub, a signing sheet that says what each signature allows, a session strip on every screen, the wallet with assets, handles and Lightning, summon, hatch, roster, a hero's purse (deposit, withdraw, take back), give a hero by code or handle, and the fight replay with its staging and proof.
- **Reusable packages** (`packages/`): `beacon` (drand verification in TypeScript and Arkade Script), `keeper`, `packet-state`, `script-math`, `signed-actions`, and `vmtest` (a Go harness that runs contracts on the Arkade Script VM and pins every refusal to its `require`).

In progress: kernel fixes, the world audit and the renewal window, the hero panels (train, withdraw all, bag, retire), the keepers learning the death match, the hunt, duel and breeding screens, server hardening, and a README for every package.

CI runs `pnpm gate` on every pull request and every push to `main`, and the operator end-to-end suite against a pinned regtest operator on every push to `main`.

Next: the death-match screen, graves and history, and items.

## Layout

| Path | What |
|---|---|
| `apps/heroes/contracts/` | Arkade Script sources (`kernel/`, `modules/`, `lib/`) and their compiled `artifacts/` |
| `apps/heroes/src/engine/` | Pure game rules (fight, genome, breeding) that the contracts mirror |
| `apps/heroes/src/world/` | World layer: manifest, ledger reads, audit, spend builders |
| `apps/heroes/src/server/` | Coordination server (Hono, SQLite) |
| `apps/heroes/src/web/` | The page (React, Vite) |
| `apps/heroes/test/vm/` | VM tables: every contract refusal reached by a row |
| `apps/heroes/test/e2e/` | Runs against a real operator |
| `apps/heroes/test/web/` | Two-player browser walkthroughs (Playwright) |
| `packages/` | Packages meant for other Arkade projects |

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
