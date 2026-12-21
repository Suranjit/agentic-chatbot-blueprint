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

test('investigates a sample ticket with tool steps and a cited runbook', async ({ page }) => {
  await signIn(page, 'alice');
  // A new chat offers the agents; the support desk is the default.
  await expect(page.getByRole('tab', { name: /Kubernetes support desk/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page
    .getByTestId('tickets')
    .getByRole('button', { name: /SUP-1001/ })
    .click();

  const answer = page.getByTestId('answer').last();
  await expect(answer.getByTestId('tool-step').first()).toContainText('get ticket');
  await expect(answer.getByTestId('tool-step').last()).toContainText('search runbooks', {
    timeout: 30_000,
  });
  // Text arrives progressively, before the turn completes.
  await expect(answer).toHaveAttribute('data-status', 'running');
  await expect(answer).toContainText('Root cause');
  await expect(answer).toHaveAttribute('data-status', 'completed', { timeout: 30_000 });
  await expect(answer).toContainText('OOMKilled');
  await expect(answer.getByTestId('sources')).toContainText('KubePodCrashLooping runbook');

  // Clicking the citation opens the runbook excerpt, with a link to the full runbook.
  const source = answer.getByTestId('source').first();
  await expect(source).not.toHaveAttribute('open', '');
  await answer.getByRole('button', { name: /^Source 1:/ }).click();
  await expect(source).toHaveAttribute('open', '');
  await expect(source).toContainText('kubernetes tries to restart it');
  await expect(source.getByRole('link', { name: /full runbook/ })).toHaveAttribute(
    'href',
    'https://runbooks.prometheus-operator.dev/runbooks/kubernetes/kubepodcrashlooping/',
  );
});

test('a reload in the middle of an answer resumes the stream', async ({ page }) => {
  await signIn(page, 'alice');
  await page.getByRole('button', { name: '+ New chat' }).click();
  await page.getByLabel('Message').fill('Please investigate ticket SUP-1004.');
  await page.getByRole('button', { name: 'Send' }).click();
  const answer = page.getByTestId('answer').last();
  await expect(answer).toContainText('Root cause', { timeout: 30_000 });

  await page.reload();
  const resumed = page.getByTestId('answer').last();
  await expect(resumed).toHaveAttribute('data-status', 'completed', { timeout: 30_000 });
  await expect(resumed).toContainText('Customer update');
  await expect(resumed.getByTestId('sources')).toContainText('KubeContainerWaiting runbook');
});

test("another tenant's user does not see the conversation", async ({ page }) => {
  await signIn(page, 'bob');
  await expect(page.locator('aside').getByRole('listitem')).toHaveCount(0);
});
