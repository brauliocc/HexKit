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
  // public/ holds source artwork (incl. a 573KB icon.jpeg); copying it into
  // dist/ bloats the extension. Icons are copied explicitly by copyManifest.
  publicDir: false,
  define: { __HEXKIT_BUILD__: JSON.stringify(new Date().toISOString().slice(0, 16).replace("T", " ")) },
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
