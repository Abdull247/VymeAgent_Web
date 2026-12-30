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
