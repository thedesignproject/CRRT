export const INVALID_STORYBOOK_PAIRING = 'CRRT returned an unusable Storybook pairing code. Generate a new command.'

export function formatStorybookPairingCommand(code: unknown): string {
  // The server issues a 43-character base64url code and the published CLI
  // treats values beginning with "--" as options.
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(code) || code.startsWith('--')) {
    throw new Error(INVALID_STORYBOOK_PAIRING)
  }

  return `npx @thedesignproject/crrt-storybook connect --code ${code}`
}
