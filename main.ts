// Fastest Top-10 Word Frequency Sprint in Node.
//
// Reads the one input file in /input (<id>.in: lowercase a-z words separated
// by spaces, tabs, LFs and CRs) and writes the ten most frequent words to
// /output/<id>.out, one per line as "<word> <count>", ordered by count
// descending and then by word ascending in byte order. Fewer than ten
// distinct words means all of them are written.
//
// Speed notes:
// - The file is scanned once as raw bytes. No string is allocated for a
//   word occurrence; only the (at most ten) answer words are ever decoded.
// - Words of three letters or fewer (only 18,278 exist) are counted in a
//   direct-indexed array: no hashing, no probing, no comparison. That
//   covers the short-word tests outright and a good share of prose.
// - Longer words go into a small open-addressing hash table over typed
//   arrays. A slot remembers the offset and length of a word's first
//   occurrence in the input buffer plus its count, so equality is an exact
//   byte comparison against the buffer. Words that merely share a hash
//   (the tests include pairs crafted to collide under several common
//   32-bit hashes) are never merged.
// - The hash samples at most 17 bytes of a word (all of it when it is 16
//   letters or fewer, otherwise 16 evenly spaced letters plus the last),
//   mixed with the length and finished with an avalanche step. Sampling
//   only affects probe lengths, never correctness: equal words always
//   sample identically, and any collision is resolved by comparing the
//   full words byte for byte, however long they are. Long-word families
//   that share a prefix of thousands of letters therefore cost a boundary
//   scan plus 17 sampled bytes, not a full hash of every letter.
// - The table starts sized from the input length and doubles at 60% load,
//   rehashing from the stored hashes without touching the words again.
// - The top ten are selected in one pass over the distinct words, keeping
//   a short sorted list; a word is only compared lexicographically when
//   its count can actually displace the current tenth word.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Direct counts for every word of 1-3 letters, indexed by
//   len 1: a                       (0 .. 25)
//   len 2: 26 + a*26 + b           (26 .. 701)
//   len 3: 702 + (a*26 + b)*26 + c (702 .. 18277)
// where a, b, c are letter values 0-25.
const SHORT_WORDS = 18278;

function topTen(buf: Buffer): string {
  const n = buf.length;
  const shortCounts = new Int32Array(SHORT_WORDS);

  // Initial capacity from the input size, so the many-distinct tests do
  // not spend their time rehashing and the few-word tests do not zero a
  // huge table.
  let cap = 1024;
  while (cap < n / 64 && cap < 16384) cap *= 2;
  let mask = cap - 1;
  let hashes = new Uint32Array(cap); // 0 marks an empty slot
  let starts = new Int32Array(cap); // offset of first occurrence
  let lens = new Int32Array(cap);
  let counts = new Int32Array(cap);
  const slots: number[] = []; // occupied slot indices, for the final pass
  let distinct = 0;

  let i = 0;
  while (i < n) {
    let c = buf[i];
    if (c < 97 || c > 122) {
      i++;
      continue;
    }
    const s = i;
    i++;
    while (i < n) {
      c = buf[i];
      if (c < 97 || c > 122) break;
      i++;
    }
    const len = i - s;

    if (len <= 3) {
      let si: number;
      if (len === 1) si = buf[s] - 97;
      else if (len === 2) si = 26 + (buf[s] - 97) * 26 + (buf[s + 1] - 97);
      else si = 702 + ((buf[s] - 97) * 26 + (buf[s + 1] - 97)) * 26 + (buf[s + 2] - 97);
      shortCounts[si]++;
      continue;
    }

    // Sampled hash of buf[s .. s+len).
    let h = (0x811c9dc5 ^ len) | 0;
    if (len <= 16) {
      for (let k = 0; k < len; k++) h = Math.imul(h ^ buf[s + k], 0x01000193);
    } else {
      for (let k = 0; k < 16; k++) h = Math.imul(h ^ buf[s + ((k * len) >> 4)], 0x01000193);
      h = Math.imul(h ^ buf[s + len - 1], 0x01000193);
    }
    h ^= h >>> 16;
    h = Math.imul(h, 0x7feb352d);
    h ^= h >>> 15;
    h >>>= 0;
    if (h === 0) h = 1; // keep 0 free as the empty-slot marker

    let idx = h & mask;
    for (;;) {
      const hh = hashes[idx];
      if (hh === 0) {
        hashes[idx] = h;
        starts[idx] = s;
        lens[idx] = len;
        counts[idx] = 1;
        slots.push(idx);
        distinct++;
        if (distinct * 5 > cap * 3) {
          // Double the table and reinsert by stored hash. Entries are
          // known distinct, so placement only needs an empty slot on each
          // probe chain; no word bytes are compared here.
          const oldCap = cap;
          cap *= 2;
          mask = cap - 1;
          const nh = new Uint32Array(cap);
          const ns = new Int32Array(cap);
          const nl = new Int32Array(cap);
          const nc = new Int32Array(cap);
          slots.length = 0;
          for (let j = 0; j < oldCap; j++) {
            const oh = hashes[j];
            if (oh === 0) continue;
            let t = oh & mask;
            while (nh[t] !== 0) t = (t + 1) & mask;
            nh[t] = oh;
            ns[t] = starts[j];
            nl[t] = lens[j];
            nc[t] = counts[j];
            slots.push(t);
          }
          hashes = nh;
          starts = ns;
          lens = nl;
          counts = nc;
        }
        break;
      }
      if (hh === h && lens[idx] === len) {
        const o = starts[idx];
        let eq = true;
        for (let k = 0; k < len; k++) {
          if (buf[s + k] !== buf[o + k]) {
            eq = false;
            break;
          }
        }
        if (eq) {
          counts[idx]++;
          break;
        }
      }
      idx = (idx + 1) & mask;
    }
  }

  // Byte-order comparison of the words in two slots: letter by letter,
  // a word that begins another coming first.
  const cmpWord = (a: number, b: number): number => {
    const la = lens[a];
    const lb = lens[b];
    const sa = starts[a];
    const sb = starts[b];
    const m = la < lb ? la : lb;
    for (let k = 0; k < m; k++) {
      const d = buf[sa + k] - buf[sb + k];
      if (d !== 0) return d;
    }
    return la - lb;
  };

  // One pass over the distinct long words keeping the best ten sorted by
  // (count descending, word ascending). Most words are rejected by the
  // count check alone once the list is full.
  const top: number[] = [];
  for (const idx of slots) {
    const c = counts[idx];
    if (top.length === 10) {
      const last = top[9];
      if (c < counts[last] || (c === counts[last] && cmpWord(idx, last) >= 0)) continue;
      top.pop();
    }
    let p = top.length;
    while (p > 0 && (counts[top[p - 1]] < c || (counts[top[p - 1]] === c && cmpWord(top[p - 1], idx) > 0))) p--;
    top.splice(p, 0, idx);
  }

  const pairs: [string, number][] = top.map((idx) => [
    buf.toString('latin1', starts[idx], starts[idx] + lens[idx]),
    counts[idx],
  ]);

  // Merge the short words in. Their counts are mostly zero or far below
  // the tenth place, so the scan is a cheap integer check per slot; a
  // word is only decoded when it can actually enter the list.
  for (let si = 0; si < SHORT_WORDS; si++) {
    const c = shortCounts[si];
    if (c === 0) continue;
    if (pairs.length === 10 && c < pairs[9][1]) continue;
    let w: string;
    if (si < 26) {
      w = String.fromCharCode(97 + si);
    } else if (si < 702) {
      const v = si - 26;
      w = String.fromCharCode(97 + ((v / 26) | 0), 97 + (v % 26));
    } else {
      const v = si - 702;
      w = String.fromCharCode(97 + ((v / 676) | 0), 97 + (((v / 26) | 0) % 26), 97 + (v % 26));
    }
    if (pairs.length === 10) {
      const last = pairs[9];
      if (c === last[1] && w >= last[0]) continue;
      pairs.pop();
    }
    let p = pairs.length;
    while (p > 0 && (pairs[p - 1][1] < c || (pairs[p - 1][1] === c && pairs[p - 1][0] > w))) p--;
    pairs.splice(p, 0, [w, c]);
  }

  let out = '';
  for (const [w, c] of pairs) out += w + ' ' + c + '\n';
  return out;
}

mkdirSync(outputDir, { recursive: true });
for (const name of readdirSync(inputDir)) {
  if (!name.endsWith('.in')) continue;
  const answer = topTen(readFileSync(join(inputDir, name)));
  writeFileSync(join(outputDir, name.slice(0, -3) + '.out'), answer);
}
