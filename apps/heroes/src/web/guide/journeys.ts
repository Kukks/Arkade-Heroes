import { origins } from "./origins.ts";
import { combat } from "./combat.ts";
import { trade } from "./trade.ts";
import type { Journey } from "./types.ts";

const start: Journey = {
  id: "start", title: "Your first adventure", teaser: "Learn the ropes in Sky Trials. Then meet the heroes you can own.",
  caution: "This guide is a rehearsal. None of its steps asks for a signature or spends sats.",
  steps: [
    {
      title: "Pick your champion", scene: "map", kind: "local",
      story: "Meet your three loaners. Pick one to lead this tour. In Sky Trials you can swap champions and relics before each of five gates.",
      inputs: ["UTC date", "Gate number"], outputs: ["Daily opponent", "Fixed rolls"],
      auth: "Free play runs in your browser. No wallet, signature or Arkade transaction is involved.",
      detail: "gateFor derives candidates from the day and gate, then checks the 12 hero and relic pairs. At least two different relics must have a winning option so a cooldown cannot block the gate.",
      scripts: [],
    },
    {
      title: "Turn a loss around", scene: "fight", kind: "local",
      story: "Scout shows which moves your gear changes. Watch the fight, then drag the HP chart in Review moves to see where it swung. Try a new pairing if you lose.",
      inputs: ["Hero + relic", "Opponent", "Gate seed"], outputs: ["Move log", "HP left", "Gate score"],
      auth: "The browser replays the same rolls on a retry. The fight library below shows the related online rules.",
      detail: "The TypeScript engine plays up to five rounds. A knockout wins. Otherwise the larger fraction of starting HP wins, with ties going to A. A win scores 100 plus the whole percent of HP left and 10 per unused round.",
      scripts: ["fight.decision"],
    },
    {
      title: "Collect the four marks", scene: "reward", kind: "local",
      story: "A winning relic rests for one gate. Win with all four relics on one hero to reveal their gilded mantle. Send a challenge link to race a friend through the same gates.",
      inputs: ["Day", "Winning choices"], outputs: ["Verified run score", "Rival pace"],
      auth: "A challenge link carries choices. It makes no claim about who played them.",
      detail: "The recipient replays each gate, rejects losses and consecutive uses of a relic, and recomputes the score. Marks stay in the local browser and only affect appearance.",
      scripts: [],
    },
    {
      title: "Step into the world", scene: "hero", kind: "record",
      story: "Online heroes have an owner, family and history. Their records travel with them when they change hands. Sats are small units of bitcoin. Review the price and the world before paying.",
      inputs: ["Hero coin", "Packet records"], outputs: ["Owner", "Traits", "Current state"],
      auth: "Reading a hero needs no owner signature. An owner action must follow the script on that hero’s coin.",
      detail: "An Arkade virtual transaction output (VTXO) carries HERO units equal to the serial. Packet 72 is the sheet, 73 the state and 74 an optional roll. The serial links each record to its hero.",
      scripts: ["hero.hero", "hero.act"],
    },
  ],
};

const growth: Journey = {
  id: "training", title: "A hero grows", teaser: "Spend energy to level up. Take on different challenges to earn a title.",
  caution: "Mastery tells the story of past wins. A title adds no combat bonus and does not change Forge prices.",
  steps: [
    {
      title: "Bank some energy", scene: "beacon", kind: "calculation",
      story: "An online hero recovers one energy every six minutes, up to 100. Take a breather between adventures. The clock keeps ticking while you’re away.",
      inputs: ["Energy timestamp", "Current time"], outputs: ["Spendable energy"],
      auth: "The browser estimates the available energy. The hero script checks it when you act.",
      detail: "The state stores energyAt. Subtract the later of energyAt and the 100-unit recharge horizon from the current time, then count whole 360-second intervals. No periodic refill transaction is needed.",
      scripts: ["hero.charged"],
    },
    {
      title: "Train for a level", scene: "hero",
      story: "Send a fresh hero to train. Spend ten energy and they’ll earn 100 XP, enough for level 2. They’ll need another 125 XP to reach level 3.",
      inputs: ["Idle hero · 0 XP"], outputs: ["Same hero · 100 XP"],
      auth: "The owner signs a training action for 10 energy with a deadline.",
      detail: "Hero.act takes action code 4. Input 0 recreates the hero at output 0 with the same script, sats and assets. Packet 73 advances the sequence and energy clock and grants 10 XP per energy. Level is floor(√(XP / 25)), capped at 98.",
      scripts: ["hero.act", "hero.raised", "auth.actionDigest"],
    },
    {
      title: "Earn a name", scene: "reward", kind: "calculation",
      story: "Even a top-level hero has work to do. Explore deeper zones, beat strong rivals and win with different equipment. Repeating the same matchup won’t fill the whole record.",
      inputs: ["XP", "Hunt results", "Duel results"], outputs: ["Mastery", "Title"],
      auth: "The client reads the available history. It issues no new asset or transaction for a title.",
      detail: "In a gear world the 100 points split into 20 for levels, 32 for zones, 28 for distinct rivals and 20 for equipment. Counted duel wins require an opponent at least 90% of your equipped rating. Missing history can understate progress.",
      scripts: [],
    },
  ],
};

const machinery: Journey = {
  id: "inside", title: "Inside a transaction", teaser: "Follow a hero transfer from the owner’s approval to its new home.",
  caution: "This example transfers the hero and everything in its purse and bag. Check the recipient before approving a real gift.",
  steps: [
    {
      title: "Where heroes begin", scene: "egg",
      story: "Every world starts with a limited supply of eggs. The publisher moves the counters into a mint lane, the hatchery’s supply chest. This happens at setup, long before a gift.",
      inputs: ["Genesis vault"], outputs: ["Mint lane"],
      auth: "The world publisher signs the vault binding.",
      detail: "GenesisVault.bind consumes one input. Output 0 must match the lane program and keep the vault’s sats and assets, including HERO_CTRL, SEQ and GEN0. No asset group may change supply in this transaction.",
      scripts: ["genesis_vault.bind", "mint_lane.summon"],
    },
    {
      title: "Check who gets the hero", scene: "duo", kind: "signature",
      story: "A friend gives you their player card. It ties their owner key to the address that will receive future payouts. Check that you picked the right friend.",
      inputs: ["World ID", "Payout program"], outputs: ["Signed player card"],
      auth: "The recipient signs the card with their key. This alone cannot move your hero.",
      detail: "Auth.cardDigest separates payout cards from owner actions. The transfer branch checks the signature against the supplied key and binds the recipient program to this world.",
      scripts: ["auth.cardDigest", "hero.act"],
    },
    {
      title: "Pass the torch", scene: "trade",
      story: "Approve a gift and the hero changes hands. Their name in the ledger is still the same serial. Their purse and gear go along for the ride.",
      inputs: ["Your idle hero"], outputs: ["Friend’s hero"],
      auth: "The current owner signs the transfer. The signed card supplies the new owner and payout program.",
      detail: "For code 1, the action digest binds world ID, code, serial, sequence, new key and program, and expiry. Hero.act requires one input and preserves value and assets at output 0. Packet 72 changes owner and packet 73 advances the epoch.",
      scripts: ["hero.act", "auth.actionDigest", "hero.bumped"],
    },
    {
      title: "Finish the handoff", scene: "shield", kind: "record",
      story: "The operator checks the move and returns a receipt. The game checks the transaction ID before it finishes the handoff. This is the last part of the same gift.",
      inputs: ["Ark transaction", "Checkpoint transactions"], outputs: ["Checked Ark txid", "Finalized transfer"],
      auth: "The operator returns signed checkpoints. The client sends them back for finalization.",
      detail: "world/tx.ts assembles inputs with their unlock arguments, outputs, assets and packets. submitTx returns the ID and signed checkpoints. assertSubmittedArkTxid compares the ID to the submitted transaction before finalizeTx.",
      scripts: ["hero.act"],
    },
  ],
};

const paths = [...origins, ...trade, ...combat, start, growth, machinery];
export const chapters = [
  ["start", "Start here"], ["summon", "Summon"], ["hunt", "Hunt"], ["training", "Level up"],
  ["forge", "Forge"], ["duel", "Duel"], ["breed", "Breed"], ["market", "Hero market"],
  ["items", "Item trades"], ["death", "Death match"], ["keep", "Recovery"], ["inside", "Transfer"],
].map(([id, name]) => ({ ...paths.find(path => path.id === id)!, name: name! }));

export function guideRoute(query: URLSearchParams) {
  const index = Math.max(0, chapters.findIndex(c => c.id === query.get("chapter")));
  const chapter = chapters[index]!;
  const step = Number(query.get("step")) - 1;
  const at = Number.isInteger(step) && step >= 0 && step < chapter.steps.length ? step : 0;
  const technical = query.get("view") === "tx";
  const script = query.get("script") || "";
  return { index, chapter, at, technical, script };
}

export function guidePath(id: string, at = 0, technical = false, script = "") {
  const q = new URLSearchParams({ chapter: id });
  if (at) q.set("step", String(at + 1));
  if (technical) q.set("view", "tx");
  if (script) q.set("script", script);
  return `#/guide?${q}`;
}
