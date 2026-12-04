import { serialLabel } from "../ui/HeroCard.tsx";

export const Grave = ({ serial }: { serial: bigint }) => <section className="card narrow" data-testid="headstone"><h1><s>Hero {serialLabel(serial)}</s></h1><p className="muted">No live coin holds this hero.</p></section>;
