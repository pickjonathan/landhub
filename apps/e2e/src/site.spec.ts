import { expect, keycloak, sent, stateOf, test, unique } from './hub';

test.describe('signed out', () => {
  test('the site lists the hub’s agents, and an unknown company is told so', async ({ page }) => {
    await page.goto('/');
    for (const name of ['Slack sender', 'Research brief', 'Invoice check', 'Incident triage', 'Code review']) await expect(page.getByRole('heading', { name, exact: true }).first()).toBeVisible();
    await page.goto('/login');
    await page.getByLabel(/email/i).fill('kim@elsewhere.example');
    await page.getByRole('button', { name: /continue|sign in|next/i }).click();
    await expect(page.getByText(/isn’t set up for this hub/)).toBeVisible();
  });

  test('signs in with the work account, and out again', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel(/email/i).fill('lea@contoso.example');
    await page.getByRole('button', { name: /continue|sign in|next/i }).click();
    await keycloak(page, 'lea');
    await page.waitForURL(/\/welcome/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Lea');
    await page.goto('/signout');
    await page.getByRole('button', { name: /sign out/i }).first().click();
    await expect.poll(async () => (await page.request.get('/v1/me')).status()).toBe(401);
  });

  test('a sign-in started elsewhere can’t be finished here', async ({ page, browser, baseURL }) => {
    const other = await (await browser.newContext({ baseURL })).newPage();
    await other.goto('/auth/login?email=lea@contoso.example&return=/health');
    const stolen = other.waitForRequest((r) => r.url().includes('/auth/callback'));
    await other.route('**/auth/callback**', (r) => r.abort());
    await keycloak(other, 'lea').catch(() => undefined);
    await page.goto((await stolen).url());
    await expect(page).toHaveURL(/\/login\?error=expired/);
    expect((await page.request.get('/v1/me')).status()).toBe(401);
  });
});

test.describe('as Mira', () => {
  test.use({ storageState: stateOf('mira') });

  test('gives an agent a job, approves it on the page, and sees it done', async ({ page, mira }) => {
    await mira.connect('slack', 'mira');
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const words = unique('Shipped');
    const run = await mira.start('slack', `Tell #launch ${words}`);
    await page.goto(`/activity/${run.id}`);
    await expect(page.getByText(words).first()).toBeVisible();
    await page.getByRole('button', { name: /allow|approve|yes|post it/i }).first().click();
    await mira.until(run.id, 'completed');
    await expect(page.getByText('Done').first()).toBeVisible();
    expect((await sent()).filter((s) => s.text === words)).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  test('uses the console', async ({ page }) => {
    await page.goto('/#console');
    const text = unique('Are INV-1 and INV-2 duplicates?');
    const consoleSection = page.locator('#console');
    await consoleSection.getByLabel('Agent', { exact: true }).selectOption('invoice');
    await consoleSection.getByLabel('The job').fill(text);
    await consoleSection.getByRole('button', { name: 'Run it' }).click();
    await expect(consoleSection.getByText(/I read your message/).first()).toBeVisible();
  });
});
