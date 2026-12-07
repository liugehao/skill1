// Copy to playwright/specs/<page-id>.spec.js and replace with observed selectors and fixtures.
module.exports = {
  // Include every in-scope feature and explicitly document unresolved coverage.
  coverage: [
    { feature: '顧客番号で検索する', cases: ['by-code'] },
    { feature: '検索結果が0件の場合', pending: '両システムで該当しないテストデータの確定待ち' },
  ],
  cases: [
    {
      id: 'by-code',
      title: 'テスト用顧客を検索し、結果を確認する',
      impact: '列名と結果行を使って対象顧客を特定する業務に影響します。',
      preconditions: '両システムに QA-001 が存在し、同等の権限で検索できる',
      steps: ['顧客検索画面を開く', 'QA-001 を入力する', '検索する', '列名と結果行を確認する'],
      async run({ page, url, checkpoint, system }) {
        await page.goto(url);
        await page.getByRole('heading', { name: '顧客検索', exact: true }).waitFor();
        await page.getByLabel(system === 'old_e1' ? '顧客番号' : '顧客コード').fill('QA-001');
        await page.getByRole('button', { name: '検索', exact: true }).click();
        const table = page.getByRole('table', { name: '検索結果' });
        await table.getByRole('cell', { name: 'QA-001', exact: true }).waitFor();
        await checkpoint('検索結果');
        const rows = [];
        for (const row of await table.getByRole('row').all()) {
          const cells = await row.getByRole('cell').allInnerTexts();
          if (cells.length) rows.push(cells);
        }
        return {
          '列見出し': await table.getByRole('columnheader').allInnerTexts(),
          '検索結果行': rows,
        };
      },
    },
  ],
};
