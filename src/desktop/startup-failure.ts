export type StartupFailureKind = 'platform' | 'macos' | 'chip' | 'native-module' | 'shared-texture' | 'renderer-crashed';
export type StartupFailure = { kind: StartupFailureKind; title: string; detail: string };
export const formatStartupFailure = (f: StartupFailure) => `${f.title}\n\n${f.detail}`;
const reason = (err: unknown) => (err instanceof Error ? err.message || err.name : String(err));
export const nativeModuleFailure = (err: unknown): StartupFailure => ({
  kind: 'native-module',
  title: "Droid Office's display module didn't load",
  detail: `The native Metal presenter that draws the office could not be loaded, and the app has no other way to draw. Reinstall the latest Droid Office from github.com/nikships/droid-office/releases. If it keeps failing, report this message.\n\n${reason(err)}`,
});
export const sharedTextureFailure = (why: unknown): StartupFailure => ({
  kind: 'shared-texture',
  title: "Droid Office couldn't get frames from the GPU",
  detail: `Electron did not hand over a shared GPU texture of the office page, and the app has no other way to draw. Quit and open Droid Office again. If it keeps failing, report this message.\n\n${reason(why)}`,
});
export const rendererCrashFailure = (reasons: unknown): StartupFailure => ({
  kind: 'renderer-crashed',
  title: 'The office window crashed',
  detail: `The page that draws the office stopped twice in a minute. Reload it to try again, or quit and open Droid Office again. If it keeps happening, report this message.\n\n${reason(reasons)}`,
});
