import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  assertStorePublicKey,
  extensionIdFromPublicKey,
  remoteExecutableLoaderReason,
  compareChromeVersions,
  extractPublishedVersionFromUpdateResponse,
  fetchPublishedStoreVersion,
  assertVersionNewerThanPublished,
} from '../../../scripts/store-package-lib.mjs';

const developmentKey = JSON.parse(readFileSync('packages/extension/manifest.json', 'utf8')).key as string;

describe('Store public-key verification', () => {
  it('derives Chrome IDs from base64 DER public keys', () => {
    expect(extensionIdFromPublicKey(developmentKey)).toBe('nkgapnnfibaccdmmelpnekmdebkcbebk');
  });

  it('fails closed for a key that is not the required Store ID', () => {
    expect(() => assertStorePublicKey(developmentKey)).toThrow(
      'not required Store ID pkmcmaegiobodpogiankgdnghfejhpoh',
    );
  });

  it('allows ordinary URL literals but rejects remote executable loaders', () => {
    expect(remoteExecutableLoaderReason('const schema = "https://json-schema.org/draft/2020-12/schema";', 'bundle.js')).toBeUndefined();
    expect(remoteExecutableLoaderReason('import("https://example.test/module.js")', 'bundle.js')).toBe('remote dynamic import');
    expect(remoteExecutableLoaderReason('importScripts("//example.test/worker.js")', 'bundle.js')).toBe('remote importScripts');
    expect(remoteExecutableLoaderReason('<script src="https://example.test/app.js"></script>', 'panel.html')).toBe('remote script source');
  });
});

describe('Store version guard', () => {
  it('compares numeric components with missing trailing zeros', () => {
    expect(compareChromeVersions('0.1.10', '0.1.2')).toBe(1);
    expect(compareChromeVersions('0.1.1', '0.1.1.0')).toBe(0);
    expect(compareChromeVersions('0.1.0', '0.1.1')).toBe(-1);
    for (const v of ['', '1..2', '-1', '1.2.3.4.5', '1.a', '01.2', '65536']) {
      expect(() => compareChromeVersions(v, '1')).toThrow();
    }
  });
  it('extracts only a matching update redirect', () => {
    const id = 'pkmcmaegiobodpogiankgdnghfejhpoh';
    expect(extractPublishedVersionFromUpdateResponse(`https://clients2.googleusercontent.com/crx/blobs/x/${id.toUpperCase()}_0_1_1_0.crx`, id)).toBe('0.1.1');
    expect(() => extractPublishedVersionFromUpdateResponse('https://example.com/bad.crx', id)).toThrow();
  });
  it('fails closed for network and malformed responses', async () => {
    const id = 'pkmcmaegiobodpogiankgdnghfejhpoh';
    await expect(fetchPublishedStoreVersion(id, async () => { throw new Error('offline'); })).rejects.toThrow('published');
    await expect(fetchPublishedStoreVersion(id, async () => new Response('', { status: 200 }))).rejects.toThrow('published');
  });
  it('requires a strictly newer candidate', () => {
    expect(() => assertVersionNewerThanPublished('0.1.2', '0.1.1')).not.toThrow();
    expect(() => assertVersionNewerThanPublished('0.1.1', '0.1.1')).toThrow('bump packages/extension/package.json');
    expect(() => assertVersionNewerThanPublished('0.1.0', '0.1.1')).toThrow('not strictly greater');
  });
});
