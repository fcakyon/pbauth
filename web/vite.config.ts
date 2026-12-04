import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// The default build outputs the library in dist/. `--mode demo` builds the playground into dist-demo/, and
// `--mode landing` / `--mode landing-ssr` build the HeroUI v3 marketing landing page into dist-landing{,-ssr}/.
export default defineConfig(({ mode }) => {
  if (mode === "demo") {
    return {
      plugins: [react()],
      base: "./",
      build: { outDir: "dist-demo" },
    };
  }
  if (mode === "landing") {
    return {
      plugins: [react(), tailwindcss()],
      base: "/landing/",
      build: {
        outDir: "dist-landing",
        rollupOptions: { input: resolve(import.meta.dirname, "landing.html") },
      },
    };
  }
  if (mode === "landing-ssr") {
    return {
      plugins: [react()],
      ssr: {
        noExternal: [
          /^@heroui\//,
          /^react-aria/,
          /^@react-aria\//,
          /^react-stately/,
          /^@react-stately\//,
          "tailwind-variants",
        ],
      },
      build: {
        outDir: "dist-landing-ssr",
        ssr: "src/landing/entry-server.tsx",
        rollupOptions: { output: { entryFileNames: "entry-server.js" } },
      },
    };
  }
  return {
    plugins: [react()],
    base: "./",
    build: {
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
  };
});
