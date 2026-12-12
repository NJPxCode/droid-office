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
/** Why the office isn't showing: still connecting, unreachable, no access, unpaired, or turned off. */
export type Gate = 'connecting' | 'unreachable' | 'access' | 'revoked' | 'off' | 'ended';

export function createDashboardConnection(paint: () => void, scopeChanged: () => void, followLink: () => void) {
  /** A share link's token (`#g=`, kept for this tab only). With one, this page is a guest's and never the owner's. */
  const guestToken = guestTokenAtBoot(location.hash, guestTab());
  if (guestToken) {
    history.replaceState(null, '', `${location.pathname}${hashWithoutGuestToken(location.hash)}`);
    // Fetches to the office carry the token as a header; the request line never does.
    window.fetch = guestFetch(
      () => location.href,
      window.fetch.bind(window),
      (pathname) => guestMayFetch(pathname, abilities.work),
    );
  }
  /**
   * This page is on a share link's origin without a token: opened bare, or refreshed after its link ended.
   * It shows the guest status screens and never the owner's pairing ones.
   */
  let guestOrigin = !guestToken && guestOriginMarked(guestTab());
  startCompanionTheme(Boolean(guestToken || guestOrigin));
  /** The link's session once the office has said what it allows. */
  let session: GuestSession | undefined;
  /** What this page shows and offers: everything for the owner, what the link allows for a guest. */
  let abilities: CompanionAbilities = OWNER_ABILITIES;
  /** Why a guest's link opens nothing, for its status screen. */
  let guestReason: GuestUnavailableReason = 'unavailable';
  /** A guest's hello was throttled: no request goes out before this time. */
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
  // Remove credentials before loading a card or navigating anywhere else.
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
              if (outcome.kind === 'reconnect') return false;
              guestEnded(outcome.reason);
              return true;
            },
          }
        : {}),
      authorize: async (signal) => {
        if (guestToken) return guestHello(signal);
        if (guestOrigin) {
          // A share link ended in this tab: ask the guest backend, not the owner's routes.
          const heardHere = await tokenlessProbe(signal);
          if (heardHere === 'offline') {
            if (!status.authorized) {
              gate = 'unreachable';
              paint();
            }
            throw new Error('Office unavailable');
          }
          if (heardHere !== 'other') {
            heardGuest = heardHere;
            return false;
          }
          guestOrigin = false;
          clearGuestOrigin(guestTab());
        }
        let response: Response;
        try {
          response = await fetch(withToken('/api/mobile/hello?client=dashboard'), { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
        } catch (error) {
          if (!signal.aborted && !status.authorized) {
            gate = 'unreachable';
            paint();
          }
          throw error;
        }
        if (response.status === 401 || response.status === 403) {
          heard = await refusal(response);
          return false;
        }
        if (mayBeGuestOrigin(response.status)) {
          // A share link's origin opened without one (or after its link ended): its status screen, not pairing.
          const heardHere = await tokenlessProbe(signal);
          if (heardHere !== 'offline' && heardHere !== 'other') {
            guestOrigin = true;
            markGuestOrigin(guestTab());
            heardGuest = heardHere;
            return false;
          }
        }
        if (!response.ok) throw new Error('Office unavailable');
        const hello = (await response.json()) as { office?: { name: string; version: string } };
        if (signal.aborted) throw new Error('Access check cancelled');
        status.officeName = hello.office?.name ?? 'Droid Office';
        const next = hello.office?.version ?? '';
        if (version && version !== next) status.notice = 'The office was updated. Reload this page if something looks out of place.';
        version = next;
        status.authorized = true;
        return true;
      },
      unauthorized: () => {
        if (guestToken || guestOrigin) {
          // A refused hello says why. A socket the office closed without saying asks hello again shortly.
          const why = heardGuest;
          heardGuest = undefined;
          if (why) return guestEnded(why);
          status.authorized = false;
          status.fresh = false;
          clearTimeout(retryTimer);
          retryTimer = setTimeout(() => void net.connect(), 5_000);
          return paint();
        }
        status.authorized = false;
        status.fresh = false;
        bootstrap = '';
        auth();
        closeAllModals();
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
  /** Why the last access check was refused, for `unauthorized` to show. */
  bindFactory(net);
  let heard: Gate | undefined;
  let heardGuest: GuestUnavailableReason | undefined;
  /** A share link's access check: what it allows, why it opens nothing, or that the office is out of reach. */
  async function guestHello(signal: AbortSignal): Promise<boolean> {
    const unreachable = (why: string) => {
      if (!status.authorized) {
        gate = 'unreachable';
        paint();
      }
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
    if (outcome.kind === 'refused') {
      heardGuest = outcome.reason;
      return false;
    }
    if (outcome.kind === 'throttled') guestWaitUntil = Date.now() + outcome.retryMs;
    if (outcome.kind !== 'ok') throw unreachable('Office unavailable');
    adoptSession(outcome.session);
    status.authorized = true;
    return true;
  }
  /** `GET /api/guest/hello` with no token: whether this page is on a share link's origin, and why it opens nothing. */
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
  /** Takes on what the link allows. Panes are rebuilt when that changes, since they read it when made. */
  function adoptSession(next: GuestSession) {
    const changedScope = JSON.stringify(next) !== JSON.stringify(session);
    session = next;
    abilities = guestAbilities(next);
    if (changedScope) {
      scopeChanged();
    }
  }
  /** A share link that opens nothing any more: its status screen, and no reconnecting. */
  function guestEnded(reason: GuestUnavailableReason) {
    guestReason = reason;
    gate = 'ended';
    status.authorized = false;
    status.fresh = false;
    clearTimeout(retryTimer);
    // Sharing turned off can come back, so its tab keeps the link for Try again; the rest are over.
    if (guestRefusalFinal(reason)) forgetGuestToken(guestTab());
    markGuestOrigin(guestTab());
    closeAllModals();
    net.close();
    paint();
  }
  async function refusal(response: Response): Promise<Gate> {
    const body = (await response.json().catch(() => ({}))) as { companionOff?: boolean };
    return body.companionOff ? 'off' : credential ? 'revoked' : 'access';
  }
  function locked(why: Gate) {
    gate = why;
    clearTimeout(retryTimer);
    // Turned off, or out of reach, can end by itself: check back now and then. Off is one cheap check-in
    // on a reachable office, so it's asked often enough that switching it back on feels immediate.
    if (gate === 'off' || gate === 'unreachable') retryTimer = setTimeout(() => void net.connect(), gate === 'off' ? 3_000 : 10_000);
    paint();
  }
  function live() {
    return status.authorized && net.up && status.fresh && !status.switching;
  }
  window.addEventListener('hashchange', () => {
    // A share link pasted into this tab: keep its token for this tab, take it out of the address, and start as its guest.
    if (guestTokenFromHash(location.hash)) {
      guestTokenAtBoot(location.hash, guestTab());
      history.replaceState(null, '', `${location.pathname}${hashWithoutGuestToken(location.hash)}`);
      location.reload();
      return;
    }
    if (guestToken) return;
    const next = parseDashboardLink(location.hash);
    if (!next) return;
    navigation.set(next);
    history.replaceState(null, '', location.pathname);
    followLink();
  });
  window.addEventListener('storage', (event) => {
    if (event.key !== BROWSER_KEY || guestToken) return;
    net.close();
    closeAllModals();
    try {
      credential = browserCredential(localStorage);
    } catch {
      credential = undefined;
    }
    bootstrap = '';
    auth();
    status.authorized = false;
    status.fresh = false;
    gate = credential ? 'connecting' : 'access';
    toast('This browser’s access changed in another tab.', 'info');
    if (credential) void net.connect();
    paint();
  });
  window.addEventListener('online', () => {
    if (status.authorized) void net.connect();
    paint();
  });
  window.addEventListener('offline', () => {
    net.close();
    paint();
  });
  window.addEventListener('pagehide', () => net.close());
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) void net.connect();
  });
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
      paint();
      void net.connect();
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
      credential = undefined;
      bootstrap = '';
      auth();
      net.close();
      status.authorized = false;
      gate = 'access';
      closeAllModals();
      toast(removed ? text : 'Access closed, but this browser’s storage could not be cleared. Remove this site’s data before opening it again.', removed ? 'info' : 'warn');
      paint();
    },
    keepAccess(body: BrowserCredential) {
      credential = body;
      let persisted: boolean;
      try {
        persisted = saveBrowserCredential(localStorage, body);
      } catch {
        persisted = false;
      }
      bootstrap = '';
      auth();
      net.close();
      return persisted;
    },
  };
}

export type DashboardConnection = ReturnType<typeof createDashboardConnection>;
