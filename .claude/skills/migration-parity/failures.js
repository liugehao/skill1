'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

const local = path.join(__dirname, '.local');
const runs = path.join(local, 'runs');
const destination = path.join(local, 'failures', 'failures.json');
const lock = path.join(path.dirname(destination), '.publish.lock');

function publishedResults() {
  if (!fs.existsSync(runs)) return [];
  return fs.readdirSync(runs).sort().flatMap((id) => {
    const file = path.join(runs, id, 'results.json');
    return fs.existsSync(file) ? [{ id, file }] : [];
  });
}

function failureScope(run, page) {
  return JSON.stringify([run.configPath ?? path.join(local, 'config.json'), run.list, run.baseline, run.databaseMode,
    run.profileScope ?? [], page.id, page.old, page.new]);
}

function scopeId(scope) {
  return createHash('sha256').update(scope).digest('hex').slice(0, 16);
}

function collect(results) {
  const latest = new Map();
  const completed = new Map();
  const issued = new Map();
  for (const { id, file } of results) {
    const run = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const result of run.pages) {
      const { page, status, incomplete, spec } = result;
      const configPath = run.configPath ?? path.join(local, 'config.json');
      const scope = failureScope(run, page);
      const timestamp = result.completedAt ?? id.slice(0, 10) + 'T' +
        id.slice(11, 19).replaceAll('-', ':') + '.' + id.slice(20, 23) + 'Z';
      if (completed.has(scope) && completed.get(scope) > timestamp) continue;
      completed.set(scope, timestamp);
      if (status === 'equal' && !incomplete) {
        latest.delete(scope);
        continue;
      }
      const failureId = scopeId(scope);
      if (issued.has(failureId) && issued.get(failureId) !== scope) {
        throw Error(`未合格 ID ${failureId} が重複しています。対象を特定できないため一覧の更新を中止しました。`);
      }
      issued.set(failureId, scope);
      latest.set(scope, {
        failureId,
        page, status, incomplete: Boolean(incomplete), reason: result.reason, spec,
        baseline: run.baseline, databaseMode: run.databaseMode, configPath, list: run.list,
        profiles: run.profiles, replay: run.replay,
        runId: id,
        completedAt: timestamp,
        report: `../runs/${id}/テスト結果.md`,
        results: `../runs/${id}/results.json`,
        cases: result.cases.filter((entry) => entry.status !== 'equal').map((entry) => ({
          id: entry.id,
          title: entry.title,
          status: entry.status,
          profile: entry.profile,
          workflowProfiles: entry.workflow?.map((stage) => stage.profile),
          reason: entry.reason ?? entry.old_e1?.reason ?? entry.new_e1?.reason,
        })),
      });
    }
  }
  return { version: 1, pages: [...latest.values()].sort((a, b) => a.page.id.localeCompare(b.page.id)) };
}

async function acquirePublicationLock() {
  const until = Date.now() + 10_000;
  while (true) {
    try {
      return fs.openSync(lock, 'wx', 0o600);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (Date.now() >= until) {
        throw Error('未合格画面一覧の更新ロックを取得できませんでした。実行終了後に failures を再実行してください。');
      }
      await delay(100);
    }
  }
}

async function refreshFailures() {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const handle = await acquirePublicationLock();
  const temp = `${destination}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(handle, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }) + '\n');
    fs.writeFileSync(temp, JSON.stringify(collect(publishedResults()), null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, destination);
    return destination;
  } finally {
    fs.closeSync(handle);
    fs.rmSync(temp, { force: true });
    fs.unlinkSync(lock);
  }
}

module.exports = refreshFailures;

module.exports.failureIdFor = (run, page) => scopeId(failureScope(run, page));
