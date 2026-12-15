import { test } from 'node:test';
import assert from 'node:assert/strict';
import { includeEmptyStatusLists, movedMediaIds, type AniListList } from '../src/services/anilistSync.ts';

test('AniList import includes empty default status groups for reconciliation', () => {
  const remote: AniListList[] = [
    { name: 'Watching', status: 'CURRENT', entries: [] },
    { name: 'Completed', status: 'COMPLETED', entries: [] },
  ];

  const result = includeEmptyStatusLists(remote);
  assert.deepEqual(
    result.map((list) => list.status).sort(),
    ['COMPLETED', 'CURRENT', 'DROPPED', 'PAUSED', 'PLANNING', 'REPEATING'],
  );
  assert.equal(result.filter((list) => list.status === 'CURRENT').length, 1);
});

test('AniList import preserves custom lists while adding missing status groups', () => {
  const custom: AniListList = { name: 'My favourites', status: null, entries: [] };
  const result = includeEmptyStatusLists([custom]);

  assert.equal(result[0], custom);
  assert.equal(result.some((list) => list.name === 'My favourites'), true);
  assert.equal(result.filter((list) => list.status === 'CURRENT').length, 1);
});

test('detects anime moved from one default status group to another', () => {
  const watching: AniListList = {
    name: 'Watching',
    status: 'CURRENT',
    entries: [{ mediaId: 101, status: 'CURRENT', progress: 12, score: 0, updatedAt: 1, media: null }],
  };
  const completed: AniListList = {
    name: 'Completed',
    status: 'COMPLETED',
    entries: [{ mediaId: 101, status: 'COMPLETED', progress: 12, score: 0, updatedAt: 2, media: null }],
  };

  assert.deepEqual(movedMediaIds(watching, [watching, completed]), [101]);
  assert.deepEqual(movedMediaIds(completed, [watching, completed]), [101]);
  assert.deepEqual(movedMediaIds({ name: 'Custom', status: null, entries: [] }, [watching, completed]), []);
});
