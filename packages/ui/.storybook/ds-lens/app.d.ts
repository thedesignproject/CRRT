// Types for app.js, so TypeScript apps can import it without allowJs.
export interface DsLensAppOptions {
  /** Element or selector the lens scans; defaults to #root, #app, #__next or <body>. */
  root?: string | Element;
  /** Storybook URL for "See Button" links; defaults to the one in components.json. */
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
