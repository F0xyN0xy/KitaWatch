import ReactDOM from 'react-dom/client';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { setNativePlaybackProxyBaseUrl } from '@/services/nativePlaybackProxy';
import { startDeploymentUpdateChecks } from '@/services/deploymentUpdates';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import OAuthCallbackHandler from '@/components/auth/OAuthCallbackHandler';
import './styles/globals.css';

if (import.meta.env.DEV && typeof performance !== 'undefined') {
  performance.mark('kitawatch:frontend-entry');
  const navigationStart = performance.getEntriesByType('navigation')[0]?.startTime ?? 0;
  console.debug(
    `[kitawatch][startup-timing] frontend entry reached in ${(performance.now() - navigationStart).toFixed(1)}ms`,
  );
  performance.mark('kitawatch:react-root-render-start');
}

async function bootstrap(): Promise<void> {
  // Tauri setup starts the native proxy before creating the window. Resolve its
  // local URL before React mounts so provider requests never race the
  // native endpoint and accidentally fall back to localhost:8001.
  if (isTauri()) {
    try {
      const baseUrl = await invoke<string>('native_playback_proxy_url');
      if (baseUrl) setNativePlaybackProxyBaseUrl(baseUrl);
    } catch (error) {
      console.warn('[kitawatch][native-proxy] Native proxy URL unavailable.', {
        errorType: error instanceof Error ? error.name : typeof error,
      });
    }
  }

  ReactDOM.createRoot(document.getElementById('root')!).render(
    <BrowserRouter>
      <OAuthCallbackHandler />
      <App />
    </BrowserRouter>,
  );

  if (!isTauri()) startDeploymentUpdateChecks();

  if (import.meta.env.DEV && typeof performance !== 'undefined') {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const navigationStart = performance.getEntriesByType('navigation')[0]?.startTime ?? 0;
        console.debug(
          `[kitawatch][startup-timing] first render frame reached in ${(performance.now() - navigationStart).toFixed(1)}ms`,
        );
      });
    });
  }
}

void bootstrap();
