import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useAnimeStore } from '../src/stores/animeStore.ts';

test('reconcileListContents removes status-moved entries and preserves local-only entries', () => {
  useAnimeStore.setState({ customLists: [] });
  const listId = useAnimeStore.getState().createList('Watching');
  useAnimeStore.getState().upsertToList(listId, { id: 101, title: 'Moved to Completed' });
  useAnimeStore.getState().upsertToList(listId, { id: 202, title: 'Still Watching' });
  useAnimeStore.getState().upsertToList(listId, { id: 404, title: 'Local-only entry' });

  useAnimeStore.getState().reconcileListContents(
    listId,
    [
      { id: 202, title: 'Still Watching (updated)' },
      { id: 303, title: 'Newly Watching' },
    ],
    [101],
  );

  const list = useAnimeStore.getState().customLists.find((entry) => entry.id === listId);
  assert.deepEqual(
    list?.anime.map((anime) => [anime.id, anime.title]),
    [
      [202, 'Still Watching (updated)'],
      [303, 'Newly Watching'],
      [404, 'Local-only entry'],
    ],
  );

  useAnimeStore.setState({ customLists: [] });
});
