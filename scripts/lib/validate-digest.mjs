/**
 * Mechanical checks on a curated digest, split out from publish-digest.mjs so
 * the rules can be unit-tested without touching the repo's real content.
 *
 * These are the rules a model can drift on — inventing a thread, rerunning
 * one inside its cooldown, letting a Cyrillic look-alike into Thai text —
 * so they are enforced in code rather than requested in a prompt.
 */

import { TOPIC_TARGET } from "./forum-util.mjs";

export const REQUIRED_FIELDS = [
  "bitcointalk_topic_id",
  "title_en", "title_th",
  "author", "board",
  "summary_en", "summary_th",
  "take_en", "take_th",
  "source_url",
];

// Thai fields may hold Thai, ASCII, and the typographic marks the site uses.
const ALLOWED_NON_THAI = new Set([..."—–…“”‘’·×"]);

/** Characters in `s` that are neither Thai, ASCII, nor approved punctuation. */
export function foreignGlyphs(s) {
  const bad = new Set();
  for (const ch of String(s)) {
    const o = ch.codePointAt(0);
    if (o < 128) continue;
    if (o >= 0x0e00 && o <= 0x0e7f) continue; // Thai block
    if (ALLOWED_NON_THAI.has(ch)) continue;
    bad.add(`${ch} (U+${o.toString(16).toUpperCase().padStart(4, "0")})`);
  }
  return [...bad];
}

/** Returns an array of human-readable problems; empty means the digest is publishable. */
export function validateDigest(digest, candidates) {
  const errors = [];
  const topics = digest?.topics;

  if (!Array.isArray(topics) || topics.length === 0) {
    return ["forum-next.json has no topics array"];
  }
  if (topics.length > TOPIC_TARGET) {
    errors.push(`${topics.length} topics, maximum is ${TOPIC_TARGET}`);
  }
  for (const f of ["curator_note_th", "curator_note_en"]) {
    if (!digest[f]) errors.push(`missing ${f}`);
  }
  if (digest.iso_week !== candidates.iso_week) {
    errors.push(`iso_week ${digest.iso_week} does not match candidates (${candidates.iso_week})`);
  }

  const known = new Map(candidates.candidates.map((c) => [String(c.topic_id), c]));
  const forbidden = new Set((candidates.cooldown?.forbidden_topic_ids || []).map(String));
  const seen = new Set();

  topics.forEach((t, i) => {
    const at = `topic ${i + 1}`;
    for (const f of REQUIRED_FIELDS) {
      if (!t[f] || String(t[f]).trim() === "") errors.push(`${at}: missing ${f}`);
    }

    const id = String(t.bitcointalk_topic_id || "");
    if (!id) return;

    if (seen.has(id)) errors.push(`${at}: duplicate topic id ${id} within this digest`);
    seen.add(id);

    // Never invent threads - every id must come from the scraped pool.
    if (!known.has(id)) {
      errors.push(`${at}: topic id ${id} is not in forum-candidates.json`);
    } else {
      const c = known.get(id);
      if (t.board !== c.board) errors.push(`${at}: board "${t.board}" does not match candidate ("${c.board}")`);
      if (t.author !== c.author) errors.push(`${at}: author "${t.author}" does not match candidate ("${c.author}")`);
    }

    if (forbidden.has(id)) {
      errors.push(`${at}: topic id ${id} is inside its rerun cooldown`);
    }
    if (!String(t.source_url || "").includes(id)) {
      errors.push(`${at}: source_url does not point at topic ${id}`);
    }

    for (const f of ["title_th", "summary_th", "take_th"]) {
      const bad = foreignGlyphs(t[f] || "");
      if (bad.length) errors.push(`${at}: ${f} contains non-Thai glyphs: ${bad.join(", ")}`);
    }
  });

  const noteBad = foreignGlyphs(digest.curator_note_th || "");
  if (noteBad.length) errors.push(`curator_note_th contains non-Thai glyphs: ${noteBad.join(", ")}`);

  return errors;
}
