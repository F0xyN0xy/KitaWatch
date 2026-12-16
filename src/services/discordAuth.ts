import type { Session, User } from '@supabase/supabase-js';
import { isSupabaseConfigured, supabase } from '@/lib/supabase';
import { parseDiscordAuthCallback } from '@/services/discordAuthUrl';
import { getOAuthRedirectUri, openExternalUrl } from '@/services/platform';
import {
  discordAvatarUrl,
  discordIdentityFromApiProfile,
  hasDiscordProvider,
  type DiscordApiProfile,
  type DiscordIdentity,
} from '@/services/discordProfile';

export type { DiscordIdentity } from '@/services/discordProfile';

const DISCORD_PROVIDER_TOKEN_KEY = 'kitawatch-discord-provider-token';

function readStoredDiscordProviderToken(): string | null {
  try {
    return localStorage.getItem(DISCORD_PROVIDER_TOKEN_KEY);
  } catch {
    return null;
  }
}

function storeDiscordProviderToken(token: string | null | undefined): void {
  try {
    if (token) localStorage.setItem(DISCORD_PROVIDER_TOKEN_KEY, token);
    else localStorage.removeItem(DISCORD_PROVIDER_TOKEN_KEY);
  } catch {
    // Profile display can still fall back to Supabase's cached user metadata.
  }
}

export function discordIdentityFromUser(user: User): DiscordIdentity | null {
  if (!hasDiscordProvider(user)) return null;
  const discordIdentity = user.identities?.find((identity) => identity.provider === 'discord');
  const metadata = {
    ...(discordIdentity?.identity_data ?? {}),
    ...(user.user_metadata ?? {}),
  };
  const displayName =
    metadata.global_name ||
    metadata.full_name ||
    metadata.name ||
    metadata.preferred_username ||
    'Discord user';
  const discordId =
    typeof metadata.provider_id === 'string'
      ? metadata.provider_id
      : typeof metadata.sub === 'string'
        ? metadata.sub
        : discordIdentity?.id ?? null;
  const avatarHash = typeof metadata.avatar === 'string' ? metadata.avatar : null;
  const hashAvatarUrl =
    discordId && avatarHash ? discordAvatarUrl({ id: discordId, avatar: avatarHash }) : null;

  return {
    id: user.id,
    displayName: String(displayName),
    avatarUrl:
      typeof metadata.avatar_url === 'string' && metadata.avatar_url
        ? metadata.avatar_url
        : typeof metadata.picture === 'string' && metadata.picture
          ? metadata.picture
          : hashAvatarUrl,
  };
}

function requireSupabase() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured. Check the VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY values in your local .env file.');
  }
  return supabase;
}

export async function startDiscordOAuth(): Promise<void> {
  const client = requireSupabase();
  const { data, error } = await client.auth.signInWithOAuth({
    provider: 'discord',
    options: {
      redirectTo: getOAuthRedirectUri('discord'),
      scopes: 'identify',
      skipBrowserRedirect: true,
    },
  });

  if (error) throw error;
  if (!data.url) throw new Error('Supabase did not return a Discord authorization URL.');
  await openExternalUrl(data.url, 'same-tab');
}

export async function completeDiscordOAuth(rawUrl: string): Promise<boolean> {
  const callback = parseDiscordAuthCallback(rawUrl);
  if (!callback) return false;

  const client = requireSupabase();
  const { data, error } = await client.auth.exchangeCodeForSession(callback.code);
  if (error) throw error;
  // Supabase documents provider tokens as callback data that apps should
  // persist separately when they need later calls to the identity provider.
  storeDiscordProviderToken(data.session?.provider_token);
  return true;
}

export async function getDiscordIdentity(
  session?: Session | null,
): Promise<DiscordIdentity | null> {
  const client = requireSupabase();
  let activeSession = session;
  if (activeSession === undefined) {
    const { data, error } = await client.auth.getSession();
    if (error) {
      if (/session|auth session missing/i.test(error.message)) return null;
      throw error;
    }
    activeSession = data.session;
  }
  if (!activeSession) return null;

  const cachedIdentity = discordIdentityFromUser(activeSession.user);
  if (!cachedIdentity) return null;
  const providerToken = activeSession.provider_token || readStoredDiscordProviderToken();
  if (!providerToken) return cachedIdentity;

  // Supabase's user metadata is a snapshot from the last OAuth sign-in.
  // Ask Discord for the live profile so avatar changes are reflected without
  // requiring the user to disconnect and reconnect their account.
  try {
    const response = await fetch('https://discord.com/api/v10/users/@me', {
      headers: { Authorization: `Bearer ${providerToken}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return cachedIdentity;
    const profile = (await response.json()) as DiscordApiProfile;
    if (!profile.id || !profile.username) return cachedIdentity;
    return discordIdentityFromApiProfile(profile, cachedIdentity.id, cachedIdentity.displayName);
  } catch {
    // A missing/expired provider token or a temporary network issue should
    // not make an otherwise valid connected account disappear.
    return cachedIdentity;
  }
}

export async function disconnectDiscord(): Promise<void> {
  const client = requireSupabase();
  const { error } = await client.auth.signOut();
  if (error) throw error;
  storeDiscordProviderToken(null);
}
