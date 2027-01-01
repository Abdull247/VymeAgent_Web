import { isAndroidApp, isDesktopApp } from './servers';

/** Open a URL in the system browser (desktop, Android Custom Tab) or the current tab on the web. */
export async function openExternalUrl(url: string): Promise<void> {
  if (isDesktopApp()) {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(url);
    return;
  }
  if (isAndroidApp()) {
    const { Browser } = await import('@capacitor/browser');
    await Browser.open({ url });
    return;
  }
  window.location.assign(url);
}

/** Match the Android status/navigation bar icon color to the current theme. */
export async function syncSystemBars(mode: 'light' | 'dark'): Promise<void> {
  if (!isAndroidApp()) return;
  try {
    const { SystemBars, SystemBarsStyle } = await import('@capacitor/core');
    await SystemBars.setStyle({ style: mode === 'light' ? SystemBarsStyle.Light : SystemBarsStyle.Dark });
  } catch {
    /* plugin not available */
  }
}
