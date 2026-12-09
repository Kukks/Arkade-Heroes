# Foundry sprite art

These drawing modules define 48 frames, 48 mantles, and 48 crests on transparent 64×64 tiles. Common genes can express the first 24 pieces on each layer. The Uncommon, Rare, Epic, and Legendary tiers each unlock six more. A lower-tier allele at a reserved variant index shows a Common piece until inherited at the required tier. Record labels use the same lookup as the renderer.

The atlas builder assembles each layer into a three-column sprite sheet and validates all 2,304 frame and crest fits. Mounts are measured on the artwork. Legendary pieces can shimmer in the portrait renderer, including on heroes with mixed art tiers.

Run this command from the repository root with Node 24 after editing artwork or mounting points.

```sh
node apps/heroes/src/web/render/foundry/authoring/build-atlases.mjs
```

Commit the regenerated PNGs and mount data with the artwork changes. The browser build uses those files directly. The atlas and catalog indices participate in the appearance mapping, so preserve existing indices when editing the artwork.
