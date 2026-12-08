# Foundry sprite art

These drawing modules define the 24 frames, 24 mantles, and 24 crests on transparent 64×64 tiles. The atlas builder assembles each layer into a three-column sprite sheet and validates that all 576 crest fits clear the head's visor.

Run this command from the repository root with Node 24 after editing artwork or mounting points.

```sh
node apps/heroes/src/web/render/foundry/authoring/build-atlases.mjs
```

Commit the regenerated PNGs and mount data with the artwork changes. The browser build uses those files directly. The atlas and catalog indices participate in the appearance mapping, so preserve existing indices when editing the artwork.
