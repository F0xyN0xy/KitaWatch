import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { ANILIST_REDIRECT_URI } from '@/services/platform';

export interface Viewer {
  id: number;
  name: string;
  avatar?: string;
}

export const DEFAULT_REDIRECT = ANILIST_REDIRECT_URI;
/** Pin flow: register this on anilist.co, paste the shown token in Settings. */
export const PIN_REDIRECT = 'https://anilist.co/api/v2/oauth/pin';

interface AuthState {
  /** Must EXACTLY match the AniList client's registered redirect URL,
   *  derived from VITE_APP_URL (both sides of the flow). */
  anilistRedirect: string;
  accessToken: string | null;
  viewer: Viewer | null;
  setAnilistRedirect: (url: string) => void;
  setSession: (token: string, viewer: Viewer) => void;
  clear: () => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      anilistRedirect: DEFAULT_REDIRECT,
      accessToken: null,
      viewer: null,
      setAnilistRedirect: (anilistRedirect) => set({ anilistRedirect }),
      setSession: (accessToken, viewer) => set({ accessToken, viewer }),
      clear: () => set({ accessToken: null, viewer: null }),
    }),
    { name: 'kitawatch-auth' },
  ),
);
