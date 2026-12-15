import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  discordAvatarUrl,
  discordIdentityFromApiProfile,
  hasDiscordProvider,
} from '../src/services/discordProfile.ts';

test('builds a PNG CDN URL for a static Discord avatar', () => {
  assert.equal(
    discordAvatarUrl({ id: '123456789', avatar: 'avatar-hash' }),
    'https://cdn.discordapp.com/avatars/123456789/avatar-hash.png?size=128',
  );
});

test('builds a GIF CDN URL for an animated Discord avatar', () => {
  assert.equal(
    discordAvatarUrl({ id: '123456789', avatar: 'a_animated-hash' }),
    'https://cdn.discordapp.com/avatars/123456789/a_animated-hash.gif?size=128',
  );
});

test('returns no avatar URL when Discord reports no custom avatar', () => {
  assert.equal(discordAvatarUrl({ id: '123456789', avatar: null }), null);
});

test('maps the live Discord profile without replacing the Supabase account id', () => {
  assert.deepEqual(
    discordIdentityFromApiProfile(
      { id: '123456789', username: 'fox', global_name: 'Foxy', avatar: null },
      'supabase-user-id',
    ),
    { id: 'supabase-user-id', displayName: 'Foxy', avatarUrl: null },
  );
});

test('does not treat an anonymous Supabase session as a Discord account', () => {
  assert.equal(hasDiscordProvider({ app_metadata: { provider: 'anonymous', providers: ['anonymous'] } }), false);
});

test('recognizes Discord when it is one of the linked Supabase providers', () => {
  assert.equal(hasDiscordProvider({ app_metadata: { provider: 'email', providers: ['email', 'discord'] } }), true);
  assert.equal(hasDiscordProvider({ identities: [{ provider: 'discord' }] }), true);
});
