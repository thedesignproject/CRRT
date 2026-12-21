// Types for app.js, so TypeScript apps can import it without allowJs.
export interface DsLensAppOptions {
  /** Element or selector the lens scans; defaults to #root, #app, #__next or <body>. */
  root?: string | Element;
  /** The component list (a components.json); defaults to the one next to app.js. */
  components?: { storybookUrl?: string; docsUrl?: string; components: Record<string, unknown> };
  /** Storybook URL for "See Button" links; defaults to the one in the component list. */
  storybookUrl?: string;
  /** Show the small corner launcher button. Default: shown, except in automated browsers (navigator.webdriver). */
  launcher?: boolean;
}
export interface DsLensApp {
  on(): void;
  off(): void;
  toggle(): void;
}
export function enableDsLens(options?: DsLensAppOptions): DsLensApp;
