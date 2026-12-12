type Group = "Kernel" | "Modules" | "Libraries";
type Reader = () => Promise<{ default: string }>;

function book(id: string, name: string, group: Group, purpose: string, read: Reader) {
  const folder = group === "Libraries" ? "lib" : group.toLowerCase();
  const shared = id === "auth" ? "signed-actions" : id === "drand" ? "beacon" : null;
  const path = shared ? `packages/${shared}/contracts/${id}.ark` : `apps/heroes/contracts/${folder}/${id}.ark`;
  return { id, name, group, purpose, path, load: async () => (await read()).default };
}

export const scripts = [
  book("hero", "Hero", "Kernel", "Checks who owns a hero and which changes its next adventure can make.",
    () => import("../../../contracts/kernel/hero.ark?raw")),
  book("offer", "Offer", "Kernel", "Locks the summoning payment to an egg that belongs to the player who paid.",
    () => import("../../../contracts/kernel/offer.ark?raw")),
  book("mint_lane", "MintLane", "Kernel", "Issues new eggs and keeps track of which serial number comes next.",
    () => import("../../../contracts/kernel/mint_lane.ark?raw")),
  book("genesis_vault", "GenesisVault", "Kernel", "Hands the starting counters to a mint lane when the world opens.",
    () => import("../../../contracts/kernel/genesis_vault.ark?raw")),
  book("fund", "Fund", "Kernel", "Moves a deposit into a hero owned by the player who made it.",
    () => import("../../../contracts/kernel/fund.ark?raw")),
  book("buy_offer", "BuyOffer", "Kernel", "Checks that a bid buys the named hero within the buyer’s price and time limits.",
    () => import("../../../contracts/kernel/buy_offer.ark?raw")),
  book("wilds", "Wilds", "Modules", "Builds a wild opponent, runs the hunt and pays out trophies on a win.",
    () => import("../../../contracts/modules/wilds.ark?raw")),
  book("duel", "Duel", "Modules", "Advances a duel in rounds and settles the stake between the two heroes.",
    () => import("../../../contracts/modules/duel.ark?raw")),
  book("death_match", "DeathMatch", "Modules", "Runs a fight with permanent loss and checks what the survivor inherits.",
    () => import("../../../contracts/modules/death_match.ark?raw")),
  book("forge", "Forge", "Modules", "Burns the required trophies to make one item of the chosen kind.",
    () => import("../../../contracts/modules/forge.ark?raw")),
  book("item_offer", "ItemOffer", "Modules", "Checks a trade pays its maker the agreed assets and sats before expiry.",
    () => import("../../../contracts/modules/item_offer.ark?raw")),
  book("fight", "Fight", "Libraries", "Turns traits and rolls into turns, damage and a decision at the bell.",
    () => import("../../../contracts/lib/fight.ark?raw")),
  book("genetics", "Genetics", "Libraries", "Mixes inherited traits and checks which traits a survivor can absorb.",
    () => import("../../../contracts/lib/genetics.ark?raw")),
  book("gear", "Gear", "Libraries", "Applies the equipped item’s bonus to a fighter’s stats.",
    () => import("../../../contracts/lib/gear.ark?raw")),
  book("auth", "Auth", "Libraries", "Gives actions, logins and payout cards distinct messages to sign.",
    () => import("../../../../../packages/signed-actions/contracts/auth.ark?raw")),
  book("drand", "Drand", "Libraries", "Checks the public beacon’s round and signature before the game uses its randomness.",
    () => import("../../../../../packages/beacon/contracts/drand.ark?raw")),
];

export function functionsOf(source: string) {
  return source.split(/\r?\n/).flatMap((text, i) => {
    const match = /^\s*(private\s+)?function\s+(\w+)\s*\(/.exec(text);
    return match ? [{ name: match[2]!, line: i + 1, private: Boolean(match[1]) }] : [];
  });
}

export function importsOf(source: string) {
  const ids = new Set(Array.from(source.matchAll(/^import "[^"]*\/(\w+)\.ark"/gm), m => m[1]));
  return scripts.filter(script => ids.has(script.id));
}
