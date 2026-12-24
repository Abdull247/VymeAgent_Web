import type { VymeSettings, VymeConfig } from '@shared/types';

export const THEME_PRESETS: { id: VymeSettings['themePreset']; label: string; swatches: string[] }[] = [
  { id: 'charcoal', label: 'Charcoal', swatches: ['#151515', '#1a1a1a', '#3b3b3a', '#9b9992'] },
  { id: 'coffee', label: 'Coffee', swatches: ['#16120f', '#1f1a16', '#42382f', '#a39584'] },
  { id: 'graphite', label: 'Graphite', swatches: ['#101114', '#181a1f', '#343842', '#8c93a3'] },
  { id: 'forest', label: 'Forest', swatches: ['#0e1411', '#15201a', '#2f4036', '#87998b'] },
  { id: 'default', label: 'Midnight', swatches: ['#121317', '#191b21', '#333744', '#9094a3'] },
];

export const THEME_MODE_LABELS: Record<VymeSettings['theme'], string> = {
  auto: 'Auto',
  dark: 'Dark',
  light: 'Light',
};

export function presetLabel(id: string | undefined): string {
  return THEME_PRESETS.find((p) => p.id === id)?.label || 'Charcoal';
}

export function applyTheme(settings: Pick<VymeSettings, 'theme' | 'themePreset'> | null | undefined): void {
  const root = document.documentElement;
  const preset = settings?.themePreset || 'charcoal';
  const mode = settings?.theme || 'auto';
  const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true;
  const resolved = mode === 'auto' ? (prefersDark ? 'dark' : 'light') : mode;
  root.dataset.theme = preset;
  root.dataset.mode = resolved;
  root.style.colorScheme = resolved;
}

export function watchSystemTheme(onChange: () => void): () => void {
  const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
  if (!mq) return () => {};
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}

export function applyThemeFromConfig(config: VymeConfig | null | undefined): void {
  applyTheme(config?.settings);
}

export interface TerminalThemeDef {
  label: string;
  background: string;
  foreground: string;
  cursor: string;
  selectionBackground: string;
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed: string;
  brightGreen: string;
  brightYellow: string;
  brightBlue: string;
  brightMagenta: string;
  brightCyan: string;
  brightWhite: string;
}

export const TERMINAL_THEMES: Record<string, TerminalThemeDef> = {
  termius_dark: {
    label: 'Termius Dark',
    background: '#16191d',
    foreground: '#e6e8ec',
    cursor: '#e6e8ec',
    selectionBackground: 'rgba(106,171,241,0.3)',
    black: '#16191d',
    red: '#f07178',
    green: '#7fd88f',
    yellow: '#ffcb6b',
    blue: '#6aabf1',
    magenta: '#c792ea',
    cyan: '#89ddff',
    white: '#d6d9df',
    brightBlack: '#5c6370',
    brightRed: '#ff8b92',
    brightGreen: '#9be8a7',
    brightYellow: '#ffe082',
    brightBlue: '#8fc1f7',
    brightMagenta: '#dbb0f5',
    brightCyan: '#a8e8ff',
    brightWhite: '#ffffff',
  },
  vyme: {
    label: 'Vyme Dark',
    background: '#151515',
    foreground: '#f5f5f3',
    cursor: '#f5f5f3',
    selectionBackground: 'rgba(106,171,241,0.35)',
    black: '#151515',
    red: '#f87171',
    green: '#4ade80',
    yellow: '#fbbf24',
    blue: '#6aabf1',
    magenta: '#d8b4fe',
    cyan: '#67e8f9',
    white: '#e7e5df',
    brightBlack: '#6f6d67',
    brightRed: '#fca5a5',
    brightGreen: '#86efac',
    brightYellow: '#fde68a',
    brightBlue: '#93c5fd',
    brightMagenta: '#e9d5ff',
    brightCyan: '#a5f3fc',
    brightWhite: '#ffffff',
  },
  monokai: {
    label: 'Monokai',
    background: '#272822',
    foreground: '#f8f8f2',
    cursor: '#f8f8f2',
    selectionBackground: 'rgba(73,72,62,0.9)',
    black: '#272822',
    red: '#f92672',
    green: '#a6e22e',
    yellow: '#f4bf75',
    blue: '#66d9ef',
    magenta: '#ae81ff',
    cyan: '#a1efe4',
    white: '#f8f8f2',
    brightBlack: '#75715e',
    brightRed: '#f92672',
    brightGreen: '#a6e22e',
    brightYellow: '#f4bf75',
    brightBlue: '#66d9ef',
    brightMagenta: '#ae81ff',
    brightCyan: '#a1efe4',
    brightWhite: '#f9f8f5',
  },
  dracula: {
    label: 'Dracula',
    background: '#282a36',
    foreground: '#f8f8f2',
    cursor: '#f8f8f2',
    selectionBackground: 'rgba(68,71,90,0.9)',
    black: '#21222c',
    red: '#ff5555',
    green: '#50fa7b',
    yellow: '#f1fa8c',
    blue: '#bd93f9',
    magenta: '#ff79c6',
    cyan: '#8be9fd',
    white: '#f8f8f2',
    brightBlack: '#6272a4',
    brightRed: '#ff6e6e',
    brightGreen: '#69ff94',
    brightYellow: '#ffffa5',
    brightBlue: '#d6acff',
    brightMagenta: '#ff92df',
    brightCyan: '#a4ffff',
    brightWhite: '#ffffff',
  },
  solarized_light: {
    label: 'Solarized Light',
    background: '#fdf6e3',
    foreground: '#657b83',
    cursor: '#586e75',
    selectionBackground: 'rgba(147,161,161,0.35)',
    black: '#073642',
    red: '#dc322f',
    green: '#859900',
    yellow: '#b58900',
    blue: '#268bd2',
    magenta: '#d33682',
    cyan: '#2aa198',
    white: '#eee8d5',
    brightBlack: '#586e75',
    brightRed: '#cb4b16',
    brightGreen: '#93a1a1',
    brightYellow: '#839496',
    brightBlue: '#657b83',
    brightMagenta: '#6c71c4',
    brightCyan: '#93a1a1',
    brightWhite: '#fdf6e3',
  },
};

export function terminalThemeLabel(id: string | undefined): string {
  return TERMINAL_THEMES[id || 'termius_dark']?.label || 'Termius Dark';
}

export const MONACO_THEME_NAME = 'vyme-dark';
export const MONACO_LIGHT_THEME_NAME = 'vyme-light';
