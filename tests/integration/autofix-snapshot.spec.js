const { test, expect } = require('@playwright/test');
const { once } = require('node:events');
const { createAutofixSnapshotFixture, blockedIssue } = require('../helpers/autofix-snapshot');

test('AutoFix reports newly updated issues from a replaced snapshot @ai-impact', async ({ page }) => {
  const fixture = createAutofixSnapshotFixture();
  const server = fixture.app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const apiUrl = `http://127.0.0.1:${server.address().port}/api/modules/ai-impact/autofix-data`;
    const now = Date.now();
    const previousFetchedAt = new Date(now - 2 * 86400000).toISOString();
    const currentFetchedAt = new Date(now - 3600000).toISOString();
    const lastSuccessfulRunAt = new Date(now).toISOString();
    fixture.publish({ fetchedAt: previousFetchedAt, issues: [] });

    // Forward to the real module route backed by temporary JSON files. This is
    // not a canned API response: both requests use the same registered backend.
    await page.route('**/api/modules/ai-impact/autofix-data**', async route => {
      const query = new URL(route.request().url()).search;
      const response = await route.fetch({ url: apiUrl + query });
      await route.fulfill({ response });
    });
    await page.goto('/#/ai-impact/autofix?projectId=osac');
    await page.locator('select').filter({ has: page.locator('option[value="week"]') }).selectOption('week');
    await expect(page.getByRole('row').filter({ hasText: 'TEST-101' })).toHaveCount(0);

    const oldCreation = new Date(now - 120 * 86400000).toISOString();
    fixture.publish({
      fetchedAt: currentFetchedAt,
      issues: [
        blockedIssue(oldCreation, new Date(now - 4 * 86400000).toISOString()),
        { ...blockedIssue(oldCreation, new Date(now - 40 * 86400000).toISOString()), key: 'TEST-102' }
      ]
    });
    fixture.publishStatus({ schemaVersion: 1, status: 'success', lastSuccessfulRunAt, contentChanged: false },
      { schemaVersion: 1, revision: 'b'.repeat(40), lastSuccessfulSyncAt: lastSuccessfulRunAt });
    const responsePromise = page.waitForResponse(response => response.url().includes('/api/modules/ai-impact/autofix-data'));
    await page.reload();
    const payload = await (await responsePromise).json();
    expect(payload.fetchedAt).toBe(currentFetchedAt);
    expect(payload.issues.map(issue => issue.key)).toEqual(['TEST-101', 'TEST-102']);
    await page.locator('select').filter({ has: page.locator('option[value="week"]') }).selectOption('week');
    const row = page.getByRole('row').filter({ hasText: 'TEST-101' });
    await expect(row).toBeVisible();
    await expect(row).toContainText('AI Blocked');
    await expect(page.getByRole('row').filter({ hasText: 'TEST-102' })).toHaveCount(0);
    await expect(page.getByText(/Last collection.*No issue changes/)).toBeVisible();
    const weekResponse = await page.request.get(apiUrl + '?projectId=osac&timeWindow=week');
    const weekPayload = await weekResponse.json();
    expect(weekPayload.metrics).toMatchObject({ windowTotal: 1, autofixStates: { blocked: 1 } });
    expect(weekPayload.trendData.at(-1)).toMatchObject({ total: 1, blocked: 1 });

    const lastSuccessfulSyncAt = new Date(now + 60000).toISOString();
    fixture.publishStatus(null, { schemaVersion: 1, revision: 'c'.repeat(40), lastSuccessfulSyncAt });
    const syncOnlyResponse = page.waitForResponse(response => response.url().includes('/api/modules/ai-impact/autofix-data'));
    await page.reload();
    const syncOnlyPayload = await (await syncOnlyResponse).json();
    expect(syncOnlyPayload.collectionStatus).toBeNull();
    expect(syncOnlyPayload.syncStatus.lastSuccessfulSyncAt).toBe(lastSuccessfulSyncAt);
    await expect(page.getByText(/Last data sync/)).toBeVisible();
    await expect(page.getByText(/Last collection/)).toHaveCount(0);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    fixture.cleanup();
  }
});
