import type { StorybookConfig } from "@storybook/react-vite";
import { fixManifest } from "./agent-manifest.mjs";

// Screens import this package by subpath (package.json "exports"), never by relative path.
const importFor = (file: string) =>
  file.startsWith("src/components/") ? file.replace("src/", "@crrt/ui/")
  : file === "src/crrt" || file.startsWith("src/crrt/") ? "@crrt/ui/crrt"
  : undefined;

const config: StorybookConfig = {
  stories: ["../src/**/*.mdx", "../src/**/*.stories.@(ts|tsx)"],
  addons: [
    "@storybook/addon-docs",
    // Exposes this design system to AI agents over MCP at /mcp
    // (docs-list, docs-show, docs-show-story).
    "@storybook/addon-mcp",
  ],
  framework: {
    name: "@storybook/react-vite",
    options: {},
  },
  features: { componentsManifest: true },
  typescript: { reactDocgen: "react-docgen-typescript" },
  experimental_manifests: (manifests) => fixManifest(manifests, { importFor }),
};

export default config;
