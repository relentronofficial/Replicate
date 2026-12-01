#!/usr/bin/env node
// Golden smoke run (roadmap task 14): runs each pair in tests/golden/pairs.json through the live
// stack (docker compose up) via the public API, and writes tests/golden/report.json with plan
// validity, latency and AI cost per Reel. Usage: pnpm golden  (API_URL to target another stack)
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';

const API = process.env.API_URL ?? 'http://localhost:4000';
const WID = '01936b2a-0000-7000-8000-000000000002';
const base = `${API}/v1/workspaces/${WID}`;
const root = new URL('..', import.meta.url).pathname;
const { pairs } = JSON.parse(readFileSync(join(root, 'tests/golden/pairs.json'), 'utf8'));
const dir = mkdtempSync(join(os.tmpdir(), 'replicut-golden-'));

function ffmpeg(args) {
  execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
}

function makeReference(name, { seconds, pattern, cutEvery }) {
  // Hue jumps every `cutEvery` seconds read as hard cuts.
  const out = join(dir, `${name}-ref.mp4`);
  ffmpeg([
    '-f',
    'lavfi',
    '-t',
    String(seconds),
    '-i',
    `${pattern}=s=720x1280:r=30`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=880:duration=${seconds}`,
    '-vf',
    `hue=h='floor(t/${cutEvery})*67'`,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-shortest',
    out,
  ]);
  return out;
}

function makeSource(name, { seconds, pattern, tone }) {
  const out = join(dir, `${name}-src.mp4`);
  ffmpeg([
    '-f',
    'lavfi',
    '-t',
    String(seconds),
    '-i',
    `${pattern}=s=1280x720:r=30`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=${tone}:duration=${seconds}`,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-shortest',
    out,
  ]);
  return out;
}

async function api(path, body) {
  const res = await fetch(
    `${base}${path}`,
    body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        },
  );
  const json = await res.json();
  if (!res.ok) throw new Error(`${path}: ${res.status} ${JSON.stringify(json)}`);
  return json;
}

async function upload(kind, path) {
  const bytes = statSync(path).size;
  const { assetId, uploadUrl } = await api('/uploads', {
    kind,
    filename: path,
    bytes,
    mime: 'video/mp4',
    attestation: true,
  });
  const put = await fetch(uploadUrl, { method: 'PUT', body: readFileSync(path) });
  if (!put.ok) throw new Error(`upload ${kind}: HTTP ${put.status}`);
  await api(`/assets/${assetId}/complete`, {});
  return assetId;
}

// Make every clip first, so slow encoding never sits between API calls.
const media = pairs.map((pair) => ({
  ref: makeReference(pair.name, pair.reference),
  src: makeSource(pair.name, pair.source),
}));

const results = [];
for (const [i, pair] of pairs.entries()) {
  process.stdout.write(`${pair.name}: `);
  const { ref, src } = media[i];
  const [refId, srcId] = await Promise.all([upload('reference', ref), upload('source', src)]);
  const uploaded = Date.now(); // both uploads complete (PRD 1 goal: first preview < 5 min)
  const project = await api('/projects', { referenceAssetId: refId, sourceAssetId: srcId });
  let gen = await api(`/projects/${project.id}/generations`, {});
  while (!['completed', 'failed', 'cancelled'].includes(gen.status)) {
    await new Promise((r) => setTimeout(r, 2000));
    gen = await api(`/generations/${gen.id}`);
  }
  const latencySec = Math.round((Date.now() - uploaded) / 100) / 10;
  results.push({
    name: pair.name,
    sourceSec: pair.source.seconds,
    status: gen.status,
    planValid: gen.status === 'completed' || gen.errorCode !== 'PLAN_INVALID',
    errorCode: gen.errorCode,
    latencySec,
    aiCostUsd: gen.aiCostUsd,
  });
  console.log(
    `${gen.status}${gen.errorCode ? ` (${gen.errorCode})` : ''} in ${latencySec} s, AI ${gen.aiCostUsd} USD`,
  );
}

const sixty = results
  .filter((r) => r.sourceSec === 60 && r.status === 'completed')
  .map((r) => r.latencySec)
  .sort((a, b) => a - b);
const mid = Math.floor(sixty.length / 2);
const median =
  sixty.length === 0
    ? null
    : sixty.length % 2
      ? sixty[mid]
      : Math.round(((sixty[mid - 1] + sixty[mid]) / 2) * 10) / 10;
const report = {
  generatedAt: new Date().toISOString(),
  machine: {
    cpus: os.cpus().length,
    cpuModel: os.cpus()[0]?.model ?? null,
    memoryGb: Math.round(os.totalmem() / 2 ** 30),
  },
  aiMode: process.env.OPENROUTER_API_KEY
    ? 'openrouter'
    : 'offline (no OPENROUTER_API_KEY in this shell; check the planner service)',
  pairs: results,
  median60sLatencySec: median,
  target60sLatencySec: 300,
};
writeFileSync(join(root, 'tests/golden/report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(
  `median for 60 s sources: ${median} s (target 300 s); report: tests/golden/report.json`,
);
if (results.some((r) => r.status !== 'completed')) process.exit(1);
