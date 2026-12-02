import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// The default build is the library in dist/. `--mode demo` builds the playground into dist-demo/ with relative
// asset paths, so it also opens from file://.
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  base: "./",
  build:
    mode === "demo"
      ? { outDir: "dist-demo" }
      : {
          outDir: "dist",
          lib: {
            entry: { pbauth: "src/index.ts", oauth: "src/oauth/index.ts" },
            formats: ["es"],
            fileName: (_format, entryName) => `${entryName}.js`,
            cssFileName: "pbauth",
          },
          rollupOptions: {
            external: ["react", "react-dom", "react/jsx-runtime", "pocketbase"],
            output: { banner: '"use client";' },
          },
        },
  test: { environment: "jsdom" },
}));
