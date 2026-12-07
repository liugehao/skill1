// Copy to playwright/login.js and adapt selectors to the actual login screens.
module.exports = async ({ page, system, baseURL, username, password }) => {
  const legacy = system === 'old_e1';
  await page.goto(new URL(legacy ? 'login' : 'sign-in', baseURL).href);
  await page.getByLabel(legacy ? '用户 ID' : '用户名', { exact: true }).fill(username);
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('navigation', { name: '主菜单' }).waitFor();
};
