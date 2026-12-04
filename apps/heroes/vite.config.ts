import { defineConfig } from "vite";

const target = process.env.HEROES_SERVER;
export default defineConfig({
  server: {
    host: "127.0.0.1", port: 5300,
    ...(target ? { proxy: { "/api": target, "/world.json": target } } : {}),
  },
});
