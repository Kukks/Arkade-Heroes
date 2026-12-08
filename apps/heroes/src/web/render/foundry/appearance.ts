import { GENOME_BYTES, Locus, expressed, variantOf } from "../../../engine/genome.ts";

export { fitCrest } from "./crest-fit.ts";
export { CREST_MOUNTS, FRAME_MOUNTS } from "./mounts.ts";

export const FRAMES = [
  { name: "Ember Guard", role: "Crimson knight", description: "Red parade armor polished by years of keeping watch." },
  { name: "Bastion", role: "Fortress guardian", description: "Wide graphite plating with seams bound in brass." },
  { name: "Moonblade", role: "Masked duelist", description: "Silver plate catches the light beneath a violet visor." },
  { name: "Tide Diver", role: "Salvage diver", description: "A rounded pressure suit for exploring flooded ruins." },
  { name: "Grove Ranger", role: "Woodland scout", description: "An olive hood and light armor for keeping to the treeline." },
  { name: "Stormrunner", role: "Recon pilot", description: "A cobalt flight suit for taking the shortcut through a storm." },
  { name: "Sunward", role: "Desert knight", description: "Sand-colored armor with gilt edges that catch the desert sun." },
  { name: "Beacon", role: "Wayfinding automaton", description: "A green chassis with a screen face that doubles as a signal lamp." },
  { name: "Frost Warden", role: "Glacier gladiator", description: "Broad steel armor scarred by bouts on the ice." },
  { name: "Rift Mage", role: "Portal caster", description: "A magenta-lined robe drawn tight over an indigo casting suit." },
  { name: "Thunder Bard", role: "Battle drummer", description: "Copper armor tuned to carry a beat across the arena." },
  { name: "Obsidian Seer", role: "Spell knight", description: "A violet glow escapes the seams of black armor." },
  { name: "Rail Gunner", role: "Rail sentinel", description: "A long, angular suit with an amber visor and steel shoulder guards." },
  { name: "Bulwark Crawler", role: "Tracked defender", description: "A low, wide chassis built to keep moving through fallen walls." },
  { name: "Signal Wisp", role: "Signal courier", description: "A hovering chassis that sends its calls in bursts of light." },
  { name: "Masonry Golem", role: "Stone guardian", description: "Lichen and mortar mark the slabs of an old workshop sentinel." },
  { name: "Ash Revenant", role: "Cinder knight", description: "Embers glow beneath a scorched suit of armor." },
  { name: "Magnet Smith", role: "Field engineer", description: "Brass fittings and heavy gloves for work at the forge." },
  { name: "Void Monk", role: "Tidal mystic", description: "A deep indigo hood frames a faintly lit visor." },
  { name: "Circuit Ronin", role: "Wandering duelist", description: "Thin neon traces mark the seams of a layered suit." },
  { name: "Lantern Saint", role: "Lantern keeper", description: "An ivory suit lit by the amber glow at its center." },
  { name: "Prism Core", role: "Crystal automaton", description: "Light splits across the facets of a hovering crystal chassis." },
  { name: "Foundry Titan", role: "Furnace automaton", description: "A heavy industrial frame with the glow of a furnace behind its grilles." },
  { name: "Skyline Ace", role: "Stunt pilot", description: "A trim flight suit with bright markings for the city air races." },
] as const;

export const MANTLES = [
  { name: "Ember Pennants" }, { name: "Bastion Aegis" }, { name: "Lunar Blades" },
  { name: "Pressure Tanks" }, { name: "Ranger Cloak" }, { name: "Static Fins" },
  { name: "Sun Banners" }, { name: "Beacon Pack" }, { name: "Glacier Plates" },
  { name: "Rift Array" }, { name: "Thunder Drums" }, { name: "Obsidian Shroud" },
  { name: "Rail Spines" }, { name: "Track Shields" }, { name: "Signal Satellites" },
  { name: "Slab Braces" }, { name: "Ash Streamers" }, { name: "Induction Coils" },
  { name: "Void Tassels" }, { name: "Circuit Scabbards" }, { name: "Lantern Rig" },
  { name: "Prism Arrays" }, { name: "Foundry Pistons" }, { name: "Skyline Thrusters" },
] as const;

export const CRESTS = [
  { name: "Ember Plume" }, { name: "Bastion Brow" }, { name: "Lunar Diadem" },
  { name: "Pressure Crown" }, { name: "Ranger Hood Pin" }, { name: "Static Fork" },
  { name: "Sun Crown" }, { name: "Beacon Antenna" }, { name: "Glacier Crown" },
  { name: "Rift Sigil" }, { name: "Thunder Crest" }, { name: "Obsidian Halo" },
  { name: "Rail Crest" }, { name: "Track Beacon" }, { name: "Signal Arc" },
  { name: "Keystone Crown" }, { name: "Ash Emblem" }, { name: "Magnet Clips" },
  { name: "Void Knot" }, { name: "Circuit Crest" }, { name: "Lantern Halo" },
  { name: "Prism Tiara" }, { name: "Foundry Studs" }, { name: "Skyline Vane" },
] as const;

export interface Paint {
  readonly name: string;
  readonly color: string;
  readonly saturation: number;
  readonly brightness: number;
}

export const BODY_PAINTS: readonly Paint[] = [
  { name: "Original", color: "#bcae99", saturation: 1, brightness: 1 },
  { name: "Vermilion", color: "#ed5e47", saturation: 1.65, brightness: 1.11 },
  { name: "Bloodstone", color: "#8e3545", saturation: 1.7, brightness: 0.68 },
  { name: "Sunburst", color: "#ffcb68", saturation: 1.78, brightness: 1.28 },
  { name: "Copper", color: "#b77345", saturation: 1.35, brightness: 0.84 },
  { name: "Citron", color: "#c5e56b", saturation: 1.7, brightness: 1.2 },
  { name: "Emerald", color: "#5bd19a", saturation: 1.68, brightness: 1.12 },
  { name: "Pine", color: "#437763", saturation: 1.17, brightness: 0.69 },
  { name: "Lagoon", color: "#45c9c1", saturation: 1.65, brightness: 1.08 },
  { name: "Glacier", color: "#b0e2f5", saturation: 0.77, brightness: 1.38 },
  { name: "Ultramarine", color: "#626eec", saturation: 1.8, brightness: 1.13 },
  { name: "Ink", color: "#53567f", saturation: 1.32, brightness: 0.67 },
  { name: "Amethyst", color: "#b681e8", saturation: 1.65, brightness: 1.16 },
  { name: "Fuchsia", color: "#e96dc7", saturation: 1.72, brightness: 1.18 },
  { name: "Porcelain", color: "#ede7df", saturation: 0.12, brightness: 1.52 },
  { name: "Graphite", color: "#545660", saturation: 0.1, brightness: 0.6 },
];

export const MANTLE_PAINTS: readonly Paint[] = [
  { name: "Original", color: "#bcae99", saturation: 1, brightness: 1 },
  { name: "Fire silk", color: "#fb7546", saturation: 1.85, brightness: 1.18 },
  { name: "Oxblood", color: "#922d4c", saturation: 1.8, brightness: 0.69 },
  { name: "Marigold", color: "#ffcd48", saturation: 1.96, brightness: 1.32 },
  { name: "Tanned leather", color: "#a77a57", saturation: 0.59, brightness: 0.82 },
  { name: "Lichen", color: "#d3d779", saturation: 1.15, brightness: 1.14 },
  { name: "Fern", color: "#81ca69", saturation: 1.65, brightness: 1.04 },
  { name: "Forest velvet", color: "#3d7855", saturation: 1.26, brightness: 0.65 },
  { name: "Sea glass", color: "#88dac8", saturation: 1.09, brightness: 1.28 },
  { name: "Ice silk", color: "#b5dfff", saturation: 0.7, brightness: 1.46 },
  { name: "Cobalt", color: "#5473ed", saturation: 1.92, brightness: 1.14 },
  { name: "Midnight", color: "#424d86", saturation: 1.38, brightness: 0.6 },
  { name: "Wisteria", color: "#c09bf0", saturation: 1.45, brightness: 1.26 },
  { name: "Orchid", color: "#ea79bd", saturation: 1.8, brightness: 1.16 },
  { name: "Ghost linen", color: "#e9edf0", saturation: 0.05, brightness: 1.58 },
  { name: "Charcoal velvet", color: "#52525d", saturation: 0.05, brightness: 0.52 },
];

export const CREST_FINISHES: readonly Paint[] = [
  { name: "Original", color: "#bcae99", saturation: 1, brightness: 1 },
  { name: "Rose gold", color: "#eb9e90", saturation: 1.15, brightness: 1.28 },
  { name: "Gilt", color: "#f6ca63", saturation: 1.8, brightness: 1.27 },
  { name: "Oxidized copper", color: "#6bc9ab", saturation: 1.32, brightness: 0.94 },
  { name: "Sapphire enamel", color: "#6a92ed", saturation: 1.85, brightness: 1.17 },
  { name: "Opal", color: "#cebcf5", saturation: 1.05, brightness: 1.44 },
  { name: "Polished silver", color: "#d8dce2", saturation: 0.02, brightness: 1.49 },
  { name: "Black steel", color: "#505662", saturation: 0.05, brightness: 0.53 },
];

const traits = {
  frame: { locus: Locus.BODY, options: FRAMES },
  mantle: { locus: Locus.PATTERN, options: MANTLES },
  crest: { locus: Locus.CREST, options: CRESTS },
  bodyPaint: { locus: Locus.PALETTE, options: BODY_PAINTS },
  mantlePaint: { locus: Locus.EYES, options: MANTLE_PAINTS },
  crestFinish: { locus: Locus.AURA, options: CREST_FINISHES },
} as const;

export type HeroLook = Readonly<Record<keyof typeof traits, number>>;

export const PORTRAIT_COMBINATIONS = Object.values(traits).reduce(
  (count, { options }) => count * options.length,
  1,
);

function traitIndex(allele: number, optionCount: number): number {
  return variantOf(allele) % optionCount;
}

export function lookForGenome(genome: Uint8Array): HeroLook {
  if (genome.length !== GENOME_BYTES) throw new RangeError("Invalid hero genome length.");
  const index = (name: keyof HeroLook) => {
    const { locus, options } = traits[name];
    return traitIndex(expressed(genome, locus), options.length);
  };
  return {
    frame: index("frame"), mantle: index("mantle"), crest: index("crest"),
    bodyPaint: index("bodyPaint"), mantlePaint: index("mantlePaint"), crestFinish: index("crestFinish"),
  };
}

export function appearanceForAllele(locus: number, allele: number): string | undefined {
  const trait = Object.values(traits).find((candidate) => candidate.locus === locus);
  return trait?.options[traitIndex(allele, trait.options.length)]?.name;
}
