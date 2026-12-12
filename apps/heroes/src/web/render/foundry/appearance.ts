import { GENOME_BYTES, Locus, expressed, tierOf, variantOf } from "../../../engine/genome.ts";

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
  { name: "Copper Strider", role: "Long-range courier", description: "Tall copper joints carry this courier across broken roads." },
  { name: "Tunnel Surveyor", role: "Underground surveyor", description: "A low, reinforced frame for mapping passages beneath the city." },
  { name: "Relay Sentry", role: "Signal guard", description: "An upright relay chassis built to keep the signal in view." },
  { name: "Forge Squire", role: "Workshop defender", description: "Broad mitts and an industrial shell protect the works." },
  { name: "Dusk Pilgrim", role: "Twilight traveler", description: "A narrow traveling frame wrapped in dusk-colored cloth." },
  { name: "Glass Scribe", role: "Crystal archivist", description: "Translucent armor houses the scribe's delicate instruments." },
  { name: "Reef Walker", role: "Deepwater explorer", description: "A wide pressure shell and firm footing suit the sea floor." },
  { name: "Vector Monk", role: "Kinetic adept", description: "Its angular frame leans into every sudden change of direction." },
  { name: "Meteor Knight", role: "Impact knight", description: "Layered armor shields the frame like the crust of a meteor." },
  { name: "Cold-Iron Seer", role: "Iron oracle", description: "A rigid mask shelters the vision at the center of the frame." },
  { name: "Arc Runner", role: "Circuit racer", description: "A light sprint frame channels current through its joints." },
  { name: "Echo Marshal", role: "Resonance officer", description: "Wide resonators carry its calls across the field." },
  { name: "Quake Engine", role: "Seismic automaton", description: "A low, massive frame built around a seismic core." },
  { name: "Astral Diver", role: "Starlight navigator", description: "A sealed suit for navigating the gaps between stars." },
  { name: "Rift Regent", role: "Rift sovereign", description: "A high collar and long silhouette mark the ruler of a fractured realm." },
  { name: "Citadel Walker", role: "Walking fortress", description: "Fortress plates turn its broad frame into moving cover." },
  { name: "Comet Lancer", role: "Meteor patrol", description: "A tapered flight frame points toward its next charge." },
  { name: "Mirror Oracle", role: "Reflection keeper", description: "Its reflective plates hold a glimpse of a different angle." },
  { name: "Solar Colossus", role: "Sun-forged giant", description: "A towering shell holds the glow of a solar forge." },
  { name: "Crownless King", role: "Exiled sovereign", description: "A sweeping royal silhouette carries the scars of exile." },
  { name: "Paradox Core", role: "Shifting construct", description: "Several offset planes enclose a single unstable core." },
  { name: "Horizon Seraph", role: "Horizon sentinel", description: "A suspended frame keeps watch at the edge of the sky." },
  { name: "Blackstar Revenant", role: "Void revenant", description: "A dark armored outline traces the light it has swallowed." },
  { name: "Atlas Prime", role: "Prime automaton", description: "Its massive chassis carries the last engines of Atlas." },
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
  { name: "Copper Sails" }, { name: "Tunnel Plate" }, { name: "Relay Rods" },
  { name: "Forge Vents" }, { name: "Dusk Shawl" }, { name: "Glass Leaves" },
  { name: "Reef Boilers" }, { name: "Vector Blades" }, { name: "Meteor Slabs" },
  { name: "Cold-Iron Wings" }, { name: "Arc Conductors" }, { name: "Echo Spurs" },
  { name: "Quake Columns" }, { name: "Astral Flares" }, { name: "Rift Throne" },
  { name: "Citadel Plates" }, { name: "Comet Streamers" }, { name: "Mirror Array" },
  { name: "Solar Disc" }, { name: "Crown Banner" }, { name: "Paradox Orbit" },
  { name: "Horizon Gates" }, { name: "Blackstar Shroud" }, { name: "Atlas Engines" },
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
  { name: "Copper Ridge" }, { name: "Survey Lamp" }, { name: "Relay Dish" },
  { name: "Forge Visor" }, { name: "Dusk Brooch" }, { name: "Glass Quill" },
  { name: "Reef Diadem" }, { name: "Vector Prongs" }, { name: "Meteor Crown" },
  { name: "Cold-Iron Halo" }, { name: "Arc Fork" }, { name: "Echo Pin" },
  { name: "Quake Helm" }, { name: "Astral Ring" }, { name: "Rift Crown" },
  { name: "Citadel Pennon" }, { name: "Comet Crest" }, { name: "Mirror Sigil" },
  { name: "Solar Crown" }, { name: "King's Fragment" }, { name: "Paradox Glyph" },
  { name: "Horizon Halo" }, { name: "Blackstar Diadem" }, { name: "Atlas Beacon" },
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

const COMMON_PIECES = 24;
const PIECES_PER_TIER = 6;
const LEGENDARY_TIER = 4;

export function availablePieceCount(tier: number): number {
  return COMMON_PIECES + PIECES_PER_TIER * Math.min(LEGENDARY_TIER, Math.max(0, tier));
}

export function pieceTier(index: number): number {
  return Math.max(0, Math.ceil((index + 1 - COMMON_PIECES) / PIECES_PER_TIER));
}

const traits = {
  frame: { locus: Locus.BODY, options: FRAMES, tiered: true },
  mantle: { locus: Locus.PATTERN, options: MANTLES, tiered: true },
  crest: { locus: Locus.CREST, options: CRESTS, tiered: true },
  bodyPaint: { locus: Locus.PALETTE, options: BODY_PAINTS, tiered: false },
  mantlePaint: { locus: Locus.EYES, options: MANTLE_PAINTS, tiered: false },
  crestFinish: { locus: Locus.AURA, options: CREST_FINISHES, tiered: false },
} as const;

export type HeroLook = Readonly<Record<keyof typeof traits, number>>;

export const PORTRAIT_COMBINATIONS = Object.values(traits).reduce(
  (count, { options }) => count * options.length,
  1,
);

function traitIndex(allele: number, trait: (typeof traits)[keyof HeroLook]): number {
  const variant = variantOf(allele);
  if (!trait.tiered) return variant % trait.options.length;
  return variant < availablePieceCount(tierOf(allele)) ? variant : variant % COMMON_PIECES;
}

export function frameForAllele(allele: number): number {
  return traitIndex(allele, traits.frame);
}

export function lookForGenome(genome: Uint8Array): HeroLook {
  if (genome.length !== GENOME_BYTES) throw new RangeError("Invalid hero genome length.");
  const index = (name: keyof HeroLook) => {
    const trait = traits[name];
    return traitIndex(expressed(genome, trait.locus), trait);
  };
  return {
    frame: index("frame"), mantle: index("mantle"), crest: index("crest"),
    bodyPaint: index("bodyPaint"), mantlePaint: index("mantlePaint"), crestFinish: index("crestFinish"),
  };
}

export function appearanceForAllele(locus: number, allele: number): string | undefined {
  const trait = Object.values(traits).find((candidate) => candidate.locus === locus);
  return trait?.options[traitIndex(allele, trait)]?.name;
}
