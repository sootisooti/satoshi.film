/**
 * Regression tests for the forum curation pipeline.
 *
 * Two halves:
 *   1. static checks that the editorial rules survive edits to the skill and
 *      the scraper — these caught real regressions (Cyrillic glyphs in Thai
 *      text, "migration" rendered as ย้ายถิ่น, reruns across weeks)
 *   2. unit tests of the digest validator, which is what actually stops a
 *      bad digest from being published
 *
 * Calls no model and touches no real content.
 */

import { readFile } from "node:fs/promises";
import { validateDigest, foreignGlyphs } from "./lib/validate-digest.mjs";

const skill = await readFile(new URL("../.claude/skills/curate-forum/SKILL.md", import.meta.url), "utf-8");
const fetcher = await readFile(new URL("./fetch-candidates.mjs", import.meta.url), "utf-8");
const util = await readFile(new URL("./lib/forum-util.mjs", import.meta.url), "utf-8");

let passed = 0;
let failed = 0;
const check = (label, ok) => {
  console.log(`${ok ? "✅" : "❌"} ${label}`);
  ok ? passed++ : failed++;
};

// ── 1. Editorial rules live in the skill ────────────────────────────────────

console.log("Curation skill — editorial rules:");
[
  ["TRANSLATION CRAFT section present",  /TRANSLATION CRAFT/.test(skill)],
  ["Adverb-fronting BAD example",        /ทีละน้อย Bitcoin/.test(skill)],
  ["Adverb-fronting GOOD example",       /เงื้อมมือรัฐ/.test(skill)],
  ["summary_th 'บทความนี้' opener ban",   /บทความนี้/.test(skill)],
  ["UTF-8 Cyrillic warning present",     /Cyrillic/.test(skill)],
  ["KEEP IN ENGLISH list present",       /KEEP IN ENGLISH/.test(skill)],
  ["TRANSLATE TO THAI list present",     /TRANSLATE TO THAI naturally/.test(skill)],
  ["'private key' in keep-list",         /KEEP IN ENGLISH[\s\S]{0,400}private key/.test(skill)],
  ["'post-quantum' in keep-list",        /KEEP IN ENGLISH[\s\S]{0,400}post-quantum/.test(skill)],
  ["'quantum hard fork' in keep-list",   /KEEP IN ENGLISH[\s\S]{0,400}quantum hard fork/.test(skill)],
  ["'semantics' in keep-list",           /KEEP IN ENGLISH[\s\S]{0,400}semantics/.test(skill)],
  ["migration anti-pattern noted",       /ย้ายถิ่น/.test(skill)],
  ["Freshness criterion present",        /Freshness: prefer threads/.test(skill)],
  ["Anti-rerun rule present",            /avoid_unless_developed/.test(skill)],
  ["Never-invent-threads rule present",  /Never invent threads/.test(skill)],
  ["Banned maximalist slang listed",     /have fun staying poor/.test(skill)],
  ["Anonymity restriction present",      /protagonist stays anonymous/.test(skill)],
  ["Declares its allowed-tools",         /^allowed-tools:/m.test(skill)],
].forEach(([l, r]) => check(l, r));

// ── 2. Scraper contract ─────────────────────────────────────────────────────

console.log("\nCandidate scraper:");
[
  ["Two pages scraped per board",        /PAGES_PER_BOARD = 2/.test(fetcher)],
  ["Filter safety valve present",        /MIN_POOL_AFTER_FILTER/.test(fetcher)],
  ["Scrapes HTML, not RSS",              /bitcointalk disabled the RSS endpoint/.test(fetcher)],
  ["All four boards covered",            [1, 6, 73, 75].every((id) => new RegExp(`id:\\s*${id},`).test(fetcher))],
  ["Emits forbidden ids for the validator", /forbidden_topic_ids/.test(fetcher)],
  ["Needs no API credentials",           !/ANTHROPIC_API_KEY/.test(fetcher)],
  ["Hard cooldown window const",         /COOLDOWN_HARD_WEEKS/.test(util)],
  ["Soft cooldown window const",         /COOLDOWN_SOFT_WEEKS/.test(util)],
  ["Hard cooldown covers archive weeks", /hardWeeks[\s\S]{0,400}hardIds\.add/.test(util)],
].forEach(([l, r]) => check(l, r));

// ── 3. Validator unit tests ─────────────────────────────────────────────────

const candidate = (id, extra = {}) => ({
  topic_id: id,
  title: `Thread ${id}`,
  url: `https://bitcointalk.org/index.php?topic=${id}.0`,
  board: "Bitcoin Discussion",
  author: "someone",
  ...extra,
});

const topic = (id, extra = {}) => ({
  bitcointalk_topic_id: id,
  title_en: `Thread ${id}`,
  title_th: "หัวข้อทดสอบ",
  author: "someone",
  board: "Bitcoin Discussion",
  summary_en: "A summary.",
  summary_th: "สรุปเป็นภาษาไทย",
  take_en: "A take.",
  take_th: "มุมมองของหนัง",
  source_url: `https://bitcointalk.org/index.php?topic=${id}.0`,
  ...extra,
});

const candidates = {
  iso_week: "2026-W35",
  candidates: [candidate("111"), candidate("222"), candidate("333")],
  cooldown: { forbidden_topic_ids: ["999"] },
};

const digest = (topics, extra = {}) => ({
  iso_week: "2026-W35",
  curator_note_th: "บันทึกประจำสัปดาห์",
  curator_note_en: "Note of the week.",
  topics,
  ...extra,
});

const hasError = (errs, fragment) => errs.some((e) => e.includes(fragment));

console.log("\nDigest validator:");

check("accepts a clean digest",
  validateDigest(digest([topic("111"), topic("222")]), candidates).length === 0);

check("rejects an invented thread",
  hasError(validateDigest(digest([topic("777")]), candidates), "not in forum-candidates.json"));

check("rejects a thread inside its cooldown", (() => {
  const c = { ...candidates, candidates: [...candidates.candidates, candidate("999")] };
  return hasError(validateDigest(digest([topic("999")]), c), "inside its rerun cooldown");
})());

check("rejects a duplicate within one digest",
  hasError(validateDigest(digest([topic("111"), topic("111")]), candidates), "duplicate topic id"));

check("rejects a missing field",
  hasError(validateDigest(digest([topic("111", { take_th: "" })]), candidates), "missing take_th"));

check("rejects a source_url pointing elsewhere",
  hasError(
    validateDigest(digest([topic("111", { source_url: "https://bitcointalk.org/index.php?topic=222.0" })]), candidates),
    "source_url does not point at topic 111"));

check("rejects an author that does not match the candidate",
  hasError(validateDigest(digest([topic("111", { author: "someone-else" })]), candidates), "does not match candidate"));

check("rejects a mismatched iso_week",
  hasError(validateDigest(digest([topic("111")], { iso_week: "2026-W34" }), candidates), "does not match candidates"));

check("rejects more than 21 topics",
  hasError(validateDigest(digest(Array.from({ length: 22 }, () => topic("111"))), candidates), "maximum is 21"));

check("rejects an empty digest",
  validateDigest(digest([]), candidates).length > 0);

check("rejects a missing curator note",
  hasError(validateDigest(digest([topic("111")], { curator_note_th: "" }), candidates), "missing curator_note_th"));

// The bug fixed in e607804: Cyrillic е / о hiding inside Thai text.
console.log("\nThai UTF-8 safety:");
check("flags a Cyrillic look-alike in Thai text",
  hasError(validateDigest(digest([topic("111", { take_th: "มุมมองкของหนัง" })]), candidates), "non-Thai glyphs"));

check("allows Thai mixed with approved English terms",
  foreignGlyphs("ใช้ private key ของตัวเอง").length === 0);

check("allows the em dash and Thai quotes the site uses",
  foreignGlyphs("ความจริง — รอการตรวจสอบ “เสมอ”").length === 0);

check("flags Cyrillic in a curator note",
  hasError(validateDigest(digest([topic("111")], { curator_note_th: "บันทึкประจำสัปดาห์" }), candidates), "curator_note_th"));

// ── 4. Embedded workflow JavaScript ─────────────────────────────────────────
//
// The `script:` block of an actions/github-script step is JS living inside
// YAML, so a syntax error there is invisible to a YAML check and only shows
// up on a runner — which is exactly how a stray `\\` shipped once, closing a
// template literal early and killing the failure alert the one time it was
// needed. Parse it here instead.

console.log("\nEmbedded workflow scripts:");

const workflow = await readFile(new URL("../.github/workflows/forum-weekly.yml", import.meta.url), "utf-8");

function extractScriptBlocks(yaml) {
  const lines = yaml.split("\n");
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(\s*)script:\s*\|\s*$/);
    if (!m) continue;
    const keyIndent = m[1].length;
    const body = [];
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      if (line.trim() === "") { body.push(""); continue; }
      const indent = line.length - line.trimStart().length;
      if (indent <= keyIndent) break;
      body.push(line);
    }
    const pad = Math.min(...body.filter((l) => l !== "").map((l) => l.length - l.trimStart().length));
    blocks.push(body.map((l) => l.slice(pad)).join("\n"));
  }
  return blocks;
}

const blocks = extractScriptBlocks(workflow);
check("found the github-script block", blocks.length === 1);

for (const [i, js] of blocks.entries()) {
  let ok = true;
  let err = "";
  try {
    // github-script runs the body inside an async function with these bindings.
    new Function("github", "context", "core", `return (async () => {${js}})();`);
  } catch (e) {
    ok = false;
    err = e.message;
  }
  check(`script block ${i + 1} parses as JavaScript${ok ? "" : ` — ${err}`}`, ok);
}

check("no stray double-backslash escapes in the script block",
  blocks.every((js) => !/\\\\/.test(js)));

console.log(`\n── Summary: ${passed} passed, ${failed} failed ──`);
process.exit(failed > 0 ? 1 : 0);
