import { mix } from "../../engine/breed.ts";
import { GENOME_BYTES } from "../../engine/genome.ts";
import { lookForGenome, type HeroLook } from "../render/foundry/appearance.ts";

type Example = { readonly genome: Uint8Array; readonly look: HeroLook };

export function sampleOffspringLooks(sire: Uint8Array, dam: Uint8Array, generation: number, kin: boolean): Example[] {
  const examples = new Map<string, Example>();
  const silhouettes = new Map<string, Example>();
  const seed = new Uint8Array(GENOME_BYTES);
  for (let index = 0; index < 64; index++) {
    seed[0] = index;
    const { genome } = mix(seed, sire, dam, generation, kin);
    const look = lookForGenome(genome);
    const shape = `${look.frame}/${look.mantle}/${look.crest}`;
    const finish = `${shape}/${look.bodyPaint}/${look.mantlePaint}/${look.crestFinish}`;
    const example = examples.get(finish) ?? { genome, look };
    examples.set(finish, example);
    if (!silhouettes.has(shape)) silhouettes.set(shape, example);
    if (silhouettes.size === 4) break;
  }
  return [...new Set([...silhouettes.values(), ...examples.values()])].slice(0, 4);
}
