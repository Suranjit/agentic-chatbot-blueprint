import { expect, test, type Page } from '@playwright/test';
import { readDemoUsers } from '../src/seed.js';

async function signIn(page: Page, name: 'alice' | 'bob') {
  const u = (await readDemoUsers()).find((x) => x.username === name)!;
  await page.goto('/');
  await page.getByLabel('Username').fill(u.username);
  await page.getByLabel('Password').fill(u.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('whoami')).toContainText(`${u.username} · ${u.tenant}`);
}

test('answers a handbook question with a tool step and a cited source', async ({ page }) => {
  await signIn(page, 'alice');
  await page.getByLabel('Message').fill('Can I carry over unused leave?');
  await page.getByRole('button', { name: 'Send' }).click();

  const answer = page.getByTestId('answer').last();
  await expect(answer.getByTestId('tool-step')).toContainText('search handbook');
  // Text arrives progressively, before the turn completes.
  await expect(answer).toHaveAttribute('data-status', 'running');
  await expect(answer).toContainText('According to');
  await expect(answer).toHaveAttribute('data-status', 'completed', { timeout: 30_000 });
  await expect(answer).toContainText('five days');
  await expect(answer.getByTestId('sources')).toContainText('Carrying over unused leave');

  // Clicking the citation opens the source and shows the handbook text it came from.
  const source = answer.getByTestId('source').first();
  await expect(source).not.toHaveAttribute('open', '');
  await answer.getByRole('button', { name: /^Source 1:/ }).click();
  await expect(source).toHaveAttribute('open', '');
  await expect(source).toContainText('Carried-over days must be used by 31 March');
});

test('a reload in the middle of an answer resumes the stream', async ({ page }) => {
  await signIn(page, 'alice');
  await page.getByRole('button', { name: '+ New chat' }).click();
  await page.getByLabel('Message').fill('Can I carry over unused leave?');
  await page.getByRole('button', { name: 'Send' }).click();
  const answer = page.getByTestId('answer').last();
  await expect(answer).toContainText('According to');

  await page.reload();
  const resumed = page.getByTestId('answer').last();
  await expect(resumed).toHaveAttribute('data-status', 'completed', { timeout: 30_000 });
  await expect(resumed).toContainText('must be used by 31 March');
  await expect(resumed.getByTestId('sources')).toContainText('Carrying over unused leave');
});

test("another tenant's user does not see the conversation", async ({ page }) => {
  await signIn(page, 'bob');
  await expect(page.getByRole('listitem')).toHaveCount(0);
});
