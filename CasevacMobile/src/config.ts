/**
 * App configuration.
 *
 * SERVER_URL is the CASEVAC admin dashboard the tablet signs in to and syncs
 * with. Development builds use the dashboard on this PC: 10.0.2.2 is the
 * Android emulator's alias for it. Release builds use the online dashboard;
 * they block plain http, so this must be an https address.
 */
const DEVELOPMENT_SERVER_URL = 'http://10.0.2.2:3000';
const ONLINE_SERVER_URL = 'https://casevac.onrender.com';

export const SERVER_URL = __DEV__ ? DEVELOPMENT_SERVER_URL : ONLINE_SERVER_URL;

/** How long to wait for an answer to a quick check, e.g. "is it online?". */
export const SERVER_TIMEOUT_MS = 5000;

/** Sign-in: how long to wait before falling back to offline sign-in. */
export const SIGN_IN_TIMEOUT_MS = 15_000;

/**
 * The first sign-in on a tablet has no offline fallback, so it waits longer:
 * the online dashboard sleeps when unused and needs about a minute to wake.
 */
export const FIRST_SIGN_IN_TIMEOUT_MS = 90_000;
