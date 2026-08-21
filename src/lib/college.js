// Optional college cost tracking, configured by data/college.json — gitignored
// because it holds your real aid-letter figures. Copy samples/college.sample.json
// to data/college.json and edit it to enable the College tab; without the file
// the tab stays hidden and college terms are left out of net worth entirely.
// All money in integer cents. Billed costs only — out-of-pocket allowances
// (personal, books, travel) are tracked through regular spending instead.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

function load() {
  try {
    return JSON.parse(readFileSync(join(root, 'data', 'college.json'), 'utf8'));
  } catch {
    return null; // no config: college features off
  }
}

export const COLLEGE = load();

const sum = (list) => (list ?? []).reduce((s, [, c]) => s + c, 0);
export const billedTotal = sum(COLLEGE?.billed);
export const aidTotal = sum(COLLEGE?.aid);
export const outsideTotal = sum(COLLEGE?.outsideScholarships);
