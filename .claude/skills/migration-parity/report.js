'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { suiteRoot, output } = require('./paths');

const labels = { equal: '✅ 一致（今回の確認範囲）', different: '❌ 差異あり', blocked: '⚠️ 未完了・判定保留' };
const databaseLabels = {
  unknown: '未確認',
  'shared-operational': '共有業務DB（参照）',
  'shared-isolated': '隔離された共有テストDB',
  'separate-isolated': '個別の隔離テストDB',
};
const linkFrom = (dir, file) => path.relative(dir, file).split(path.sep).join('/');
const cell = (value) => String(value).replace(/[\r\n]+/g, ' ').replaceAll('|', '\\|');

function evidence(side) {
  const links = (side?.images ?? []).flatMap(({ label, file, html, profile }) => {
    const caption = profile ? `${profile}：${label}` : label;
    const links = [`[${caption}](${file})`];
    if (html) links.push(`[${caption}の HTML ソース](${html})`);
    return links;
  });
  if (side?.video) links.push(`[録画](${side.video})`);
  for (const { profile, file } of side?.videos ?? []) links.push(`[${profile}の録画](${file})`);
  return links.join(' · ') || 'なし';
}

function appendSide(report, item, system, heading) {
  const side = item[system];
  report.push('', `###### ${heading}`, '', `- 証跡 ${evidence(side)}`,
    `- 未完了の理由 ${side?.reason ? cell(side.reason) : side ? '該当なし' : '未実施'}`,
    `- テストデータの復元 ${side?.resetVerified === true ? '確認済み' :
      side?.cleanupFailed ? '復元未確認' : '該当なし'}`);
  for (const stage of item.workflow ?? []) {
    const status = side?.stages?.find((entry) => entry.id === stage.id)?.status;
    const label = { completed: '実行済み', blocked: '中断' }[status] ?? '未実施';
    report.push(`- ${stage.title}（${stage.profile}） ${label}`);
  }
  report.push('', '初期状態', '');
  if (side?.baseline) {
    report.push('```json', JSON.stringify(side.baseline, null, 2), '```');
  } else {
    report.push(!side || side.reason ? '未確認' : '該当なし');
  }
  report.push('', '観測値', '');
  if (side?.checks) {
    report.push('```json', JSON.stringify(side.checks, null, 2), '```');
  } else {
    report.push('未確認');
  }
}

function appendCase(report, item) {
  report.push('', `##### ${item.id} — ${item.title}`, '',
    `- 判定 ${labels[item.status]}`, `- 前提条件 ${item.preconditions}`,
    `- 利用者プロファイル ${item.profile ? `${item.profileTitle}（${item.profile}）` :
      (item.workflow ?? []).map((stage) => `${stage.profileTitle}（${stage.profile}）`).join(' → ') || '該当なし'}`,
    `- テストデータ識別子 ${item.fixtureKey ?? '該当なし'}`,
    `- 業務影響 ${item.impact ?? (item.status === 'equal' ? '該当なし' : '未確認')}`,
    `- 未完了の理由 ${item.reason ?? (item.status === 'blocked' ? '各システムの実行結果を参照' : '該当なし')}`);
  if (item.workflow) {
    report.push('', '工程と担当', '');
    item.workflow.forEach((stage, index) => {
      report.push(`${index + 1}. ${stage.title} — ${stage.profileTitle}（${stage.profile}）`);
    });
  }
  report.push('', '再現手順', '');
  item.steps.forEach((step, index) => report.push(`${index + 1}. ${step}`));
  const old = item.old_e1?.checks;
  const latest = item.new_e1?.checks;
  let changes = item.status === 'equal' ? '該当なし' : '未確認';
  if (item.status === 'different') {
    const keys = [...new Set([...Object.keys(old), ...Object.keys(latest)])];
    changes = keys.filter((key) => !isDeepStrictEqual(old[key], latest[key])).join('、');
  }
  report.push('', `差異項目 ${changes}`);
  appendSide(report, item, 'old_e1', '旧システム（期待結果の根拠）');
  appendSide(report, item, 'new_e1', '新システム（実際の結果）');
}

module.exports = function report(dir, run) {
  const startedAt = run.startedAt ? new Intl.DateTimeFormat('ja-JP', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23', timeZone: 'Asia/Tokyo',
  }).format(new Date(run.startedAt)) + ' JST' : '未確認';
  const count = (status) => run.pages.filter((page) => page.status === status).length;
  const report = ['# テスト結果 — 新旧システムの画面比較', '', '## 実行情報', '',
    '| 項目 | 内容 |', '| --- | --- |',
    '| 報告様式 | 1 |',
    `| 実行 ID | ${cell(path.basename(dir))} |`,
    `| 開始日時 | ${startedAt} |`,
    `| テスト基準 | ${cell(run.baseline)} |`,
    `| データベース | ${databaseLabels[run.databaseMode]} |`,
    `| 対象プロフィール | ${cell(run.profiles.join('、'))} |`,
    '', `[未合格画面一覧](${linkFrom(dir, output('failures', 'failures.json'))})`, '',
    '## 判定サマリー', '',
    `対象 ${run.pages.length} 件 · 一致 ${count('equal')} 件 · 差異あり ${count('different')} 件 · 判定保留 ${count('blocked')} 件`, '',
    '| 画面 | 画面 ID | 判定 | 未合格 ID |', '| --- | --- | --- | --- |'];
  for (const { page, status, incomplete, failureId } of run.pages) {
    report.push(`| ${cell(page.title)} | ${page.id} | ${labels[status]}${incomplete ? '（未完了項目あり）' : ''} | ${failureId ?? '該当なし'} |`);
  }
  report.push('', '## 画面別結果');
  for (const { page, spec, coverage, reason, cases, failureId } of run.pages) {
    report.push('', `### ${page.id} — ${page.title}`, '', '#### 画面情報', '',
      `- old_e1 画面パス \`${page.old}\``, `- new_e1 画面パス \`${page.new}\``,
      `- 未合格 ID ${failureId ? `\`${failureId}\`` : '該当なし'}`,
      `- 再実行用スクリプト ${spec ? `[${spec}](${linkFrom(dir, path.join(suiteRoot, spec))})` : '未確認'}`,
      `- 中断・保留の理由 ${reason ?? '該当なし'}`,
      '', '#### 対象機能', '', '| 機能 | テストケースまたは未確認の理由 |', '| --- | --- |');
    if (!coverage?.length) report.push('| 未確認 | 対象機能を取得できませんでした |');
    for (const item of coverage ?? []) {
      report.push(`| ${cell(item.feature)} | ${cell(item.pending ?? (item.excluded ? '選択したプロフィールの対象外' : item.cases.join('、')))} |`);
    }
    report.push('', '#### ケース別結果');
    if (!cases.length) report.push('', '未実施');
    for (const item of cases) appendCase(report, item);
  }
  fs.writeFileSync(path.join(dir, 'テスト結果.md'), report.join('\n') + '\n');
  const temp = path.join(dir, 'results.tmp');
  fs.writeFileSync(temp, JSON.stringify(run, null, 2) + '\n');
  fs.renameSync(temp, path.join(dir, 'results.json'));
};

module.exports.labels = labels;
