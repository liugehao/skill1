'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');

const root = __dirname;

async function authenticate(browser, side, system, options, profileId) {
  if (side.auth.mode === 'none') return {};
  if (side.auth.mode === 'state') return path.resolve(root, side.auth.path);
  const username = process.env[side.auth.usernameEnv ?? `${system.toUpperCase()}_USERNAME`];
  const password = process.env[side.auth.passwordEnv ?? `${system.toUpperCase()}_PASSWORD`];
  if (!username || !password) throw Error('ログイン用の環境変数が設定されていません。');
  const login = require(path.resolve(root, side.auth.path));
  const context = await browser.newContext(options);
  try {
    context.setDefaultTimeout(10000);
    const page = await context.newPage();
    await login({ page, system, profileId, baseURL: side.baseURL, username, password });
    return await context.storageState({ indexedDB: true });
  } catch {
    throw Error('自動ログインに失敗しました。ログイン画面とログインスクリプトを確認してください。');
  } finally {
    await context.close();
  }
}

async function guardReadOnly(context, side, blocked) {
  const origin = new URL(side.baseURL).origin;
  const allowed = new Set(side.readOnlyPostPaths ?? []);
  await context.routeWebSocket('**/*', (socket) => {
    blocked.push('WebSocket');
    socket.close();
  });
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return route.continue();
    if (method === 'POST' && url.origin === origin && allowed.has(url.pathname)) {
      const response = await route.fetch({ maxRedirects: 0 });
      if (response.status() < 300 || response.status() >= 400) return route.fulfill({ response });
    }
    blocked.push(`${method} ${url.pathname}`);
    await route.abort('blockedbyclient');
  });
}

function isObservation(value) {
  return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0 &&
    isDeepStrictEqual(value, JSON.parse(JSON.stringify(value)));
}

module.exports = async function executeCase(browser, config, side, system, url, dir, pageId, item, { video, html, profileId }, fixture) {
  const result = { images: [] };
  const relative = profileId === 'default' ? path.join(pageId, item.id, system) :
    path.join(pageId, item.id, profileId, system);
  const destination = path.join(dir, relative);
  fs.mkdirSync(destination, { recursive: true });
  const options = {
    serviceWorkers: 'block',
    viewport: { width: 1280, height: 800 },
    locale: config.locale,
    timezoneId: config.timezoneId,
  };
  let args;
  const sessions = new Map();
  const blocked = [];
  const openSession = async (id) => {
    const auth = item.workflow ? config.accountProfiles[id][system] : side.auth;
    const storageState = await authenticate(browser, { ...side, auth }, system, options, id);
    const context = await browser.newContext({
      ...options,
      storageState: auth.mode === 'none' ? undefined : storageState,
      recordVideo: video ? { dir: destination } : undefined,
    });
    const session = { context };
    sessions.set(id, session);
    context.setDefaultTimeout(10000);
    if (!item.writes) await guardReadOnly(context, side, blocked);
    session.page = await context.newPage();
    session.video = session.page.video();
  };
  const caseArgs = (id, stage) => {
    const { page } = sessions.get(id);
    const checkpoint = async (label, masks = []) => {
      const name = stage ? `${stage.id}-checkpoint` : 'checkpoint';
      const file = path.join(relative, `${name}-${result.images.length + 1}.png`);
      await page.screenshot({ path: path.join(dir, file), fullPage: true, mask: masks, timeout: 5000 });
      const evidence = { label, file, stage: stage?.id, profile: stage ? id : undefined };
      result.images.push(evidence);
      if (html && masks.length === 0) {
        const htmlFile = file.replace(/\.png$/, '.html.txt');
        fs.writeFileSync(path.join(dir, htmlFile), await page.content(), { mode: 0o600 });
        evidence.html = htmlFile;
      }
    };
    return { page, url, baseURL: side.baseURL, system, profileId: id, checkpoint, fixtureKey: fixture?.fixtureKey };
  };
  try {
    for (const id of new Set(item.workflow?.map((stage) => stage.profile) ?? [profileId])) {
      try {
        await openSession(id);
      } catch (error) {
        result.reason = `${id} のセッションを開始できませんでした。認証設定を確認してください。`;
        result.diagnostic = error.message;
        return result;
      }
    }
    args = caseArgs(profileId);
    if (fixture?.verifyBaseline) {
      const baseline = await item.prepare(args);
      if (!isObservation(baseline)) throw Error('prepare の戻り値に比較可能な初期状態を指定してください。');
      result.baseline = JSON.parse(JSON.stringify(baseline));
      if (system === 'new_e1' && !isDeepStrictEqual(result.baseline, fixture.expectedBaseline)) {
        result.reason = '旧システムと新システムの初期状態が一致しないため、新システムの書き込みを実行しませんでした。';
      }
    }
    if (!result.reason) {
      let checks;
      if (item.workflow) {
        result.stages = [];
        const observations = [];
        for (const stage of item.workflow) {
          const stageResult = { id: stage.id, profile: stage.profile, status: 'blocked' };
          result.stages.push(stageResult);
          try {
            const values = await stage.run(caseArgs(stage.profile, stage));
            if (!isObservation(values)) throw Error('工程の確認結果には空でない JSON オブジェクトが必要です。');
            if (!video && !result.images.some((image) => image.stage === stage.id)) {
              throw Error('工程の画面キャプチャーがありません。');
            }
            stageResult.status = 'completed';
            stageResult.checks = values;
            observations.push([stage.id, values]);
          } catch (error) {
            result.reason = `工程「${stage.title}」（${stage.profile}）を完了できませんでした。`;
            throw error;
          }
        }
        checks = Object.fromEntries(observations);
      } else {
        checks = await item.run(args);
      }
      if (!isObservation(checks)) throw Error('ケースの戻り値に比較可能な JSON オブジェクトを指定してください。');
      if (!result.images.length && !video) throw Error('画面キャプチャーがありません。');
      result.checks = checks;
    }
  } catch (error) {
    result.reason ??= 'ブラウザー操作またはテストの確認処理に失敗しました。';
    result.diagnostic = error.message;
  } finally {
    const addReason = (message) => {
      result.reason = [result.reason, message].filter(Boolean).join(' ');
    };
    if (item.writes && args) {
      try {
        await item.cleanup(args);
        if (fixture?.verifyBaseline) {
          result.resetVerified = (await item.verifyReset(args)) === true;
          if (!result.resetVerified) throw Error('verifyReset が true を返しませんでした。');
        }
      } catch (error) {
        result.cleanupFailed = true;
        addReason('テストデータの復元を確認できませんでした。');
        result.resetDiagnostic = error.message;
      }
    }
    if (blocked.length) {
      addReason('参照テストで許可されていない通信を検知しました。');
      result.blockedRequests = [...new Set(blocked)];
    }
    for (const [id, session] of sessions) {
      try {
        await session.context.close();
        if (session.video) {
          const file = path.relative(dir, await session.video.path());
          if (item.workflow) (result.videos ??= []).push({ profile: id, file });
          else result.video = file;
        }
      } catch (error) {
        addReason(`${id} の証跡の保存に失敗しました。`);
        result.evidenceDiagnostic = error.message;
      }
    }
    if (video && !result.video && !result.videos?.length && !result.images.length && !result.reason) {
      addReason('録画または画面キャプチャーがありません。');
    }
  }
  return result;
};
