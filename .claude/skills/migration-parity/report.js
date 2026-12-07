'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');

const labels = { equal: '✅ 一致（今回の確認範囲）', different: '❌ 差異あり', blocked: '⚠️ 未完了・判定保留' };
const databaseLabels = {
  unknown: '未確認',
  'shared-operational': '共有業務DB（参照）',
  'shared-isolated': '隔離された共有テストDB',
  'separate-isolated': '個別の隔離テストDB',
};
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

module.exports = function report(dir, run) {
  const report = ['# 新旧システムの画面比較', '', `テスト基準 ${run.baseline}`, '',
    `データベース ${databaseLabels[run.databaseMode]}`, '',
    `対象プロフィール ${run.profiles.join('、')}`, '',
    '[未合格画面一覧](../../failures/failures.json)', '',
    '| 画面 | 画面 ID | 判定 | 未合格 ID |', '| --- | --- | --- | --- |'];
  for (const { page, status, incomplete, failureId } of run.pages) {
    report.push(`| ${cell(page.title)} | ${page.id} | ${labels[status]}${incomplete ? '（未完了項目あり）' : ''} | ${failureId ?? '—'} |`);
  }
  for (const { page, spec, coverage, reason, cases, failureId } of run.pages) {
    report.push('', `## ${page.title}（${page.id}）`, '',
      `- old_e1 画面パス \`${page.old}\``, `- new_e1 画面パス \`${page.new}\``);
    if (failureId) report.push(`- 未合格 ID \`${failureId}\``);
    if (spec) report.push(`- 再実行用スクリプト [${spec}](../../../${spec})`);
    if (reason) report.push(`- 中断・保留の理由 ${reason}`);
    if (coverage) {
      report.push('', '| 機能 | テストケースまたは未確認の理由 |', '| --- | --- |');
      for (const item of coverage) {
        report.push(`| ${cell(item.feature)} | ${cell(item.pending ?? (item.excluded ? '選択したプロフィールの対象外' : item.cases.join('、')))} |`);
      }
    }
    for (const item of cases) {
      report.push('', `### ${item.title} · ${labels[item.status]}`, '', `前提条件 ${item.preconditions}`, '');
      if (item.profile) report.push(`利用者プロファイル ${item.profileTitle}（${item.profile}）`, '');
      if (item.workflow) {
        report.push('工程と担当', '');
        item.workflow.forEach((stage, index) => {
          report.push(`${index + 1}. ${stage.title} — ${stage.profileTitle}（${stage.profile}）`);
        });
        report.push('');
      }
      if (item.fixtureKey) report.push(`テストデータ識別子 ${item.fixtureKey}`, '');
      if (item.impact) report.push(`影響 ${item.impact}`, '');
      item.steps.forEach((step, index) => report.push(`${index + 1}. ${step}`));
      if (item.reason) report.push('', item.reason);
      const old = item.old_e1?.checks;
      const latest = item.new_e1?.checks;
      if (item.status === 'different') {
        const keys = [...new Set([...Object.keys(old), ...Object.keys(latest)])];
        const changed = keys.filter((key) => !isDeepStrictEqual(old[key], latest[key]));
        report.push('', `差異項目 ${changed.join('、')}`);
      }
      for (const [system, role] of [['old_e1', '旧システム／期待結果の根拠'], ['new_e1', '新システム／実際の結果']]) {
        const side = item[system];
        report.push('', `- ${system}（${role}） ${evidence(side)}`);
        if (side?.resetVerified === true) report.push('  - テストデータの復元を確認済み');
        if (item.workflow && side) {
          for (const stage of item.workflow) {
            const status = side.stages?.find((entry) => entry.id === stage.id)?.status;
            const label = { completed: '実行済み', blocked: '中断' }[status] ?? '未実行';
            report.push(`  - ${stage.title}（${stage.profile}） ${label}`);
          }
        }
        if (side?.reason) report.push(`  - 未完了の理由 ${side.reason.replace(/[\r\n]+/g, ' ')}`);
        if (side?.baseline) report.push('', '初期状態', '', '```json', JSON.stringify(side.baseline, null, 2), '```');
        if (side?.checks) report.push('', '```json', JSON.stringify(side.checks, null, 2), '```');
      }
    }
  }
  fs.writeFileSync(path.join(dir, 'テスト結果.md'), report.join('\n') + '\n');
  const temp = path.join(dir, 'results.tmp');
  fs.writeFileSync(temp, JSON.stringify(run, null, 2) + '\n');
  fs.renameSync(temp, path.join(dir, 'results.json'));
};

module.exports.labels = labels;
