import { defineConfig, type PluginOption, type UserConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const NITRO_IGNORED_WARNING_CODES = new Set([
  "EVAL",
  "CIRCULAR_DEPENDENCY",
  "THIS_IS_UNDEFINED",
  "EMPTY_BUNDLE",
]);

export default defineConfig(async ({ command }): Promise<UserConfig> => {
  const isBuild = command === "build";
  const buildPlugins: PluginOption[] = isBuild
    ? [
        (await import("nitro/vite")).nitro({
          preset: "node-server",
          rolldownConfig: {
            onwarn(warning, warn) {
              if (NITRO_IGNORED_WARNING_CODES.has(warning.code || "")) {
                return;
              }
              if (
                warning.code === "MODULE_LEVEL_DIRECTIVE" &&
                warning.message.includes('"use client"')
              ) {
                return;
              }
              warn(warning);
            },
          },
        }),
      ]
    : [];

  return {
    server: {
      host: "0.0.0.0",
      port: 3000,
      strictPort: true,
      allowedHosts: true,
      hmr: false,
    },
    preview: {
      host: "0.0.0.0",
      port: 3000,
    },
    resolve: {
      dedupe: ["react", "react-dom"],
      tsconfigPaths: true,
    },
    build: {
      rolldownOptions: {
        onwarn(warning, defaultHandler) {
          if (
            warning.code === "MODULE_LEVEL_DIRECTIVE" &&
            warning.message.includes('"use client"')
          ) {
            return;
          }
          defaultHandler(warning);
        },
      },
    },
    plugins: [
      tailwindcss(),
      tanstackStart({
        server: { entry: "server" },
      }),
      ...buildPlugins,
      viteReact(),
    ],
  };
});
