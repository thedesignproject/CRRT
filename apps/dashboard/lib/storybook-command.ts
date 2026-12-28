export const INVALID_STORYBOOK_PAIRING = 'CRRT returned an unusable Storybook pairing code. Generate a new command.'

export function formatStorybookPairingCommand(code: unknown): string {
  // The server issues 32 bytes as base64url, so the last of 43 characters carries
  // only 4 bits. The published CLI treats values beginning with "--" as options.
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(code) || code.startsWith('--')) {
    throw new Error(INVALID_STORYBOOK_PAIRING)
  }

  return `npx @thedesignproject/crrt-storybook connect --code ${code}`
}
