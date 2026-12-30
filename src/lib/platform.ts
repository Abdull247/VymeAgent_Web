import { isNativeApp } from './servers';

/** Open a URL in the system browser (Android Custom Tab) or the current tab on the web. */
export async function openExternalUrl(url: string): Promise<void> {
  if (isNativeApp()) {
    const { Browser } = await import('@capacitor/browser');
    await Browser.open({ url });
    return;
  }
  window.location.assign(url);
}

/** Match the Android status/navigation bar icon color to the current theme. */
export async function syncSystemBars(mode: 'light' | 'dark'): Promise<void> {
  if (!isNativeApp()) return;
  try {
    const { SystemBars, SystemBarsStyle } = await import('@capacitor/core');
    await SystemBars.setStyle({ style: mode === 'light' ? SystemBarsStyle.Light : SystemBarsStyle.Dark });
  } catch {
    /* plugin not available */
  }
}
