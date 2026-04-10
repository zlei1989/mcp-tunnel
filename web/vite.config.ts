import { defineConfig } from "vite";
import { resolve } from "path";

export default defineConfig({
  root: ".",
  server: {
    port: 3000,
    open: true,
  },
  build: {
    outDir: "../dist-web",
    emptyOutDir: true,
  },
  resolve: {
    alias: {
      "@web-sdk": resolve(__dirname, "../src/web-sdk.ts"),
    },
  },
});
