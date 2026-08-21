// Minimal SimpleFIN client. Protocol: https://www.simplefin.org/protocol.html
// The access URL embeds basic-auth credentials; fetch() refuses URLs with
// credentials, so we split them out into an Authorization header.
//
// Hardening posture: a setup token is attacker-suppliable (pasted text) and
// the bridge response is a network input — so claim URLs and access URLs are
// validated against the known bridge hosts, redirects are refused, fetches
// time out, and response shape/magnitude is sanity-capped before any of it
// reaches the database.

const BRIDGE_HOSTS = new Set(['beta-bridge.simplefin.org', 'bridge.simplefin.org']);
const FETCH_TIMEOUT_MS = 30_000;
const MAX_ACCOUNTS = 200;
const MAX_TXNS_PER_ACCOUNT = 50_000;
const MAX_ABS_CENTS = 1_000_000_000_000; // $10B: anything past this is feed corruption

/** Throw unless url is https on a known bridge host. Returns the parsed URL. */
function assertBridgeUrl(raw, kind, { allowCredentials = false } = {}) {
  let u;
  try {
    u = new URL(String(raw));
  } catch {
    throw new Error(`${kind} is not a valid URL`);
  }
  if (u.protocol !== 'https:') throw new Error(`${kind} must be https`);
  if (!BRIDGE_HOSTS.has(u.hostname)) throw new Error(`${kind} host ${u.hostname} is not a known SimpleFIN bridge`);
  if (!allowCredentials && (u.username || u.password)) throw new Error(`${kind} must not embed credentials`);
  if (u.hash) throw new Error(`${kind} must not carry a fragment`);
  return u;
}

/** One-time exchange: setup token (base64 claim URL) -> permanent access URL. */
export async function claimSetupToken(setupToken) {
  const claimUrl = Buffer.from(setupToken.trim(), 'base64').toString('utf8');
  assertBridgeUrl(claimUrl, 'claim URL');
  const res = await fetch(claimUrl, {
    method: 'POST',
    headers: { 'Content-Length': '0' },
    redirect: 'error',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (res.status === 403) {
    throw new Error('claim failed: HTTP 403 — this token was already claimed or revoked. ' +
      'If you did not claim it, treat it as compromised: revoke it on the bridge site and issue a new one.');
  }
  if (!res.ok) throw new Error(`claim failed: HTTP ${res.status}`);
  const accessUrl = (await res.text()).trim();
  assertBridgeUrl(accessUrl, 'returned access URL', { allowCredentials: true });
  return accessUrl;
}

function authParts(accessUrl) {
  const u = assertBridgeUrl(accessUrl, 'access URL', { allowCredentials: true });
  const auth = Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64');
  u.username = '';
  u.password = '';
  return { base: u.toString().replace(/\/$/, ''), auth };
}

/**
 * Fetch accounts + transactions since startDate (a Date).
 * Returns normalized rows:
 *   [{ org, accountId, name, currency, balanceCents, balanceAsOf, transactions:
 *      [{ externalId, postedAt, amountCents, description, pending }] }]
 */
export async function fetchAccounts(accessUrl, startDate) {
  const { base, auth } = authParts(accessUrl);
  const params = new URLSearchParams({
    'start-date': String(Math.floor(startDate.getTime() / 1000)),
    pending: '1',
  });
  const res = await fetch(`${base}/accounts?${params}`, {
    headers: { Authorization: `Basic ${auth}` },
    redirect: 'error',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`simplefin /accounts: HTTP ${res.status}`);
  const data = await res.json();
  // the errors array also carries non-fatal notices (e.g. "date range was
  // capped") alongside real data — only fail when there's nothing to use
  if (!Array.isArray(data.accounts)) {
    throw new Error(`simplefin: ${data.errors?.join('; ').slice(0, 300) || 'no accounts in response'}`);
  }
  if (data.errors?.length) console.warn(`simplefin notices: ${data.errors.join('; ').slice(0, 300)}`);
  if (data.accounts.length > MAX_ACCOUNTS) {
    throw new Error(`simplefin: implausible response (${data.accounts.length} accounts) — refusing to ingest`);
  }

  return data.accounts.map((a) => {
    const txns = a.transactions ?? [];
    if (txns.length > MAX_TXNS_PER_ACCOUNT) {
      throw new Error(`simplefin: implausible response (${txns.length} transactions for one account) — refusing to ingest`);
    }
    return {
      org: String(a.org?.name ?? a.org?.domain ?? 'Unknown institution').slice(0, 200),
      accountId: String(a.id),
      name: String(a.name ?? 'Unnamed account').slice(0, 200),
      currency: String(a.currency ?? 'USD').slice(0, 10),
      balanceCents: decimalToCents(a.balance),
      balanceAsOf: a['balance-date']
        ? new Date(a['balance-date'] * 1000).toISOString()
        : new Date().toISOString(),
      transactions: txns.map((t) => {
        // pending rows may lack both timestamps; use sync time — the UPDATE
        // path overwrites posted_at from the same external_id once it posts
        const ts = t.posted || t.transacted_at;
        return {
          externalId: String(t.id),
          postedAt: (ts ? new Date(ts * 1000) : new Date()).toISOString().slice(0, 10),
          amountCents: decimalToCents(t.amount),
          description: String(t.description ?? '').slice(0, 500),
          pending: t.pending ? 1 : 0,
        };
      }),
    };
  });
}

/**
 * "12.34" -> 1234 without float drift. SimpleFIN amounts are arbitrary-
 * precision decimal strings — ">2 decimals", "+5.00", ".50", and float-noise
 * like "0.30000000000000004" are all legal — so accept them, rounding to
 * cents half-away-from-zero on the magnitude. Magnitudes past $10B are
 * rejected as feed corruption before they can poison totals.
 */
export function decimalToCents(s) {
  const str = String(s).trim();
  const m = str.match(/^([+-]?)(\d*)(?:\.(\d*))?$/);
  if (!m || (m[2] === '' && !m[3])) throw new Error(`unparseable amount: ${str.slice(0, 40)}`);
  const sign = m[1] === '-' ? -1 : 1;
  const frac = (m[3] ?? '').padEnd(3, '0');
  let cents = Number(m[2] || '0') * 100 + Number(frac.slice(0, 2));
  if (frac.charCodeAt(2) >= 53 /* '5' */) cents += 1;
  if (!Number.isSafeInteger(cents) || cents > MAX_ABS_CENTS) {
    throw new Error(`implausible amount rejected: ${str.slice(0, 40)}`);
  }
  return sign * cents;
}
