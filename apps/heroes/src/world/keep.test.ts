import assert from "node:assert/strict";
import { test } from "node:test";
import { hex } from "@scure/base";

test("the consent for the VM keep case matches the digest Hero accepts", async () => {
  const { keepDigest } = await import("./keep.ts");
  const digest = keepDigest({
    worldId: hex.decode("78ff2048d8067f37f52f8f1cef8a0e34329eb40607ad198d8134f13b6cfb527a"),
    serial: 4_294_967_303n,
    epoch: 2n,
    notAfter: 1_850_001_800n,
  });
  assert.equal(hex.encode(digest), "330399ce64011c25cc0a4a163cb2eac1df1fb0e02ea57c3b90615a79d1055dd2");
});
