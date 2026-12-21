import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// tdpxl.css maps TDPXL's roles onto Studio tokens as `var(--token, literal)`. The literal is
// only for `tdpxl check contrast`, which cannot read tokens.css; this keeps it honest.
const read = (file: string) =>
  readFileSync(new URL(file, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const tokens = read("../tokens/tokens.css");
const theme = read("./tdpxl.css");

function declarations(css: string, selector: string) {
  const out = new Map<string, string>();
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectors.split(",").some((s) => s.trim() === selector)) continue;
    for (const [, name, value] of body.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) out.set(name, value.trim());
  }
  return out;
}

const studio = {
  dark: declarations(tokens, ":root"),
  light: new Map([...declarations(tokens, ":root"), ...declarations(tokens, '[data-theme="light"]')]),
};

function resolve(values: Map<string, string>, name: string): string {
  const value = values.get(name);
  if (value === undefined) throw new Error(`--${name} is not in tokens.css`);
  const alias = value.match(/^var\(--([\w-]+)\)$/);
  return alias ? resolve(values, alias[1]) : value;
}

const hexOf = (rgb: string) =>
  "#" + rgb.split(" ").map((channel) => Number(channel).toString(16).padStart(2, "0")).join("");

// The mapping's last :root block is Studio dark; `.dark, [data-theme="light"]` is Studio light.
const mappings = [...theme.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , body]) => body.includes("--white-0: var("));
const blocks = { dark: mappings[0][2], light: mappings[1][2] };

describe("tdpxl.css Studio mapping", () => {
  it("has a dark and a light mapping block", () => {
    expect(mappings.map(([, selectors]) => selectors.trim())).toEqual([":root", '.dark,\n[data-theme="light"]']);
  });

  for (const mode of ["dark", "light"] as const) {
    const roles = [...blocks[mode].matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)];

    it(`keeps every ${mode} var() fallback equal to its Studio token`, () => {
      const mapped = roles.filter(([, , value]) => value.startsWith("var("));
      expect(mapped.length).toBeGreaterThan(30);
      for (const [, role, value] of mapped) {
        const [, token, literal] = value.match(/^var\(--([\w-]+), (.+)\)$/)!;
        expect([role, literal]).toEqual([role, resolve(studio[mode], token)]);
      }
    });

    it(`derives the ${mode} tints and charts from Studio tokens`, () => {
      for (const [, role, value] of roles.filter(([, , v]) => !v.startsWith("var("))) {
        const tint = value.match(/^rgb\((\d+ \d+ \d+) \/ \d+%\)$/);
        const token = role.startsWith("primary-") ? "primary" : role.startsWith("error-") ? "destructive" : role;
        expect([role, tint ? hexOf(tint[1]) : value]).toEqual([role, resolve(studio[mode], token)]);
      }
    });
  }
});
