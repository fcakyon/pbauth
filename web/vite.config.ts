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
            entry: {
              pbauth: "src/index.ts",
              oauth: "src/oauth/index.ts",
              locales: "src/i18n/locales/index.ts",
              "locales/en": "src/i18n/locales/en.ts",
              "locales/tr": "src/i18n/locales/tr.ts",
              "locales/ar": "src/i18n/locales/ar.ts",
              "locales/es": "src/i18n/locales/es.ts",
              "locales/fr": "src/i18n/locales/fr.ts",
              "locales/de": "src/i18n/locales/de.ts",
            },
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
