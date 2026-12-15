export interface ManifestOptions {
  /** Rewrite imports to the story files' own (default true). false for a package consumers import by name. */
  imports?: boolean;
  /** Folder the manifest's paths are relative to (default: process.cwd(), Storybook's working directory). */
  root?: string;
  /** Specifier for a component a story imports relatively, given its path from `root` (no extension). Return null to leave a comment instead. */
  importFor?: (fileFromRoot: string) => string | null | undefined;
}
export function readImports(source: string): Map<string, { from: string; imported: string }>;
export function rewriteImport(generated: string, story: string, storyFile: string, options?: ManifestOptions): string;
export function fixManifest<T>(manifests: T, options?: ManifestOptions): T;
