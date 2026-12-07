# Arkade Heroes UI design

## Design philosophy

Start with what the player can do now. The roster shows a hero’s next action, Play offers a route into the Wilds or an active session, and each activity puts its main decision in the scene. The hero’s Field, Training, Kit, Record, and Manage tabs keep progression, equipment, history, and ownership actions close to the hero without competing for the first click. [Play](src/web/pages/Play.tsx) · [Hero page](src/web/pages/HeroPage.tsx)

Make the rules visible through play. A hunt shows how zone and depth affect estimated odds and loot. A fight shows each blow, changing HP, and the final outcome. A hatch goes from watching an egg to meeting the hero. Use the same genome-driven pixel creature across those scenes so the player recognizes a hero by sight. [Creature renderer](src/web/render/Creature.tsx) · [Game engine](src/engine)

Give animation a job. A scan follows the gene strand, a hit follows the replay frame, and the egg opens when the hero’s genome becomes available. Pair each effect with readable state. Keep logs, formulas, and available proofs in disclosures so the player can inspect them when needed. [Hero Record](src/web/ui/HeroRecord.tsx) · [Fight replay](src/web/pages/Fight.tsx) · [Hatch portrait](src/web/ui/Incubation.tsx)

## Visual system

Use the night-blue shell and quiet grid to give creatures and activity scenes room. Use Space Grotesk for headings, copy, and controls, and JetBrains Mono for identifiers, proofs, and compact numerical readouts. Reuse the theme’s colors, corner radii, and button styles. Give individual scenes their own silhouettes and lighting through scoped CSS. [Theme](src/web/theme.css) · [App styles](src/web/app.css)

| Meaning | Tokens and colors | Use |
| --- | --- | --- |
| World and surfaces | `--bg` `#080b11`, `--surface` `#121a25`, `--line` `#24324a` | Shell, panels, and boundaries |
| Reading | `--text` `#e7eefc`, `--muted` `#8595ad` | Primary text and supporting context |
| Action and selection | `--accent` `#35f0d0` | Primary actions, focus, selected genes, and linked stats |
| Waiting and rewards | `--gold` `#ffd447` | Beacon waits, reward amounts, and other scarce resources |
| Outcome | `--ok` `#5be08a`, `--danger` `#ff5a5a` | Success and refusal or permanent loss, with a text label |
| Rarity | Common `#a9b6cc`, Uncommon `#5bd6a0`, Rare `#4db6ff`, Epic `#c07bff`, Legendary `#ffd447` | Creature cards and allele tiers. In Record, a filled dot marks the expressed allele and an outlined square marks the carried allele. |

Use the shared button, focus, and status styles in new scenes. Give controls room to wrap on phones and keep the result and next step in reading order. Record places DNA beside combat stats on wide screens and stacks them on phones, where the related stat values also appear by the selected gene. Its native radio group supports arrow-key navigation. Its scan, turn, and meter animations stop with reduced motion, while the numbers and the selected gene remain visible. [Hero Record styles](src/web/ui/HeroRecord.css)

## Activity patterns

| Activity | What should be visible | Implementation |
| --- | --- | --- |
| Roster and Play | Current hero states and an immediate route to play, resume, or raise a first hero. | [Roster](src/web/pages/Roster.tsx) · [Play](src/web/pages/Play.tsx) |
| Hunt and Arena | The selected hero, the opponent or zone, and the cost or risk of entering. Label hunt odds as estimates and show a death match as permanent. | [Hunt](src/web/pages/Hunt.tsx) · [Arena](src/web/pages/Arena.tsx) · [Death match](src/web/pages/ArenaDeath.tsx) |
| Fight replay | A shared stage for the fighters, current HP, and one caption per beat. Let the player pause, step, change speed, or jump to the end and inspect the log and proof. Derive damage, healing, and outcomes from engine frames. | [Stage and controls](src/web/pages/Fight.tsx) · [Replay data](src/web/fight-replay.ts) |
| Summon and breed | Price or parent roles, the resulting egg, and the round it waits for. Use real parent alleles in the inheritance inspection while the egg previews its generation. | [Summon](src/web/pages/Summon.tsx) · [Breed](src/web/pages/Breed.tsx) |
| Forge and Market | An illustrated recipe or an offer showing what goes out and what comes in. Give browse, compose, and personal trade views their own space. | [Forge](src/web/pages/Forge.tsx) · [Market](src/web/pages/Market.tsx) |
| Hero Record | The hero’s sixteen selectable gene pairs, expressed and carried variants, and linked combat stats or arts. Each stat meter compares the base value to the base maximum at the hero’s level. Keep history and available birth proof with the record. | [Genome and stats](src/web/ui/HeroRecord.tsx) · [Fight math](src/engine/fight.ts) |
| Wallet and Manage | Ownership actions and spending details at the point of decision. Keep funding, receiving, and recovery separate from play. | [Wallet](src/web/pages/WalletPage.tsx) · [Hero page](src/web/pages/HeroPage.tsx) |

Show price and consequences before the player authorizes a spend, transfer, or session. For signed sessions, the sheet lists maximum loss, whether the hero can die, the energy cost, and the deadline. Show pending, refused, and settled states as they are reported. Pictures, meters, and animations explain those states. The wallet and game rules decide what can be signed and how an action resolves. [Signing sheet](src/web/ui/SignSheet.tsx) · [World and contract layers](README.md#layers)

## Interactive review

From the repository root, install the project dependencies and start Vite.

```sh
pnpm install --frozen-lockfile
pnpm --filter @heroes/app dev
```

Open [the design review](http://127.0.0.1:5300/test/web/game-mocks.html), using the port Vite prints if it picks another. [Open the Hero Record directly](http://127.0.0.1:5300/test/web/game-mocks.html?screen=hero-record).

- Select a scene and switch between **Desktop** and **Phone**. Use **Reset preview** to return the selected scene to its sample state.
- In **Hero record**, select gene pairs, press **Scan genome**, and watch the corresponding meters. Verify that allele labels and stat values are legible with reduced motion enabled.
- Change **Preview accent** and enter notes for the selected screen. Both are stored in that browser. **Export notes** downloads a Markdown file with the notes and any chosen accent. The preview color is applied only inside the mock.

The review page reuses the game components with sample heroes, balances, and a replay fixture. It runs without a wallet, chain operator, or funding. Hatch advancement is simulated, and transaction submission works only in the actual game. Use the browser walkthroughs to exercise signed flows with regtest. [Review fixture](test/web/game-mocks.page.tsx) · [Browser scripts](README.md#running-it)
