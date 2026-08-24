#!/usr/bin/env node
/**
 * Stage 3 of the weekly forum curation: validate and publish.
 *
 * Reads the digest /curate-forum wrote to forum-next.json, checks every rule
 * that can be checked mechanically, then rotates the archive:
 *
 *   forum-daily.json (last week)  ->  forum-archive/<prev-iso-week>.json
 *   forum-next.json  (this week)  ->  forum-daily.json
 *
 * The current week lives only in forum-daily.json (served as CURRENT in the
 * week picker); forum-archive/index.json lists past weeks only.
 *
 * Validation is not a formality. The editorial rules that matter most -
 * never invent a thread, never rerun one inside its cooldown, keep Thai
 * fields free of look-alike glyphs - are exactly the ones a model can drift
 * on, so they are enforced here rather than requested in a prompt.
 */

import { writeFile, mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import {
  CANDIDATES_FILE,
  DAILY_FILE,
  NEXT_FILE,
  archiveDir,
  manifestPath,
  readJson,
  log as baseLog,
} from "./lib/forum-util.mjs";
import { validateDigest } from "./lib/validate-digest.mjs";

const log = (msg) => baseLog("publish-digest", msg);

(async () => {
  try {
    const digest = await readJson(NEXT_FILE);
    if (!digest) throw new Error("forum-next.json not found - did /curate-forum run?");

    const candidates = await readJson(CANDIDATES_FILE);
    if (!candidates) throw new Error("forum-candidates.json not found - run fetch-candidates.mjs first");

    const errors = validateDigest(digest, candidates);
    if (errors.length) {
      console.error(`[publish-digest] ${errors.length} validation error(s):`);
      for (const e of errors) console.error(`  - ${e}`);
      process.exit(1);
    }
    log(`Validated ${digest.topics.length} topics for ${digest.iso_week}`);

    // Fill in anything the digest may have left off.
    digest.block_height = digest.block_height || "-";
    digest.curated_date = digest.curated_date || candidates.curated_date;
    digest.topics = digest.topics.map((t) => ({
      ...t,
      source_url: t.source_url || `https://bitcointalk.org/index.php?topic=${t.bitcointalk_topic_id}.0`,
    }));

    await mkdir(archiveDir, { recursive: true });

    // Snapshot the outgoing week before forum-daily.json is overwritten.
    const previous = await readJson(DAILY_FILE);
    let archived = null;
    if (previous?.iso_week && previous.iso_week !== digest.iso_week) {
      archived = previous;
      await writeFile(
        resolve(archiveDir, `${previous.iso_week}.json`),
        JSON.stringify(previous, null, 2) + "\n"
      );
      log(`Archived previous week: forum-archive/${previous.iso_week}.json`);
    } else if (previous?.iso_week === digest.iso_week) {
      log(`forum-daily.json is already ${digest.iso_week}, nothing to archive`);
    }

    const manifest = (await readJson(manifestPath)) || { weeks: [] };
    // The current week lives in forum-daily.json, never the archive.
    manifest.weeks = manifest.weeks.filter((w) => w.iso_week !== digest.iso_week);
    if (archived) {
      manifest.weeks = manifest.weeks.filter((w) => w.iso_week !== archived.iso_week);
      manifest.weeks.push({
        iso_week: archived.iso_week,
        curated_date: archived.curated_date,
        topic_count: archived.topics?.length || 0,
      });
    }
    manifest.weeks.sort((a, b) => b.iso_week.localeCompare(a.iso_week));
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    log("Updated manifest: forum-archive/index.json");

    await writeFile(DAILY_FILE, JSON.stringify(digest, null, 2) + "\n");
    log(`Published ${digest.topics.length} topics to forum-daily.json (${digest.iso_week})`);

    // Intermediate files are build artifacts, not content.
    await rm(NEXT_FILE, { force: true });
    await rm(CANDIDATES_FILE, { force: true });
    log("Done.");
  } catch (err) {
    console.error("[publish-digest] FATAL:", err.message);
    process.exit(1);
  }
})();
