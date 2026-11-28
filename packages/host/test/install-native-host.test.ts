import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const script = resolve('packages/host/scripts/install-native-host.mjs');
const store = 'pkmcmaegiobodpogiankgdnghfejhpoh';
const dev = 'nkgapnnfibaccdmmelpnekmdebkcbebk';
function run(args: string[], missingDist = false) {
  const home = mkdtempSync(join(tmpdir(), 'ctr-install-test-'));
  const entry = join(home, 'index.js');
  if (!missingDist) writeFileSync(entry, '');
  const result = spawnSync(process.execPath, [script, ...args], { env: { ...process.env, HOME: home, CTR_HOST_DIST_ENTRY: entry }, encoding: 'utf8' });
  const manifest = join(home, 'Library/Application Support/Google/Chrome/NativeMessagingHosts/com.cgint.chrome_tab_remote.json');
  return { result, manifest };
}
describe('native host installer IDs', () => {
  it.each([[[dev], [dev]], [[dev, store], [dev, store]], [[dev, dev], [dev]], [['--store'], [store]], [['--store', dev, store], [store, dev]]])('installs unique IDs %j', (args, ids) => {
    const { result, manifest } = run(args);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(readFileSync(manifest, 'utf8')).allowed_origins).toEqual(ids.map(id => `chrome-extension://${id}/`));
  });
  it('rejects any invalid ID before writing', () => {
    const { result, manifest } = run([dev, 'invalid']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('does not look like a Chrome extension id');
    expect(existsSync(manifest)).toBe(false);
  });
  it('rejects a missing built entrypoint without writing a manifest', () => {
    const { result, manifest } = run([dev], true);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('built entrypoint missing');
    expect(existsSync(manifest)).toBe(false);
  });
});
