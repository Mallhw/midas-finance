// SimpleFIN access URL lives in the macOS Keychain — the Keychain is always
// consulted first. SIMPLEFIN_ACCESS_URL in the process environment is a
// debugging escape hatch only, used when the Keychain has no item; there is
// deliberately no .env file path (a plaintext bearer credential on disk is
// one backup or cloud-sync away from leaking).
import { execFileSync } from 'node:child_process';

const SECURITY = '/usr/bin/security'; // absolute: never trust PATH for this
const SERVICE = 'midas-simplefin';

export function getSimplefinAccessUrl() {
  try {
    const url = execFileSync(SECURITY, ['find-generic-password', '-s', SERVICE, '-w'], {
      encoding: 'utf8',
      env: {},
    }).trim();
    if (url) return url;
  } catch {
    // fall through to the env escape hatch
  }
  return process.env.SIMPLEFIN_ACCESS_URL || null;
}

export function storeSimplefinAccessUrl(url) {
  try {
    // -U updates in place if the item already exists
    execFileSync(SECURITY, [
      'add-generic-password', '-U',
      '-a', process.env.USER ?? 'me',
      '-s', SERVICE,
      '-w', url,
    ], { stdio: ['ignore', 'ignore', 'pipe'], env: {} });
  } catch (err) {
    // never rethrow the original: its message embeds argv, i.e. the access URL
    throw new Error(`Keychain write failed (security exit ${err.status ?? '?'}). Unlock the login keychain and retry --claim.`);
  }
}
