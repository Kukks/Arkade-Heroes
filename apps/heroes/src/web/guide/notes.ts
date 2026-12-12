import { battleNotes } from "./battleNotes.ts";
import { originNotes } from "./originNotes.ts";
import { tradeNotes } from "./tradeNotes.ts";

// Each step follows reading order, inputs first and then outputs.
export const notes: Readonly<Record<string, readonly (readonly string[])[]>> = {
  ...originNotes, ...battleNotes, ...tradeNotes,
};

const terms: Record<string, string> = {
  SEQ: "A counter for new heroes. Each egg uses one unit so the hatchery can assign a fresh serial number.",
  GEN0: "The supply of founder eggs is limited. Each new founder costs one unit. Bred eggs don’t use any.",
  HERO: "The number of units on the coin is the hero’s serial number. Even a huge number of units represents one hero.",
  HERO_CTRL: "The hatchery needs this token to issue HERO units for new eggs. It keeps the token for the next egg.",
  GEAR_CTRL: "This token lets the forge issue new gear. The forge keeps it so the next player can craft too.",
  TROPHY: "These are the prizes you collect from successful hunts. The forge uses them up to make gear.",
  "Packet 72": "The hero’s sheet. It tells you who owns the hero and holds its genes after hatching.",
  "Packet 73": "The hero’s changing state. This record tracks experience, energy timing and any activity in progress.",
  "Packet 74": "An extra record for a particular activity. It can hold a hunt result, a fight in progress or the parents’ genes.",
  drand: "A public draw with numbered rounds. Choosing a future round first lets everyone check the same result later.",
  VTXO: "A coin on Arkade. It can carry sats and game assets together. A script sets the rules for spending it.",
  "session ID": "A unique tag for one adventure or fight. Both sides of a duel must refer to the same match.",
  "payout program": "The payment destination you approve for rewards and other payouts.",
  epoch: "The version of a hero’s ownership record. Advancing it makes earlier permissions tied to that version expire.",
  energyAt: "The time the game counts from when it works out how much energy your hero has recovered.",
  "SHA-256": "A way to turn data into a fixed string of bytes. Anyone using the same inputs gets the same result.",
};

const pattern = new RegExp(`\\b(${Object.keys(terms).join("|").replaceAll("Packet", "[Pp]acket")})\\b`);

export function explainTerms(text: string) {
  return text.split(pattern).map((label, i) => ({
    label, note: i % 2 ? terms[label.replace(/^packet/, "Packet")] : undefined,
  }));
}
