export type Scene = "hero" | "egg" | "duo" | "fight" | "reward" | "gear" | "trade" | "beacon" | "shield" | "map" | "fallen";

export interface Step {
  kind?: "signature" | "calculation" | "alternative" | "batch" | "record" | "local";
  title: string;
  story: string;
  scene: Scene;
  inputs: string[];
  outputs: string[];
  auth: string;
  detail: string;
  scripts: string[];
}

export interface Journey {
  id: string;
  title: string;
  teaser: string;
  steps: Step[];
  caution: string;
}
