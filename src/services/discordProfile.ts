export interface DiscordApiProfile {
  id: string;
  username: string;
  global_name?: string | null;
  avatar: string | null;
}

export interface DiscordIdentity {
  id: string;
  displayName: string;
  avatarUrl: string | null;
}

export interface SupabaseDiscordUserShape {
  app_metadata?: {
    provider?: string;
    providers?: unknown;
  } | null;
  identities?: { provider?: string }[] | null;
}

/** Do not mistake KitaWatch's anonymous guest sessions for linked Discord accounts. */
export function hasDiscordProvider(user: SupabaseDiscordUserShape): boolean {
  const providers = user.app_metadata?.providers;
  return (
    user.app_metadata?.provider === 'discord' ||
    (Array.isArray(providers) && providers.includes('discord')) ||
    Boolean(user.identities?.some((identity) => identity.provider === 'discord'))
  );
}

/** Build the CDN URL from Discord's current avatar hash, including animated avatars. */
export function discordAvatarUrl(
  profile: Pick<DiscordApiProfile, 'id' | 'avatar'>,
): string | null {
  if (!profile.avatar) return null;
  const extension = profile.avatar.startsWith('a_') ? 'gif' : 'png';
  return `https://cdn.discordapp.com/avatars/${profile.id}/${profile.avatar}.${extension}?size=128`;
}

/** Map the live Discord profile while keeping the Supabase identity as the app account id. */
export function discordIdentityFromApiProfile(
  profile: DiscordApiProfile,
  supabaseUserId: string,
  fallbackDisplayName = 'Discord user',
): DiscordIdentity {
  return {
    id: supabaseUserId,
    displayName: profile.global_name?.trim() || profile.username?.trim() || fallbackDisplayName,
    avatarUrl: discordAvatarUrl(profile),
  };
}
