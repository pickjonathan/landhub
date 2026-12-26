import { expect, test as setup } from '@playwright/test';
import { PEOPLE, signIn, stateOf } from './hub';

for (const who of Object.keys(PEOPLE) as (keyof typeof PEOPLE)[])
  setup(`${who} signs in through Dex and Keycloak`, async ({ page }) => {
    await signIn(page, who);
    const me = await (await page.request.get('/v1/me')).json();
    expect(me).toMatchObject({ email: PEOPLE[who].email, org: { id: PEOPLE[who].org }, builder: PEOPLE[who].builder });
    await page.context().storageState({ path: stateOf(who) });
  });
