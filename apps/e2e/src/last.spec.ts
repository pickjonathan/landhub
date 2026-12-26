import { expect, Hub, signIn, test, unique } from './hub';

// Ends every session of one person, so it runs after everything else.
test('signing out everywhere ends the other browsers, and stops what was running', async ({ browser, baseURL }) => {
  const [here, there] = await Promise.all([browser.newContext({ baseURL }), browser.newContext({ baseURL })]);
  await signIn(await here.newPage(), 'lea');
  await signIn(await there.newPage(), 'lea');
  const lea = new Hub(there.request);
  const run = await lea.start('invoice', unique('wait 20 seconds'));
  await lea.until(run.id, 'working');
  await new Hub(here.request).call('POST', '/auth/logout', { everywhere: true });
  expect((await there.request.get('/v1/me')).status()).toBe(401);
  // A fresh browser: in the old ones Keycloak still knows Lea, and wouldn't ask for the password.
  const later = await browser.newContext({ baseURL });
  await signIn(await later.newPage(), 'lea');
  await new Hub(later.request).until(run.id, 'cancelled');
});
