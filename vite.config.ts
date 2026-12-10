import { cp } from "node:fs/promises";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";

function copyManifest(): Plugin {
  return {
    name: "copy-manifest",
    async closeBundle() {
      await cp(resolve(__dirname, "manifest.json"), resolve(__dirname, "dist/manifest.json"));
      await cp(resolve(__dirname, "public/icons"), resolve(__dirname, "dist/icons"), { recursive: true });
    },
  };
}

export default defineConfig({
  plugins: [copyManifest()],
  build: {
    emptyOutDir: true,
    outDir: "dist",
    rollupOptions: {
      input: resolve(__dirname, "src/content/index.ts"),
      output: {
        inlineDynamicImports: true,
        entryFileNames: "content.js",
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
});
