import type { StorybookConfig } from "@storybook/react-vite";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fixManifest } from "../.storybook/agent-manifest.mjs";

// The landing page's library (src/design-system at the repo root), in its own Storybook: its tokens
// redefine :root and its ThemeProvider writes to <html>, which would fight Studio's stories.
const repo = fileURLToPath(new URL("../../..", import.meta.url));

// Landing screens import the library through apps/landing's alias (or a relative path).
const importFor = (file: string) =>
  file === "../../src/design-system" || file.startsWith("../../src/design-system/") ? "@widget/design-system" : undefined;

// The tokens, injected the way apps/landing/vite.config.ts does: without the remote font @import.
const tokens = readFileSync(`${repo}/branding/crrt/tokens.css`, "utf8").replace(/@import\s+url\([^)]*\)\s*;/g, "");
// Each component's .meta.ts (plain object literals; Node can't import them, their imports have no extensions).
type Meta = { name: string; description: string; whenToUse: string[]; whenNotToUse: string[] };
const metaDir = `${repo}/src/design-system/components`;
const meta = new Map<string, Meta>(readdirSync(metaDir).filter((f) => f.endsWith(".meta.ts")).flatMap((f) =>
  [...readFileSync(`${metaDir}/${f}`, "utf8").matchAll(/: ComponentMeta = (\{[\s\S]*?\n\})/g)].map((m): [string, Meta] => {
    const entry = new Function(`return (${m[1]})`)() as Meta;
    return [entry.name, entry];
  })));

const config: StorybookConfig = {
  stories: ["../landing/**/*.mdx", "../landing/**/*.stories.@(ts|tsx)"],
  addons: [
    "@storybook/addon-docs",
    // The landing library for AI agents over MCP at /mcp (the storybook-landing server in .mcp.json).
    "@storybook/addon-mcp",
  ],
  framework: { name: "@storybook/react-vite", options: {} },
  features: { componentsManifest: true },
  typescript: { reactDocgen: "react-docgen-typescript" },
  previewHead: (head) => `${head}<style data-source="crrt-tokens">${tokens}</style>`,
  viteFinal: (vite) => ({
    ...vite,
    // The library lives outside this package and resolves React from the root install: keep one React.
    resolve: { ...vite.resolve, dedupe: [...(vite.resolve?.dedupe ?? []), "react", "react-dom"] },
    server: { ...vite.server, fs: { ...vite.server?.fs, allow: [...(vite.server?.fs?.allow ?? []), repo] } },
  }),
  // The library has no JSDoc: its summaries and rules come from each component's .meta.ts.
  experimental_manifests: (manifests) => {
    const fixed = fixManifest(manifests, { importFor });
    for (const entry of Object.values(fixed?.components?.components ?? {}) as { name?: string; summary?: string; description?: string }[]) {
      const m = entry.name ? meta.get(entry.name) : undefined;
      if (!m) continue;
      entry.summary ??= m.description;
      entry.description ||= [m.description, `When to use: ${m.whenToUse.join(" ")}`, `When not to use: ${m.whenNotToUse.join(" ")}`].join("\n\n");
    }
    return fixed;
  },
};

export default config;
