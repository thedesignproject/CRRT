// Types for storybook.js, so a TypeScript .storybook/preview can import it without allowJs.
/* eslint-disable @typescript-eslint/no-explicit-any -- a Storybook decorator's own signature */
export declare const dsLensGlobalTypes: Record<string, any>;
export declare function withDsLens(Story: (...args: any[]) => any, context: any): any;
export declare function subjectOf(context: any): "component" | "page";
