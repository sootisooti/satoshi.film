#!/usr/bin/env node
/**
 * curate-forum.js (v4 - correct archive semantics)
 *
 * Weekly forum curation script for SATOSHI.FILM.
 *
 * Why HTML and not RSS:
 *   bitcointalk disabled the RSS endpoint (?action=.xml) due to load.
 *   We scrape the standard board HTML pages instead, which are stable
 *   (the forum runs SMF 1.1 with custom theme - unchanged for years).
 *
 * Archive behavior (v4):
 *   On each run, the existing forum-daily.json (previous week's curation)
 *   is snapshotted to forum-archive/<prev-iso-week>.json BEFORE
 *   forum-daily.json is overwritten with this week's curation. The
 *   current week lives only in forum-daily.json (served as "CURRENT" in
 *   the week picker); forum-archive/index.json lists past weeks only.
 *
 *   v3 wrote the current week to both files on the same run, producing
 *   byte-identical files and a manifest entry that duplicated CURRENT
 *   in the dropdown (issue #29).
 */

import { writeFile, mkdir, readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const API_KEY = process.env.ANTHROPIC_API_KEY;
if (!API_KEY) {
  console.error("[curate-forum] ANTHROPIC_API_KEY is not set. Aborting.");
  process.exit(1);
}

const BOARDS = [
  { id: 1,  name: "Bitcoin Discussion" },
  { id: 6,  name: "Development & Technical Discussion" },
  { id: 73, name: "Economics" },
  { id: 75, name: "Politics & Society" },
];

const PAGES_PER_BOARD = 2; // board index pages to scrape, 40 threads each
const MAX_CANDIDATES = 120;
const COOLDOWN_HARD_WEEKS = 4; // recent weeks are excluded from the candidate pool outright
const COOLDOWN_SOFT_WEEKS = 8; // older weeks stay on the in-prompt avoid-rerun list this long
const MIN_POOL_AFTER_FILTER = 30; // relax the hard filter below this many candidates
const OUT_FILE = "forum-daily.json";
const MODEL = "claude-opus-4-8";
const MAX_TOKENS = 16000;
const FETCH_TIMEOUT_MS = 15000;

// Claude API retry policy. Transient failures (429 rate limit, 529 overloaded,
// 5xx, network blips) are common and self-resolving — a single weekly run must
// not die on one. Retry with exponential backoff before giving up.
const API_MAX_RETRIES = 5;
const API_RETRY_BASE_MS = 2000; // 2s, 4s, 8s, 16s, 32s
const API_RETRYABLE_STATUS = new Set([408, 409, 429, 500, 502, 503, 504, 529]);

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) " +
  "AppleWebKit/537.36 (KHTML, like Gecko) " +
  "Chrome/120.0.0.0 Safari/537.36";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");
const archiveDir = resolve(repoRoot, "forum-archive");

function log(msg) {
  console.log(`[curate-forum ${new Date().toISOString()}] ${msg}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Calculate ISO week number (YYYY-W##) for a given date.
 * ISO week starts on Monday, week 1 contains the first Thursday of the year.
 */
function getISOWeek(date = new Date()) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#039;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function stripTags(s) {
  return s.replace(/<[^>]+>/g, "").trim();
}

function parseBoardHtml(html, boardName) {
  const items = [];
  const spanRegex = /<span id="msg_(\d+)">\s*<a[^>]*href="[^"]*topic=(\d+)\.0[^"]*"[^>]*>([\s\S]*?)<\/a>/g;

  let m;
  while ((m = spanRegex.exec(html)) !== null) {
    const topicId = m[2];
    const title = decodeEntities(stripTags(m[3])).replace(/\s+/g, " ").trim();

    if (!title || title.length < 5) continue;
    if (/^\s*(Sticky|MOVED:|LOCKED:)/i.test(title)) continue;

    items.push({
      title,
      url: `https://bitcointalk.org/index.php?topic=${topicId}.0`,
      topic_id: topicId,
      board: boardName,
      author: "anonymous",
    });
  }

  // Enrich with author from nearby profile link
  return items.map((it) => {
    const anchorIdx = html.indexOf(`topic=${it.topic_id}.0`);
    if (anchorIdx === -1) return it;
    const slice = html.slice(anchorIdx, anchorIdx + 800);
    const profileMatch = slice.match(/<a[^>]*href="[^"]*action=profile;u=\d+[^"]*"[^>]*>([^<]+)<\/a>/);
    if (profileMatch) {
      it.author = decodeEntities(stripTags(profileMatch[1])).trim() || "anonymous";
    }
    return it;
  });
}

async function fetchBoardPage(board, offset) {
  const url = `https://bitcointalk.org/index.php?board=${board.id}.${offset}`;
  log(`Fetching board ${board.id} (${board.name}) offset ${offset}`);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: controller.signal,
      redirect: "follow",
    });
    clearTimeout(timeout);

    if (!res.ok) {
      log(`  -> HTTP ${res.status}, skipping`);
      return [];
    }

    const html = await res.text();
    log(`  -> received ${html.length} bytes`);
    const items = parseBoardHtml(html, board.name);
    log(`  -> parsed ${items.length} threads`);
    return items;
  } catch (err) {
    clearTimeout(timeout);
    log(`  -> fetch error: ${err.message}, skipping`);
    return [];
  }
}

async function fetchBoard(board) {
  // Pages fetched sequentially per board (polite to the server);
  // boards themselves still run in parallel.
  const pages = [];
  for (let p = 0; p < PAGES_PER_BOARD; p++) {
    pages.push(await fetchBoardPage(board, p * 40));
  }
  return pages.flat();
}

function dedupeByTopicId(items) {
  const seen = new Set();
  return items.filter((it) => {
    if (seen.has(it.topic_id)) return false;
    seen.add(it.topic_id);
    return true;
  });
}

/**
 * Threads featured in recent digests.
 *
 * Hard exclusion covers forum-daily.json plus the last COOLDOWN_HARD_WEEKS
 * archive weeks — those ids never reach the model at all. Only the older
 * tail (up to COOLDOWN_SOFT_WEEKS back) becomes a soft avoid-rerun list
 * inside the prompt, where Claude may bring back at most 2 with a reason.
 *
 * Archive weeks used to be soft-only, and the model routinely ignored the
 * limit: 2026-W23 and 2026-W24 shipped eight identical threads. A thread
 * the reader saw last month is a rerun no matter how good the reason.
 */
async function loadRecentlyFeatured() {
  const readJson = async (path) => {
    try {
      return JSON.parse(await readFile(path, "utf-8"));
    } catch {
      return null;
    }
  };

  const hardIds = new Set();
  const daily = await readJson(resolve(repoRoot, OUT_FILE));
  if (daily?.topics) {
    for (const t of daily.topics) {
      if (t.bitcointalk_topic_id) hardIds.add(String(t.bitcointalk_topic_id));
    }
    log(`Cooldown: ${hardIds.size} topics from last week (${daily.iso_week || "?"}) hard-excluded`);
  } else {
    log("Cooldown: no previous forum-daily.json found, nothing hard-excluded");
  }

  const soft = new Map(); // topic_id -> { title, weeks }
  const manifest = await readJson(resolve(archiveDir, "index.json"));
  const archiveWeeks = (manifest?.weeks || [])
    .map((w) => w.iso_week)
    .sort()
    .reverse();
  const hardWeeks = archiveWeeks.slice(0, COOLDOWN_HARD_WEEKS);
  const softWeeks = archiveWeeks.slice(COOLDOWN_HARD_WEEKS, COOLDOWN_SOFT_WEEKS);

  for (const wk of hardWeeks) {
    const data = await readJson(resolve(archiveDir, `${wk}.json`));
    for (const t of data?.topics || []) {
      const id = String(t.bitcointalk_topic_id || "");
      if (id) hardIds.add(id);
    }
  }
  log(`Cooldown: ${hardIds.size} topics hard-excluded (forum-daily + [${hardWeeks.join(", ")}])`);

  for (const wk of softWeeks) {
    const data = await readJson(resolve(archiveDir, `${wk}.json`));
    for (const t of data?.topics || []) {
      const id = String(t.bitcointalk_topic_id || "");
      if (!id || hardIds.has(id)) continue;
      const entry = soft.get(id) || { title: t.title_en || "", weeks: [] };
      entry.weeks.push(wk);
      soft.set(id, entry);
    }
  }
  log(`Cooldown: ${soft.size} topics from [${softWeeks.join(", ")}] on the soft avoid-list`);

  return { hardIds, soft };
}

function buildPrompt(candidates, recentlyFeatured) {
  const candidateLines = candidates
    .map((c) => `${c.title} | ${c.url} | ${c.author} | ${c.board}`)
    .join("\n");

  const softLines = [...recentlyFeatured.soft.entries()]
    .map(([id, e]) => `${id} | ${e.title} | featured: ${e.weeks.join(", ")}`)
    .join("\n");

  return `You are the editorial curator for SATOSHI.FILM - a Thai feature film about
generational debt, fiat money, and Bitcoin, told through one ordinary family
across four generations. The film's core message: "We are all trapped in a
system designed for us to lose. Truth waits to be verified."

I will give you a list of recent bitcointalk.org thread titles and URLs.
Select up to 21 that resonate with the film's themes:
- Generational economic trauma (parents passing debt to children)
- Fiat system decay / inflation
- Proof of work (as philosophy, not only as algorithm)
- Self-sovereignty, Don't Trust Verify
- The cypherpunk lineage (Chaum, Hughes, Szabo, Finney, Sassaman, May, Back)
- Quiet craftsmanship over spectacle
- Thai / Southeast Asian perspectives if present
- Freshness: prefer threads this digest has never featured before

AVOID:
- Price speculation threads, shitcoin pumps, trading tips
- Threads that are mostly noise, drama, or scam accusations
- Threads in languages other than English (unless specifically Thai)

RECENTLY FEATURED — anti-rerun rules:
Every thread featured in the last month has already been removed from your
candidate list, so anything you can see is fair game. The threads below are
older than that; the reader has still seen them. Default to NOT selecting
them again. You may bring back AT MOST 2 of them, and only when the thread
has a genuinely new development since it was featured — and when you do,
the take must acknowledge that the story has moved.

${softLines || "(none this run)"}

If fewer than 21 strong candidates exist, pick the best available and note
this in the curator_note. Never invent threads - only use ones from the list.

For each chosen thread, produce this JSON object:

{
  "bitcointalk_topic_id": "<number from the URL>",
  "title_en": "<the original thread title, cleaned>",
  "title_th": "<Thai headline rewritten per TRANSLATION CRAFT below — never word-by-word>",
  "author": "<OP username from the list>",
  "board": "<board name from the list>",
  "summary_en": "<ONE sentence, YOUR words - do NOT quote from the original>",
  "summary_th": "<ONE sentence in natural Thai — vary openings, do NOT default to 'บทความนี้...'>",
  "take_en": "<ONE sentence: how this connects to SATOSHI's themes. Literary voice.>",
  "take_th": "<ONE sentence Thai - can reference the film's world, never name characters>",
  "source_url": "https://bitcointalk.org/index.php?topic=<id>"
}

RULES:
- Paraphrase only. Never quote more than 5 words from the original.
- "Our take" = film's editorial voice. Contemplative, not hype.
- Avoid exclamation marks. Avoid "revolutionary" and "game-changer".
- Thai: Sarabun register (moderately formal). Not royal. Not slang.

TRANSLATION CRAFT FOR THAI FIELDS (title_th, summary_th, take_th):

You are not converting words; you are a Thai literary editor. Read the
English, understand it fully, then put it aside and write the sentence a
Thai essayist would write from scratch. The reader must never hear English
syntax underneath your Thai. Before output, reread every Thai field: if
its clause order or punctuation still mirrors the English, rewrite it.

FORBIDDEN — translationese patterns:
- English adverb-fronting. "Slowly, X is doing Y" must NOT become
  "ทีละน้อย X กำลังทำ Y". Restructure into Thai word order.
    BAD:  ทีละน้อย Bitcoin กำลังแยกเงินออกจากรัฐ
    GOOD: Bitcoin กำลังค่อยๆ ปลดเงินออกจากเงื้อมมือรัฐ
- Copied English title punctuation (colons, "...", dangling fragments).
  Recast as a Thai headline instead.
    BAD:  อะไรสำคัญกว่า: ทรัพย์สินส่วนตัว หรือความเสมอภาค
    GOOD: ระหว่างกรรมสิทธิ์ส่วนตัวกับความเสมอภาค อะไรสำคัญกว่ากัน
- Passive "ถูก" where Thai prefers an active or agentless construction;
  "มัน" as a dummy subject; stacked "ของ"; "อย่าง + adjective" calques.
- Opening every summary_th with "บทความนี้..." — vary the entry point or
  state the substance directly.

USE — the working tools of a professional translator:
- Thai rhetorical structures: "...ว่าเสี่ยงแล้ว ...ยิ่งเสี่ยงกว่า",
  balanced parallel clauses, questions ending in "กัน" or "ไหม".
    EN:   Bitcoin Is Risky... But Living on Fiat Is Riskier
    GOOD: Bitcoin ว่าเสี่ยงแล้ว แต่ฝากทั้งชีวิตไว้กับ fiat เสี่ยงยิ่งกว่า
- Treat titles as headlines: rhythm and weight matter more than
  word-for-word fidelity. Depart from literal wording freely, as long as
  the meaning and tone survive.
- Register: moderately formal, literary but plain — the voice of good
  Thai film criticism. Not royal, not slang, not ad copy.

KEEP IN ENGLISH — do NOT translate these terms, ever:
  private key, public key, hard fork, soft fork, proof of work, hash rate,
  block, blockchain, mining, mempool, UTXO, node, wallet, address, script,
  Lightning Network, Nostr, Taproot, SegWit, Schnorr, semantics, quantum,
  post-quantum, quantum hard fork, post-quantum migration, cryptography,
  protocol, algorithm, consensus, Byzantine, Merkle, elliptic curve, Bitcoin

TRANSLATE TO THAI naturally — avoid over-literal translations:
  "migration" in a technical/crypto context → "การอัปเกรด" or "การเปลี่ยนระบบ"
    (NOT "ย้ายถิ่น", which means emigrating to another country)
  "frozen" / "locked" → use the contextually correct Thai equivalent

UTF-8 SAFETY: Thai output fields must contain ONLY Thai Unicode characters,
  standard ASCII, or the approved English terms above. Do NOT output Cyrillic
  letters, look-alike Latin substitutes, or any other non-Thai non-ASCII glyphs.

Return ONLY valid JSON in this shape:

{
  "curated_date": "YYYY-MM-DD",
  "block_height": "-",
  "curator_note_th": "<ONE sentence about this week's theme>",
  "curator_note_en": "<ONE sentence about this week's theme>",
  "topics": [ ...up to 21 objects... ]
}

No markdown code fences. Raw JSON only.

Candidate threads:

${candidateLines}
`;
}

function extractJson(responseText) {
  // Extract content from a complete markdown code fence (handles preamble text)
  const fenceMatch = responseText.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) return fenceMatch[1].trim();

  // Strip incomplete leading/trailing fences
  const cleaned = responseText
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();

  // Last resort: find outermost JSON object by brace boundaries (handles preamble)
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start !== -1 && end > start) return cleaned.slice(start, end + 1);

  return cleaned;
}

async function callClaudeOnce(prompt) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      // Adaptive thinking: the model decides how much to reason before
      // writing. Thinking blocks are filtered out below (type !== "text").
      thinking: { type: "adaptive" },
      system: "You are a JSON-only API endpoint. Respond with raw JSON exclusively. Do not include markdown code fences, preamble text, or any explanation — only the JSON object itself.",
      messages: [{ role: "user", content: prompt }],
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    const err = new Error(`Claude API ${res.status}: ${errText}`);
    err.status = res.status;
    throw err;
  }

  return res.json();
}

async function callClaude(prompt) {
  log(`Calling Claude API (${MODEL}, max_tokens=${MAX_TOKENS})`);

  let data;
  for (let attempt = 1; ; attempt++) {
    try {
      data = await callClaudeOnce(prompt);
      break;
    } catch (err) {
      // Retry on transient API failures (429/529/5xx) and network errors
      // (fetch rejects with no .status). Client errors (4xx) are permanent.
      const status = err.status;
      const retryable =
        status === undefined || API_RETRYABLE_STATUS.has(status);
      if (!retryable || attempt > API_MAX_RETRIES) {
        throw err;
      }
      const delay = API_RETRY_BASE_MS * 2 ** (attempt - 1);
      log(
        `Claude API call failed (attempt ${attempt}/${API_MAX_RETRIES}): ${err.message}. Retrying in ${delay}ms`
      );
      await sleep(delay);
    }
  }

  const responseText = data.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n");

  log(`[DEBUG] Raw response (first 500 chars): ${responseText.slice(0, 500)}`);

  return extractJson(responseText);
}

(async () => {
  try {
    log("Starting weekly curation run (HTML scraping mode)");
    const boardResults = await Promise.all(BOARDS.map(fetchBoard));
    let candidates = boardResults.flat();
    candidates = dedupeByTopicId(candidates);
    log(`Collected ${candidates.length} unique candidates across ${BOARDS.length} boards`);

    if (candidates.length < 5) {
      log("Too few candidates (<5). Aborting - likely a parsing or fetch issue.");
      if (candidates.length) {
        await writeFile(
          resolve(repoRoot, "forum-daily.debug.json"),
          JSON.stringify(candidates, null, 2)
        );
        log("Wrote forum-daily.debug.json with partial candidates");
      }
      process.exit(2);
    }

    const recentlyFeatured = await loadRecentlyFeatured();
    const fresh = candidates.filter(
      (c) => !recentlyFeatured.hardIds.has(String(c.topic_id))
    );
    if (fresh.length >= MIN_POOL_AFTER_FILTER) {
      log(`Hard filter: ${candidates.length} -> ${fresh.length} candidates after removing last week's topics`);
      candidates = fresh;
    } else {
      log(`Hard filter RELAXED: only ${fresh.length} fresh candidates (<${MIN_POOL_AFTER_FILTER}), keeping repeats this run`);
    }

    candidates = candidates.slice(0, MAX_CANDIDATES);

    const prompt = buildPrompt(candidates, recentlyFeatured);
    const raw = await callClaude(prompt);

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      log("Failed to parse Claude response as JSON.");
      await writeFile(resolve(repoRoot, "forum-daily.raw.txt"), raw);
      throw err;
    }

    if (!Array.isArray(parsed.topics) || parsed.topics.length === 0) {
      throw new Error("Claude response missing valid topics array");
    }

    // Guarantee source_url on every topic — Claude sometimes omits it
    parsed.topics = parsed.topics.map(t => ({
      ...t,
      source_url: t.source_url ||
        (t.bitcointalk_topic_id
          ? `https://bitcointalk.org/index.php?topic=${t.bitcointalk_topic_id}.0`
          : "#"),
    }));

    const today = new Date().toISOString().slice(0, 10);
    parsed.curated_date = today;

    // Calculate ISO week and add to JSON
    const isoWeek = getISOWeek(new Date());
    parsed.iso_week = isoWeek;
    log(`ISO week: ${isoWeek}`);

    // Ensure archive directory exists
    await mkdir(archiveDir, { recursive: true });

    const outPath = resolve(repoRoot, OUT_FILE);

    // 1. Read existing forum-daily.json to capture the PREVIOUS week's data
    //    before we overwrite it. That snapshot is what belongs in the archive.
    let previousWeekData = null;
    try {
      const existingDailyRaw = await readFile(outPath, "utf-8");
      const existingDaily = JSON.parse(existingDailyRaw);
      if (existingDaily.iso_week && existingDaily.iso_week !== isoWeek) {
        previousWeekData = existingDaily;
      } else if (!existingDaily.iso_week) {
        log("Existing forum-daily.json has no iso_week field, skipping archive");
      } else {
        log(`Existing forum-daily.json is same week (${isoWeek}), skipping archive`);
      }
    } catch (err) {
      log("No existing forum-daily.json to archive (first run?)");
    }

    // 2. Snapshot the previous week to forum-archive/<prev-iso-week>.json
    if (previousWeekData) {
      const prevWeek = previousWeekData.iso_week;
      const prevArchivePath = resolve(archiveDir, `${prevWeek}.json`);
      await writeFile(prevArchivePath, JSON.stringify(previousWeekData, null, 2) + "\n");
      log(`Archived previous week: forum-archive/${prevWeek}.json`);
    }

    // 3. Update archive manifest (index.json)
    const manifestPath = resolve(archiveDir, "index.json");
    let manifest = { weeks: [] };
    try {
      const existingManifest = await readFile(manifestPath, "utf-8");
      manifest = JSON.parse(existingManifest);
    } catch (err) {
      log("No existing manifest, creating new one");
    }

    // Current week lives in forum-daily.json (CURRENT option), never the archive.
    // Drop any stale entry for the current week from older buggy runs.
    const beforeLen = manifest.weeks.length;
    manifest.weeks = manifest.weeks.filter(w => w.iso_week !== isoWeek);
    if (manifest.weeks.length !== beforeLen) {
      log(`Removed stale current-week entry (${isoWeek}) from manifest`);
    }

    // Record the previous week we just archived
    if (previousWeekData) {
      const prevWeek = previousWeekData.iso_week;
      const existing = manifest.weeks.find(w => w.iso_week === prevWeek);
      if (existing) {
        existing.curated_date = previousWeekData.curated_date;
        existing.topic_count = previousWeekData.topics?.length || 0;
        log(`Updated ${prevWeek} in manifest`);
      } else {
        manifest.weeks.unshift({
          iso_week: prevWeek,
          curated_date: previousWeekData.curated_date,
          topic_count: previousWeekData.topics?.length || 0,
        });
        log(`Added ${prevWeek} to manifest`);
      }
    }

    // Keep manifest sorted by ISO week (newest first)
    manifest.weeks.sort((a, b) => b.iso_week.localeCompare(a.iso_week));

    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    log("Updated manifest: forum-archive/index.json");

    // 4. Write forum-daily.json (overwrites previous week's content)
    await writeFile(outPath, JSON.stringify(parsed, null, 2) + "\n");
    log(`Wrote ${parsed.topics.length} topics to ${OUT_FILE}`);
    log("Done.");
  } catch (err) {
    console.error("[curate-forum] FATAL:", err.message);
    process.exit(1);
  }
})();
