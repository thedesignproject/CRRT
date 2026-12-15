// Source map "mappings" decoding: the original line of a position in bundled code, so a finding can say
// which line of its file it came from (and whether that line is part of the current change).

const B64 = Object.fromEntries([...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'].map((c, i) => [c, i]));

// One array per generated line of [generatedColumn, sourceIndex, sourceLine, sourceColumn] (all 0-based).
export function decodeMappings(mappings) {
  const out = [];
  let src = 0, line = 0, col = 0;
  for (const row of String(mappings || '').split(';')) {
    const segs = [];
    let gen = 0;
    for (const seg of row.split(',')) {
      if (!seg) continue;
      const v = [];
      for (let i = 0, value = 0, shift = 0; i < seg.length; i++) {
        const d = B64[seg[i]];
        value += (d & 31) * 2 ** shift;
        if (d & 32) { shift += 5; continue; }
        v.push(value % 2 ? -Math.floor(value / 2) : value / 2);
        value = 0; shift = 0;
      }
      gen += v[0];
      if (v.length >= 4) { src += v[1]; line += v[2]; col += v[3]; segs.push([gen, src, line, col]); }
    }
    out.push(segs);
  }
  return out;
}

// The original position of a generated one (0-based line and column in): { source, line } with a 1-based
// line, or null when nothing maps there. The segment at or before the column wins.
export function originalPosition(decoded, line, col) {
  const segs = decoded?.[line];
  if (!segs?.length) return null;
  let hit = null;
  for (const s of segs) { if (s[0] <= col) hit = s; else break; }
  hit ??= segs[0];
  return { source: hit[1], line: hit[2] + 1 };
}
