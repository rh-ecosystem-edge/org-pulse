import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fixtureModule from '../../../../tests/helpers/autofix-snapshot.js';

const { createAutofixSnapshotFixture, blockedIssue } = fixtureModule;

describe('AutoFix file-backed snapshot freshness', () => {
  let fixture;
  let handler;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-12T12:00:00Z'));
    fixture = createAutofixSnapshotFixture();
    const route = fixture.router.stack.find(layer => layer.route?.path === '/autofix-data');
    handler = route.route.stack.at(-1).handle;
  });

  afterEach(() => {
    fixture.cleanup();
    vi.useRealTimers();
  });

  function read(projectId = 'osac') {
    const res = { json: vi.fn() };
    handler({ query: { projectId, timeWindow: 'week' } }, res);
    return res.json.mock.calls[0][0];
  }

  it('serves a replaced snapshot on the next request without restarting or Jira credentials', () => {
    fixture.publish({ fetchedAt: '2026-10-10T11:15:45Z', issues: [] });
    expect(read()).toMatchObject({ fetchedAt: '2026-10-10T11:15:45Z', issues: [] });

    fixture.publish({
      fetchedAt: '2026-10-12T08:04:04Z',
      issues: [
        blockedIssue('2026-01-01', '2026-10-08T18:36:00Z'),
        { ...blockedIssue('2026-01-01', '2026-08-01'), key: 'TEST-102' }
      ]
    });
    expect(read()).toMatchObject({
      fetchedAt: '2026-10-12T08:04:04Z',
      metrics: { windowTotal: 1, autofixTotal: 1, autofixStates: { blocked: 1 } },
      issues: [
        { key: 'TEST-101', created: '2026-01-01', updated: '2026-10-08T18:36:00Z', pipelineState: 'autofix-blocked' },
        { key: 'TEST-102' }
      ]
    });
    expect(read().trendData.at(-1)).toMatchObject({ total: 1, blocked: 1 });
  });

  it('returns the existing empty state when a previously loaded snapshot is removed', () => {
    fixture.publish({ fetchedAt: '2026-10-12T08:04:04Z', issues: [blockedIssue('2026-10-08T18:36:00Z')] });
    expect(read().issues).toHaveLength(1);
    fixture.remove();
    expect(read()).toMatchObject({ fetchedAt: null, issues: [], metrics: { windowTotal: 0 } });
  });

  it('uses Updated for summary and trend counts from a project-qualified publication', () => {
    const projectId = 'test-project';
    const issues = [
      blockedIssue('2026-01-01', '2026-10-08T18:36:00Z'),
      {
        ...blockedIssue('2026-10-08T18:36:00Z'),
        key: 'TEST-102',
        updated: undefined,
        labels: ['jira-autofix-review'],
        pipelineState: 'autofix-review'
      }
    ];
    fixture.publishProject({
      schemaVersion: 1,
      projectId,
      artifactKey: 'sources/autofix/issues.json',
      generatedAt: '2026-10-12T08:04:04Z',
      state: 'supported',
      freshness: 'fresh',
      data: { projectId, issues }
    });

    const payload = read(projectId);
    expect(payload).toMatchObject({
      projectId,
      metrics: { windowTotal: 1, totalIssues: 2, autofixStates: { blocked: 1, review: 0 } }
    });
    expect(payload.issues.map(issue => issue.key)).toEqual(['TEST-101', 'TEST-102']);
    expect(payload.trendData.at(-1)).toMatchObject({ total: 1, blocked: 1 });
  });

  it('reports a successful no-change collection independently of the snapshot timestamp', () => {
    fixture.publish({ fetchedAt: '2026-10-10T11:15:45Z', issues: [] });
    read();
    const collectionStatus = { schemaVersion: 1, status: 'success', lastSuccessfulRunAt: '2026-10-12T08:04:04Z', contentChanged: false };
    const syncStatus = { schemaVersion: 1, revision: 'b'.repeat(40), lastSuccessfulSyncAt: '2026-10-12T08:12:00Z' };
    fixture.publishStatus(collectionStatus, syncStatus);
    expect(read()).toMatchObject({ fetchedAt: '2026-10-10T11:15:45Z', collectionStatus, syncStatus });
  });
});
