// Optional, local-only hint. A request's token usage is not a live context meter.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const unknown = (reason, compactionSeen = null) => ({ status: 'unknown', reason, compactionSeen });

// Only the standard sessions/YYYY/MM/DD layout, never nested subagent logs.
function locate(home, id) {
  const root = path.join(home, 'sessions');
  if (!path.isAbsolute(home) || /^[\\/]{2}/.test(home) || !fs.lstatSync(root).isDirectory()) return [];
  let dirs = [root];
  for (const part of [/^\d{4}$/, /^\d{2}$/, /^\d{2}$/]) {
    dirs = dirs.flatMap(dir => fs.readdirSync(dir, { withFileTypes: true })
      .filter(e => e.isDirectory() && part.test(e.name)).map(e => path.join(dir, e.name)));
  }
  const file = new RegExp('^rollout-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-' + id + '\\.jsonl$', 'i');
  return dirs.flatMap(dir => fs.readdirSync(dir, { withFileTypes: true })
    .filter(e => e.isFile() && file.test(e.name)).map(e => path.join(dir, e.name)));
}

function primary(meta, id) {
  return meta?.id?.toLowerCase() === id && (!meta.session_id || meta.session_id.toLowerCase() === id)
    && ![meta.source, meta.thread_source].some(s => s === 'subagent' || s?.subagent || s?.type === 'subagent');
}

async function inspect(id, home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')) {
  if (typeof id !== 'string' || !uuid.test(id)) return unknown('invalid_id');
  id = id.toLowerCase();
  try {
    const files = locate(home, id);
    if (files.length !== 1) return unknown(files.length ? 'ambiguous' : 'missing');
    const stream = fs.createReadStream(files[0], { encoding: 'utf8' });
    let identified = false, compactionSeen = false, stale = false, sample;
    try {
      for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
        if (!line.trim()) continue;
        const { type, timestamp, payload } = JSON.parse(line);
        if (!identified || type === 'session_meta') {
          if (type !== 'session_meta' || !primary(payload, id)) return unknown('invalid_metadata');
          identified = true;
          continue;
        }
        const event = type === 'event_msg' && payload?.type;
        if (type === 'compacted' || event === 'context_compacted' ||
            (type === 'response_item' && payload?.type === 'compaction')) {
          compactionSeen = stale = true;
        } else if (event === 'token_count') {
          // total_token_usage accumulates across calls and must never be substituted.
          const lastTotalTokens = payload.info?.last_token_usage?.total_tokens;
          const modelContextWindow = payload.info?.model_context_window;
          const time = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
          if (![lastTotalTokens, modelContextWindow].every(n => Number.isSafeInteger(n) && n > 0)
              || !Number.isFinite(time) || time > Date.now()) {
            sample = null;
            continue;
          }
          sample = { sampledAt: new Date(time).toISOString(), lastTotalTokens, modelContextWindow };
          stale = false;
        } else if (type === 'turn_context' || type === 'response_item' ||
                   event === 'task_started' || event === 'user_message') {
          stale = true;
        }
      }
    } finally {
      stream.destroy();
    }
    if (!identified) return unknown('invalid_metadata');
    if (!sample) return unknown(sample === null ? 'invalid_sample' : 'no_sample', compactionSeen);
    return { status: stale ? 'stale' : 'observed', ...sample, compactionSeen };
  } catch {
    return unknown('unavailable');
  }
}

module.exports = { inspect };
if (require.main === module) {
  inspect(process.argv.length === 3 ? process.argv[2] : undefined).then(r => console.log(JSON.stringify(r)));
}
