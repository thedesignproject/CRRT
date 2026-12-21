import { useEffect, type ReactNode } from "react";
import type { Decorator, Preview } from "@storybook/react-vite";
import "../../../node_modules/@fontsource-variable/figtree/wght.css";
import "../../../node_modules/@fontsource/vt323/latin.css";
import "../../../src/design-system/styles.css";
// What every landing page loads: its body font and the light theme's colours.
import "../../../apps/landing/landing-shell.css";
import { ThemeProvider, useTheme, type Theme } from "../../../src/design-system/theme";
import { dsLensGlobalTypes, withDsLens } from "../.storybook/ds-lens/storybook.js";

function SyncTheme({ theme, children }: { theme: Theme; children: ReactNode }) {
  const { setTheme } = useTheme();
  useEffect(() => setTheme(theme), [theme, setTheme]);
  return <>{children}</>;
}

/** The landing page is light by default; the toolbar switches its [data-theme]. */
const themeDecorator: Decorator = (Story, ctx) => {
  const theme: Theme = ctx.globals.theme === "dark" ? "dark" : "light";
  return (
    <ThemeProvider storageKey="crrt-landing-storybook-theme" defaultTheme={theme}>
      <SyncTheme theme={theme}><Story /></SyncTheme>
    </ThemeProvider>
  );
};

const preview: Preview = {
  globalTypes: {
    ...dsLensGlobalTypes,
    theme: {
      description: "Landing theme",
      toolbar: {
        title: "Theme",
        icon: "mirror",
        items: [
          { value: "light", title: "Light (default)" },
          { value: "dark", title: "Dark" },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { theme: "light" },
  // The lens's quick component list is the landing library's, not the dashboard's components.json.
  parameters: { backgrounds: { disable: true }, docs: { codePanel: true }, dsLens: { quick: "components.landing.json" } },
  decorators: [withDsLens, themeDecorator],
};

export default preview;
