// Copy to playwright/specs/<page-id>.spec.js.
// Wire the fixture hooks to the project's approved isolated test-data helper.
const fixtures = require('../fixtures/approval');

const inbox = {
  old_e1: 'legacy/approvals',
  new_e1: 'workflow/inbox',
};

module.exports = {
  coverage: [{ feature: '申請から承認までの状態遷移', cases: ['submit-and-approve'] }],
  cases: [{
    id: 'submit-and-approve',
    title: '申請者が登録し、承認者が処理する',
    preconditions: '申請者と承認者が別のアカウントであり、対象の申請番号が未使用である',
    impact: '承認待ちの申請の処理と申請者への結果表示に影響する。',
    steps: ['申請者がテスト申請を送信する', '承認者が同じ申請を承認する', '申請者が結果を再表示する'],
    writes: true,
    prepare: fixtures.prepare,
    cleanup: fixtures.cleanup,
    verifyReset: fixtures.verifyReset,
    workflow: [
      {
        id: 'submit',
        profile: 'submitter',
        title: '申請を送信する',
        async run({ page, url, fixtureKey, checkpoint }) {
          await page.goto(url);
          await page.getByLabel('申請番号', { exact: true }).fill(fixtureKey);
          await page.getByRole('button', { name: '申請する', exact: true }).click();
          const status = page.getByRole('status');
          await status.waitFor();
          await checkpoint('申請送信後');
          return { '申請結果': await status.innerText() };
        },
      },
      {
        id: 'approve',
        profile: 'approver',
        title: '承認者が申請を承認する',
        async run({ page, baseURL, system, fixtureKey, checkpoint }) {
          await page.goto(new URL(inbox[system], baseURL).href);
          await page.getByRole('link', { name: fixtureKey, exact: true }).click();
          await page.getByRole('button', { name: '承認する', exact: true }).click();
          const status = page.getByRole('status');
          await status.waitFor();
          await checkpoint('承認後');
          return { '承認結果': await status.innerText() };
        },
      },
      {
        id: 'confirm',
        profile: 'submitter',
        title: '申請者が最新の状態を確認する',
        async run({ page, fixtureKey, checkpoint }) {
          await page.reload();
          await page.getByText(fixtureKey, { exact: true }).waitFor();
          const status = page.getByRole('status');
          await status.waitFor();
          await checkpoint('状態再表示');
          return { '申請状態': await status.innerText() };
        },
      },
    ],
  }],
};
