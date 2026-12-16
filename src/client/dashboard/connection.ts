import { BROWSER_KEY, DASHBOARD_FLOOR_KEY, browserCredential, forgetBrowserCredential, saveBrowserCredential, type BrowserCredential } from '../browser-session';
import {
  clearGuestOrigin,
  forgetGuestToken,
  guestAbilities,
  guestCloseOutcome,
  guestHelloOutcome,
  guestMayFetch,
  guestOriginMarked,
  guestRefusalFinal,
  guestTokenAtBoot,
  hashWithoutGuestToken,
  markGuestOrigin,
  mayBeGuestOrigin,
  OWNER_ABILITIES,
  parseGuestSession,
  tokenlessGuestHello,
  type CompanionAbilities,
} from '../dashboard-guest';
import { guestFloorIds, guestTokenFromHash, guestWsProtocols, type GuestSession, type GuestUnavailableReason } from '../../shared/guest-links';
import { DashboardLink, parseDashboardLink } from '../dashboard-link';
import { Net } from '../net';
import { bindFactory } from '../factory';
import { loadProfile, store } from '../state';
import { guestFetch, setBrowserAuth, setGuestAuth, withToken } from '../token';
import { closeAllModals, toast } from '../ui/dom';
import { startCompanionTheme } from '../ui/companion-theme';
import { read } from './storage';
const guestTab = () => {
  try {
    return sessionStorage;
  } catch {
    return undefined;
  }
};
export type Gate = 'connecting' | 'unreachable' | 'access' | 'revoked' | 'off' | 'ended';
export function createDashboardConnection(paint: () => void, scopeChanged: () => void, followLink: () => void, pane: () => string) {
  const guestToken = guestTokenAtBoot(location.hash, guestTab());
  if (guestToken) {
    history.replaceState(null, '', `${location.pathname}${hashWithoutGuestToken(location.hash)}`);
    window.fetch = guestFetch(
      () => location.href,
      window.fetch.bind(window),
      (pathname) => guestMayFetch(pathname, abilities.work),
    );
  }
  let guestOrigin = !guestToken && guestOriginMarked(guestTab());
  startCompanionTheme(Boolean(guestToken || guestOrigin));
  let session: GuestSession | undefined;
  let abilities: CompanionAbilities = OWNER_ABILITIES;
  let guestReason: GuestUnavailableReason = 'unavailable';
  let guestWaitUntil = 0;
  let credential = (() => {
    if (guestToken) return undefined;
    try {
      return browserCredential(localStorage);
    } catch {
      return undefined;
    }
  })();
  let bootstrap = guestToken ? '' : (new URLSearchParams(location.search).get('t') ?? '');
  const navigation = new DashboardLink(guestToken ? undefined : parseDashboardLink(location.hash));
  const arrivedWithLink = !!bootstrap;
  if (location.search || navigation.pending) history.replaceState(null, '', location.pathname);
  const auth = () => (guestToken ? setGuestAuth(guestToken) : setBrowserAuth(credential?.token ?? '', credential ? '' : bootstrap));
  auth();
  let gate: Gate = 'connecting';
  const status = { authorized: false, fresh: false, switching: false, floor: '', officeName: 'Droid Office', notice: '' };
  let version = '';
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  const net = new Net(
    () => ({ ...store.profile, name: guestToken ? 'Guest' : loadProfile()?.name || 'Owner' }),
    () => null,
    {
      client: 'dashboard',
      pane,
      device: () => credential?.token ?? '',
      floor: () => {
        const remembered = store.floor ?? read(DASHBOARD_FLOOR_KEY);
        if (guestToken && session && session.scope !== 'office') {
          const allowed = guestFloorIds(session);
          return (remembered && allowed.includes(remembered) ? remembered : allowed[0]) ?? null;
        }
        return remembered || null;
      },
      ...(guestToken
        ? {
            protocols: () => guestWsProtocols(guestToken),
            closed: (code: number, reason: string) => {
              const outcome = guestCloseOutcome(code, reason);
              return outcome.kind === 'reconnect' ? false : (guestEnded(outcome.reason), true);
            },
          }
        : {}),
      authorize: async (signal) => {
        if (guestToken) return guestHello(signal);
        if (guestOrigin) {
          const heardHere = await tokenlessProbe(signal);
          if (heardHere === 'offline') {
            if (!status.authorized) void ((gate = 'unreachable'), paint());
            throw new Error('Office unavailable');
          }
          if (heardHere !== 'other') return (heardGuest = heardHere), false;
          void ((guestOrigin = false), clearGuestOrigin(guestTab()));
        }
        let response: Response;
        try {
          response = await fetch(withToken('/api/mobile/hello?client=dashboard'), { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
        } catch (error) {
          if (!signal.aborted && !status.authorized) void ((gate = 'unreachable'), paint());
          throw error;
        }
        if (response.status === 401 || response.status === 403) return (heard = await refusal(response)), false;
        if (mayBeGuestOrigin(response.status)) {
          const heardHere = await tokenlessProbe(signal);
          if (heardHere !== 'offline' && heardHere !== 'other') return (guestOrigin = true), markGuestOrigin(guestTab()), (heardGuest = heardHere), false;
        }
        if (!response.ok) throw new Error('Office unavailable');
        const hello = (await response.json()) as { office?: { name: string; version: string } };
        if (signal.aborted) throw new Error('Access check cancelled');
        status.officeName = hello.office?.name ?? 'Droid Office';
        const next = hello.office?.version ?? '';
        if (version && version !== next) status.notice = 'The office was updated. Reload this page if something looks out of place.';
        return (version = next), (status.authorized = true), true;
      },
      unauthorized: () => {
        if (guestToken || guestOrigin) {
          const why = heardGuest;
          return (heardGuest = undefined), why ? guestEnded(why) : ((status.authorized = false), (status.fresh = false), clearTimeout(retryTimer), (retryTimer = setTimeout(() => void net.connect(), 5_000)), paint());
        }
        void ((status.authorized = false), (status.fresh = false), (bootstrap = ''), auth(), closeAllModals());
        const why = heard;
        heard = undefined;
        if (why) locked(why);
        // The socket was closed on us (unpaired, or the companion turned off): ask the office which.
        else
          void fetch(withToken('/api/mobile/hello?client=dashboard'), { cache: 'no-store', credentials: 'same-origin' })
            .then((res) => (res.ok ? net.connect() : refusal(res).then(locked)))
            .catch(() => locked('unreachable'));
      },
    },
  );
  bindFactory(net);
  let heard: Gate | undefined;
  let heardGuest: GuestUnavailableReason | undefined;
  async function guestHello(signal: AbortSignal): Promise<boolean> {
    const unreachable = (why: string) => {
      if (!status.authorized) void ((gate = 'unreachable'), paint());
      return new Error(why);
    };
    if (Date.now() < guestWaitUntil) throw unreachable('Waiting before asking again');
    let response: Response;
    try {
      response = await fetch('/api/guest/hello', { cache: 'no-store', credentials: 'omit', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
    } catch {
      if (signal.aborted) throw new Error('Access check cancelled');
      throw unreachable('Office unavailable');
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (signal.aborted) throw new Error('Access check cancelled');
    const outcome = guestHelloOutcome(response.status, body, response.headers.get('retry-after'));
    if (outcome.kind === 'refused') return (heardGuest = outcome.reason), false;
    if (outcome.kind === 'throttled') guestWaitUntil = Date.now() + outcome.retryMs;
    if (outcome.kind !== 'ok') throw unreachable('Office unavailable');
    return adoptSession(outcome.session), (status.authorized = true), true;
  }
  async function tokenlessProbe(signal: AbortSignal): Promise<GuestUnavailableReason | 'offline' | 'other'> {
    let response: Response;
    try {
      response = await fetch('/api/guest/hello', { cache: 'no-store', credentials: 'omit', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
    } catch {
      if (signal.aborted) throw new Error('Access check cancelled');
      return 'offline';
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (signal.aborted) throw new Error('Access check cancelled');
    return tokenlessGuestHello(response.status, body);
  }
  function adoptSession(next: GuestSession) {
    const changedScope = JSON.stringify(next) !== JSON.stringify(session);
    void ((session = next), (abilities = guestAbilities(next)));
    if (changedScope) scopeChanged();
  }
  function guestEnded(reason: GuestUnavailableReason) {
    void ((guestReason = reason), (gate = 'ended'), (status.authorized = false), (status.fresh = false), clearTimeout(retryTimer));
    if (guestRefusalFinal(reason)) forgetGuestToken(guestTab());
    void (markGuestOrigin(guestTab()), closeAllModals(), net.close(), paint());
  }
  async function refusal(response: Response): Promise<Gate> {
    const body = (await response.json().catch(() => ({}))) as { companionOff?: boolean };
    return body.companionOff ? 'off' : credential ? 'revoked' : 'access';
  }
  function locked(why: Gate) {
    void ((gate = why), clearTimeout(retryTimer));
    if (gate === 'off' || gate === 'unreachable') retryTimer = setTimeout(() => void net.connect(), gate === 'off' ? 3_000 : 10_000);
    paint();
  }
  function live() {
    return status.authorized && net.up && status.fresh && !status.switching;
  }
  window.addEventListener('hashchange', () => {
    if (guestTokenFromHash(location.hash)) {
      void (guestTokenAtBoot(location.hash, guestTab()), history.replaceState(null, '', `${location.pathname}${hashWithoutGuestToken(location.hash)}`), location.reload());
      return;
    }
    if (guestToken) return;
    const next = parseDashboardLink(location.hash);
    if (!next) return;
    void (navigation.set(next), history.replaceState(null, '', location.pathname), followLink());
  });
  window.addEventListener('storage', (event) => {
    if (event.key !== BROWSER_KEY || guestToken) return;
    void (net.close(), closeAllModals());
    try {
      credential = browserCredential(localStorage);
    } catch {
      credential = undefined;
    }
    void ((bootstrap = ''), auth(), (status.authorized = false), (status.fresh = false), (gate = credential ? 'connecting' : 'access'), toast('This browser’s access changed in another tab.', 'info'));
    if (credential) void net.connect();
    paint();
  });
  void (window.addEventListener('online', () => {
    if (status.authorized) void net.connect();
    paint();
  }),
  window.addEventListener('offline', () => void (net.close(), paint())));
  void (window.addEventListener('pagehide', () => net.close()),
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) void net.connect();
  }));
  return {
    net,
    status,
    navigation,
    arrivedWithLink,
    guestToken,
    live,
    get gate() {
      return gate;
    },
    get session() {
      return session;
    },
    get abilities() {
      return abilities;
    },
    get guestOrigin() {
      return guestOrigin;
    },
    get guestReason() {
      return guestReason;
    },
    get credential() {
      return credential;
    },
    retry(resetThrottle = false) {
      gate = 'connecting';
      if (resetThrottle) guestWaitUntil = 0;
      void (paint(), void net.connect());
    },
    adoptWelcome(value: unknown) {
      if (!guestToken) return;
      const next = parseGuestSession(value);
      if (next) adoptSession(next);
    },
    forgetAccess(text: string) {
      let removed = false;
      try {
        removed = forgetBrowserCredential(localStorage);
      } catch {
        /* blocked */
      }
      void ((credential = undefined), (bootstrap = ''), auth(), net.close(), (status.authorized = false), (gate = 'access'), closeAllModals());
      void (toast(removed ? text : 'Access closed, but this browser’s storage could not be cleared. Remove this site’s data before opening it again.', removed ? 'info' : 'warn'), paint());
    },
    keepAccess(body: BrowserCredential) {
      credential = body;
      let persisted: boolean;
      try {
        persisted = saveBrowserCredential(localStorage, body);
      } catch {
        persisted = false;
      }
      return (bootstrap = ''), auth(), net.close(), persisted;
    },
  };
}
export type DashboardConnection = ReturnType<typeof createDashboardConnection>;
