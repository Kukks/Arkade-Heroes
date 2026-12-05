import { test } from "node:test";
import { runKeepExecutor } from "./lib/keep-executor.ts";

test("after hatching, a hero renews with its wallet closed", () => runKeepExecutor("hatched", 172_800));
