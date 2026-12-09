import { defineConfig } from "vite";

const target = process.env.HEROES_SERVER;
export default defineConfig(({ mode }) => ({
  ...(mode === "operator" ? {
    publicDir: false,
    build: { outDir: "dist-operator", rolldownOptions: { input: "operator.html" } },
  } : {}),
  server: {
    host: "127.0.0.1", port: 5300,
    ...(target ? { proxy: { "/api": target, "/world.json": target } } : {}),
  },
}));
