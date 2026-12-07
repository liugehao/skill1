'use strict';

const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { parseArgs, isDeepStrictEqual } = require('node:util');

const { suiteRoot: root, local, output } = require('./paths');
const sides = { old_e1: 'old', new_e1: 'new' };
const identifier = /^[a-z0-9][a-z0-9_-]*$/i;
const readJSON = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const sharedLock = output('shared-write.lock');
const databaseModes = ['unknown', 'shared-operational', 'shared-isolated', 'separate-isolated'];

function lockSharedWrites(dir) {
  try {
    fs.writeFileSync(sharedLock, JSON.stringify({ pid: process.pid, dir }) + '\n', { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw Error('共有テストDBの書き込みロックが残っています。既存の実行または復旧状況を確認してください。');
  }
}

function validatePages(pages) {
  if (!Array.isArray(pages) || pages.length === 0) throw Error('画面リストが空か、形式が正しくありません。');
  const seen = new Set();
  for (const page of pages) {
    if (!identifier.test(page?.id ?? '') || typeof page.id !== 'string' ||
        ![page.title, page.old, page.new].every((value) => typeof value === 'string' && value.trim())) {
      throw Error('各画面に有効な id、title、old、new が必要です。');
    }
    if (seen.has(page.id.toLowerCase())) throw Error(`画面 ID の重複: ${page.id}`);
    seen.add(page.id.toLowerCase());
  }
  return pages;
}

function options() {
  const { positionals, values: flags } = parseArgs({
    allowPositionals: true,
    options: {
      list: { type: 'string' },
      id: { type: 'string', multiple: true },
      page: { type: 'string', multiple: true },
      limit: { type: 'string' },
      config: { type: 'string', default: local('config.json') },
      rerun: { type: 'boolean' },
      video: { type: 'boolean' },
      html: { type: 'boolean' },
      profile: { type: 'string', multiple: true },
      'allow-write': { type: 'boolean' },
      'defer-failures': { type: 'boolean' },
    },
  });
  const [command] = positionals;
  if (!['plan', 'run'].includes(command) || positionals.length !== 1 ||
      (!flags.list && !flags.page?.length) || (flags.list && flags.page) ||
      (flags.id && !flags.list) || (flags.limit && (flags.id || flags.page))) {
    throw Error('使用方法: runner.js plan|run --list <ファイル> [--limit N | --id ID ...] または --page <画面JSON> ...。');
  }
  const limit = Number(flags.limit ?? 3);
  if (!Number.isSafeInteger(limit) || limit < 1) throw Error('--limit には正の整数を指定してください。');
  return { command, flags, limit };
}

function selectPages(flags, limit, baseline, profileScope) {
  const list = flags.list ? fs.realpathSync(flags.list) : null;
  const pages = validatePages(list ? readJSON(list) : flags.page.map((entry) => JSON.parse(entry)));
  const history = new Map();
  if (list && fs.existsSync(output('runs'))) {
    const runs = fs.readdirSync(output('runs')).sort().reverse();
    for (const run of runs) {
      const file = output('runs', run, 'results.json');
      if (!fs.existsSync(file)) continue;
      const record = readJSON(file);
      if (record.list !== list || record.baseline !== baseline ||
          !isDeepStrictEqual(record.profileScope ?? [], profileScope)) continue;
      for (const result of record.pages) {
        const key = pageKey(result.page);
        if (!history.has(key)) history.set(key, result.incomplete ? 'incomplete' : result.status);
      }
    }
  }
  const keyFor = (page) => history.get(pageKey(page));
  let selected = pages;
  if (flags.id) {
    selected = [...new Set(flags.id)].map((id) => {
      const page = pages.find((entry) => entry.id === id);
      if (!page) throw Error(`リストに画面 ${id} がありません。`);
      return page;
    });
  } else if (list) {
    selected = pages.filter((page) => flags.rerun || !keyFor(page)).slice(0, limit);
  }
  return { list, selected, history: pages.map((page) => ({ id: page.id, status: keyFor(page) ?? 'untested' })) };
}

function pageKey(page) {
  return JSON.stringify([page.id, page.old, page.new]);
}

function targetURL(entry, baseURL) {
  const target = new URL(entry, baseURL);
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password ||
      target.origin !== new URL(baseURL).origin) {
    throw Error('画面 URL は、認証情報を含まない対象システムと同一オリジンの HTTP(S) URL にしてください。');
  }
  return target.href;
}

function configuration(file) {
  const config = readJSON(path.resolve(file));
  for (const system of Object.keys(sides)) targetURL(config[system].baseURL, config[system].baseURL);
  const profiles = config.profiles ?? {
    default: { title: '既定のアカウント', old_e1: config.old_e1.auth, new_e1: config.new_e1.auth },
  };
  if (typeof profiles !== 'object' || Array.isArray(profiles) || !Object.keys(profiles).length) {
    throw Error('profiles には旧・新システムのアカウントの組を指定してください。');
  }
  for (const [id, profile] of Object.entries(profiles)) {
    if (!identifier.test(id) || (id === 'default' && config.profiles) ||
        typeof profile?.title !== 'string' || !profile.title.trim()) {
      throw Error(`プロフィール ${id} の ID または表示名が無効です。`);
    }
    for (const system of Object.keys(sides)) {
      const auth = profile[system];
      if (!['none', 'state', 'script'].includes(auth?.mode) ||
          (auth.mode !== 'none' && (typeof auth.path !== 'string' || !auth.path.trim()))) {
        throw Error(`${id} / ${system} の認証設定を確認してください。`);
      }
      if (auth.mode === 'script' && config.profiles &&
          ![auth.usernameEnv, auth.passwordEnv].every((value) => typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(value))) {
        throw Error(`${id} / ${system} にログイン用の環境変数名を指定してください。`);
      }
    }
  }
  if (new Set(Object.keys(profiles).map((id) => id.toLowerCase())).size !== Object.keys(profiles).length) {
    throw Error('プロフィール ID は大文字・小文字を区別せず一意にしてください。');
  }
  config.accountProfiles = profiles;
  if (typeof config.baseline !== 'string' || !config.baseline.trim()) throw Error('baseline を設定してください。');
  config.databaseMode ??= 'unknown';
  if (!databaseModes.includes(config.databaseMode)) throw Error('databaseMode の値が無効です。');
  return config;
}

function readSpec(page, accountProfiles) {
  const file = path.join('playwright', 'specs', `${page.id}.spec.js`);
  const spec = require(path.join(root, file));
  if (!spec.cases?.length || !spec.coverage?.length) throw Error('テストケースと機能一覧を記載してください。');
  const ids = new Set();
  for (const item of spec.cases) {
    if (!identifier.test(item.id ?? '') || typeof item.id !== 'string' || ids.has(item.id.toLowerCase()) ||
        !item.title || !item.preconditions || !item.steps?.length || (!item.workflow && typeof item.run !== 'function')) {
      throw Error('テストケースに一意の ID、件名、前提条件、手順、run 関数が必要です。');
    }
    if (item.profiles !== undefined && (!Array.isArray(item.profiles) || !item.profiles.length ||
        !item.profiles.every((id) => typeof id === 'string' && Object.hasOwn(accountProfiles, id)))) {
      throw Error(`${item.id} に未定義のプロフィールが指定されています。`);
    }
    if (item.workflow) {
      const stages = item.workflow;
      if (!Array.isArray(stages) || new Set(stages.map((stage) => stage.id)).size !== stages.length ||
          new Set(stages.map((stage) => stage.profile)).size < 2 || item.profiles || item.run ||
          stages.some((stage) => typeof stage.id !== 'string' || !identifier.test(stage.id) ||
            !stage.title || typeof stage.run !== 'function' || !Object.hasOwn(accountProfiles, stage.profile)) ||
          (item.writes && (typeof item.prepare !== 'function' || typeof item.verifyReset !== 'function'))) {
        throw Error(`${item.id} のワークフローの工程、プロフィール、データ復元処理を確認してください。`);
      }
    }
    if (item.writes && typeof item.cleanup !== 'function') throw Error('書き込みテストには cleanup 関数が必要です。');
    ids.add(item.id.toLowerCase());
  }
  const covered = new Set();
  for (const item of spec.coverage) {
    if (!item.feature || Boolean(item.pending) === Boolean(item.cases?.length)) {
      throw Error('各機能にケース ID または pending の理由を記載してください。');
    }
    for (const id of item.cases ?? []) {
      if (!spec.cases.some((entry) => entry.id === id)) throw Error(`機能一覧に未定義のケース ID ${id} が含まれています。`);
      covered.add(id);
    }
  }
  if (covered.size !== spec.cases.length) throw Error('すべてのケースを機能一覧に関連付けてください。');
  return { ...spec, file };
}

const reportPath = require('./report');
const refreshFailures = require('./failures');
const executeCase = require('./scenario');

async function executePage(browser, config, flags, dir, page, profileIds) {
  const result = { page, status: 'blocked', cases: [] };
  let spec;
  try {
    spec = readSpec(page, config.accountProfiles);
    result.spec = spec.file;
    result.coverage = spec.coverage;
    for (const [system, route] of Object.entries(sides)) targetURL(page[route], config[system].baseURL);
  } catch (error) {
    result.reason = error.code === 'MODULE_NOT_FOUND' ? 'ケースファイルか依存関係が不足しています。' : '画面 URL またはテストケースの設定を確認してください。';
    result.diagnostic = error.message;
    return result;
  }
  const assignments = spec.cases.flatMap((item) => {
    if (item.workflow) return [{ item, profileId: item.workflow[0].profile }];
    return profileIds.filter((profileId) => !item.profiles || item.profiles.includes(profileId))
      .map((profileId) => ({ item, profileId }));
  });
  if (!assignments.length) {
    result.reason = '指定されたプロフィールに該当するテストケースがありません。';
    return result;
  }
  result.coverage = spec.coverage.map((feature) => feature.cases && !assignments.some(({ item }) => feature.cases.includes(item.id))
    ? { ...feature, excluded: true } : feature);
  for (const { item, profileId } of assignments) {
    const profile = config.accountProfiles[profileId];
    const entry = { id: item.id, title: item.title, preconditions: item.preconditions, steps: item.steps, impact: item.impact };
    if (item.workflow) {
      entry.workflow = item.workflow.map(({ id, title, profile }) => ({
        id, title, profile, profileTitle: config.accountProfiles[profile].title,
      }));
    } else {
      entry.profile = profileId;
      entry.profileTitle = profile.title;
    }
    result.cases.push(entry);
    if (item.workflow && item.workflow.some((stage) => !profileIds.includes(stage.profile))) {
      entry.status = 'blocked';
      entry.reason = 'ワークフローに必要なプロフィールが揃っていません。';
      continue;
    }
    const shared = item.writes && config.databaseMode === 'shared-isolated';
    const writable = flags['allow-write'] && ['shared-isolated', 'separate-isolated'].includes(config.databaseMode) &&
      Object.keys(sides).every((side) => config[side].environment === 'isolated');
    if (item.writes && !writable) {
      entry.status = 'blocked';
      entry.reason = '書き込みには、許可された隔離環境の設定と --allow-write が必要です。';
      continue;
    }
    if (shared && (typeof item.prepare !== 'function' || typeof item.verifyReset !== 'function')) {
      entry.status = 'blocked';
      entry.reason = '共有テストDBには prepare と verifyReset 関数が必要です。';
      continue;
    }
    if (shared || item.workflow) entry.fixtureKey = `PARITY-${randomUUID()}`;
    if (shared) {
      fs.appendFileSync(sharedLock, JSON.stringify({ page: page.id, case: item.id, profiles: item.workflow ? [...new Set(item.workflow.map((stage) => stage.profile))] : [profileId], fixtureKey: entry.fixtureKey }) + '\n');
    }
    for (const [system, route] of Object.entries(sides)) {
      const side = { ...config[system], auth: profile[system] };
      entry[system] = await executeCase(browser, config, side, system, targetURL(page[route], side.baseURL),
        dir, page.id, item, { video: flags.video, html: flags.html, profileId }, entry.fixtureKey ? {
          fixtureKey: entry.fixtureKey,
          expectedBaseline: entry.old_e1?.baseline,
          verifyBaseline: shared || Boolean(item.writes && item.workflow),
        } : undefined);
      if (entry[system].cleanupFailed || ((shared || item.workflow) && entry[system].reason)) break;
    }
    const old = entry.old_e1;
    const latest = entry.new_e1;
    const blocked = old?.reason || latest?.reason;
    const measured = old && latest && !blocked;
    entry.status = measured ? (isDeepStrictEqual(old.checks, latest.checks) ? 'equal' : 'different') : 'blocked';
    if (old?.cleanupFailed || latest?.cleanupFailed) {
      result.reason = 'テストデータの復元を確認できないため、今回の実行を中止しました。';
      result.interrupted = true;
      break;
    }
  }
  if (result.cases.some((item) => item.status === 'different')) result.status = 'different';
  else if (result.cases.every((item) => item.status === 'equal') && !spec.coverage.some((item) => item.pending)) result.status = 'equal';
  result.incomplete = Boolean(result.interrupted || spec.coverage.some((item) => item.pending) ||
    result.cases.some((item) => item.status === 'blocked'));
  return result;
}

function loadCredentialFile() {
  const file = local('.env');
  if (typeof process.loadEnvFile !== 'function') {
    if (fs.existsSync(file)) throw Error('.local/.env を使うには Node.js 20.12 以降が必要です。');
    return;
  }
  try {
    process.loadEnvFile(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw Error('.local/.env を読み込めませんでした。ファイルの権限を確認してください。');
  }
}

async function main() {
  if (process.argv.length === 3 && process.argv[2] === 'failures') {
    console.log(await refreshFailures());
    return;
  }
  const { command, flags, limit } = options();
  const configPath = fs.realpathSync(flags.config);
  const config = configuration(configPath);
  const profileIds = [...new Set(flags.profile ?? Object.keys(config.accountProfiles))];
  for (const id of profileIds) {
    if (!Object.hasOwn(config.accountProfiles, id)) throw Error(`プロフィール ${id} が設定されていません。`);
  }
  const profileScope = config.profiles ? profileIds.slice().sort() : [];
  const { list, selected, history } = selectPages(flags, limit, config.baseline, profileScope);
  if (command === 'plan' || selected.length === 0) {
    console.log(JSON.stringify({ profiles: profileIds, selected, history }, null, 2));
    return;
  }
  const hasScriptLogin = profileIds.some((id) =>
    Object.keys(sides).some((system) => config.accountProfiles[id][system].mode === 'script'));
  if (hasScriptLogin) loadCredentialFile();
  const { chromium } = require('playwright');
  fs.mkdirSync(output('runs'), { recursive: true });
  const startedAt = new Date().toISOString();
  const dir = fs.mkdtempSync(output('runs', startedAt.replace(/[:.]/g, '-') + '-'));
  const record = {
    startedAt, list, configPath, baseline: config.baseline, databaseMode: config.databaseMode, profileScope, profiles: profileIds,
    replay: { video: Boolean(flags.video), html: Boolean(flags.html), allowWrite: Boolean(flags['allow-write']) },
    pages: [],
  };
  const browser = await chromium.launch();
  let ownsLock = false;
  let completed = false;
  try {
    if (flags['allow-write'] && config.databaseMode === 'shared-isolated') {
      lockSharedWrites(dir);
      ownsLock = true;
    }
    for (const page of selected) {
      const result = await executePage(browser, config, flags, dir, page, profileIds);
      result.completedAt = new Date().toISOString();
      if (result.status !== 'equal' || result.incomplete) result.failureId = refreshFailures.failureIdFor(record, page);
      record.pages.push(result);
      reportPath(dir, record);
      const status = reportPath.labels[result.status];
      const pending = result.incomplete ? '（未完了項目あり）' : '';
      const failure = result.failureId ? ` · 未合格 ID ${result.failureId}` : '';
      console.log(`${page.id}: ${status}${pending}${failure}`);
      if (result.interrupted) break;
    }
    completed = !record.pages.some((page) => page.interrupted);
  } finally {
    if (ownsLock && completed) fs.unlinkSync(sharedLock);
    await browser.close();
  }
  console.log(path.join(dir, 'テスト結果.md'));
  if (!flags['defer-failures']) await refreshFailures();
  if (record.pages.some((page) => page.status !== 'equal')) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`実行を完了できませんでした。\n詳細: ${error.message}`);
  process.exitCode = 2;
});
