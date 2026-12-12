# Arkade Heroes UI design

## Design philosophy

Let players choose a champion and play Sky Trials immediately. For online play, lead with a featured hero and its next action. Play opens a map with six destinations. Keep active sessions easy to resume and equipment, history and ownership actions close to the hero. [Welcome](src/web/pages/Welcome.tsx) · [Play](src/web/pages/Play.tsx) · [Hero page](src/web/pages/HeroPage.tsx)

Make the rules visible through play. A hunt shows how zone and depth affect estimated odds and loot. A fight shows each blow, changing HP, and the final outcome. A hatch goes from watching an egg to meeting the hero. Use the same genome-driven pixel creature across those scenes so the player recognizes a hero by sight. [Creature renderer](src/web/render/Creature.tsx) · [Game engine](src/engine)

Give animation a job. A scan follows the gene strand, a hit follows the replay frame, and the egg opens when the hero’s genome becomes available. Pair each effect with readable state. Keep logs, formulas, and available proofs in disclosures so the player can inspect them when needed. [Hero Record](src/web/ui/HeroRecord.tsx) · [Fight replay](src/web/pages/Fight.tsx) · [Hatch portrait](src/web/ui/Incubation.tsx)

## Visual system

Frame scenes in night blue and keep the pixel landscapes visible behind the cast. Use Jersey 10 for display lettering, Space Grotesk for copy and controls, and JetBrains Mono for identifiers, proofs, and compact numerical readouts. Reuse the theme’s colors, corner radii, and button styles. Give individual scenes their own silhouettes and lighting through scoped CSS. [Theme](src/web/theme.css) · [App styles](src/web/app.css)

| Meaning | Tokens and colors | Use |
| --- | --- | --- |
| World and surfaces | `--bg` `#0a1021`, `--surface` `#15203a`, `--line` `#36496b` | Shell, panels, and boundaries |
| Reading | `--text` `#fff7e2`, `--muted` `#acbbd4` | Primary text and supporting context |
| Action and selection | `--accent` `#58e9cb` | Focus, linked actions, selected genes, and linked stats |
| Waiting and rewards | `--gold` `#ffcf59` | Primary actions, selection, beacon waits, and rewards |
| Outcome | `--ok` `#5be08a`, `--danger` `#ff806f` | Success and refusal or permanent loss, with a text label |
| Rarity | Common `#a9b6cc`, Uncommon `#5bd6a0`, Rare `#4db6ff`, Epic `#c07bff`, Legendary `#ffd447` | Creature cards and allele tiers. In Record, a filled dot marks the expressed allele and an outlined square marks the carried allele. |

Use the shared button, focus, and status styles in new scenes. Give controls room to wrap on phones and keep the result and next step in reading order. Record places DNA beside combat stats on wide screens and stacks them on phones, where the related stat values also appear by the selected gene. Its native radio group supports arrow-key navigation. Its scan, turn, and meter animations stop with reduced motion, while the numbers and the selected gene remain visible. [Hero Record styles](src/web/ui/HeroRecord.css)

## Activity patterns

| Activity | What should be visible | Implementation |
| --- | --- | --- |
| Sky Trials | Resume with the last winning hero, next gate and current score. Show the opponent and relic trade-offs. Give losses a tactical retry. Let players replay each win from the podium or race their best run. | [Trials](src/web/pages/Trials.tsx) · [Saved progress](src/web/trial-save.ts) |
| Roster and Play | Current hero states and an immediate route to play, resume, or raise a first hero. | [Roster](src/web/pages/Roster.tsx) · [Play](src/web/pages/Play.tsx) |
| Hunt and Arena | The selected hero, the opponent, and the cost or risk of entering. Hunt and Practice use creature element buttons and a depth slider. Show how the element matchup changes attack damage and how depth changes the creature’s level. Show hunt XP on entry, loot on a win, and estimated odds. Show a death match as permanent. | [Hunt](src/web/pages/Hunt.tsx) · [Arena](src/web/pages/Arena.tsx) · [Death match](src/web/pages/ArenaDeath.tsx) |
| Fight replay | A shared stage for the fighters, current HP, and one caption per beat. Let the player pause, step, change speed, or jump to the end and inspect the log and proof. Derive damage, healing, and outcomes from engine frames. | [Stage and controls](src/web/pages/Fight.tsx) · [Replay data](src/web/fight-replay.ts) |
| Summon and breed | Show the price or parent roles, the resulting egg, and the round it waits for. Use hero portraits to select parents or a stud, and show breeding uses at the point of selection. A hero’s Breed action should carry that hero into the pairing screen. | [Summon](src/web/pages/Summon.tsx) · [Breed](src/web/pages/Breed.tsx) |
| Forge and Market | An illustrated recipe or an offer showing what goes out and what comes in. Give browse, compose, and personal trade views their own space. | [Forge](src/web/pages/Forge.tsx) · [Market](src/web/pages/Market.tsx) |
| Hero Record and Family tree | Label the expressed and carried variants beside the selectable genome. Link genes to combat stats and arts. Each stat meter compares the base value to the base maximum at the hero’s level. Keep the shareable record and family tree open to signed-out visitors. | [Genome and stats](src/web/ui/HeroRecord.tsx) · [Family tree](src/web/pages/FamilyTree.tsx) |
| Compare heroes | Start from the chosen record and let the player choose a second hero by portrait or public link. Show base stats and forecast wins at current levels or at a shared level 10. Let players spar for free, then share the matchup or a replay. | [Compare heroes](src/web/pages/CompareHeroes.tsx) |
| Wallet and Manage | Use one send destination and ask for an amount when the destination needs one. Receive shows the selected rail’s address and copy action. Keep ownership actions and spending details at the point of decision. | [Wallet](src/web/pages/WalletPage.tsx) · [Hero page](src/web/pages/HeroPage.tsx) |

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
- In **Family tree**, select a relative, then follow that hero’s branch or return to the starting record. In **Wallet**, try either sample destination and switch between receive rails.
- Change **Preview accent** and enter notes for the selected screen. Both are stored in that browser. **Export notes** downloads a Markdown file with the notes and any chosen accent. The preview color is applied only inside the mock.

The review page reuses the game components with sample heroes, balances, and a replay fixture. It runs without a wallet, chain operator, or funding. Hatch advancement is simulated, and transaction submission works only in the actual game. Use the browser walkthroughs to exercise signed flows with regtest. [Review fixture](test/web/game-mocks.page.tsx) · [Browser scripts](README.md#running-it)
