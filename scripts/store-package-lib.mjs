import { createHash } from 'node:crypto';

export const STORE_EXTENSION_ID = 'pkmcmaegiobodpogiankgdnghfejhpoh';
export const STORE_ORIGIN = `chrome-extension://${STORE_EXTENSION_ID}/`;

function versionParts(version) {
  if (typeof version !== 'string' || !/^(0|[1-9]\d*)(\.(0|[1-9]\d*)){0,3}$/.test(version)) throw new Error(`Invalid Chrome extension version: ${version}`);
  const parts = version.split('.').map(Number);
  if (parts.some((part) => part > 65535)) throw new Error(`Invalid Chrome extension version: ${version}`);
  return parts;
}

export function compareChromeVersions(a, b) {
  const left = versionParts(a), right = versionParts(b);
  for (let i = 0; i < 4; i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff) return Math.sign(diff);
  }
  return 0;
}

export function extractPublishedVersionFromUpdateResponse(location, extensionId) {
  if (!/^[a-p]{32}$/.test(extensionId)) throw new Error('Invalid extension ID.');
  const url = new URL(location);
  if (url.protocol !== 'https:' || url.hostname !== 'clients2.googleusercontent.com') throw new Error('Unexpected update redirect host.');
  const match = url.pathname.match(new RegExp(`/${extensionId}_([0-9]+(?:_[0-9]+){0,3})\\.crx$`, 'i'));
  if (!match) throw new Error('Update redirect does not contain the requested extension version.');
  const parts = match[1].split('_').map((part) => String(Number(part)));
  while (parts.length > 1 && parts.at(-1) === '0') parts.pop();
  const version = parts.join('.');
  versionParts(version);
  return version;
}

export async function fetchPublishedStoreVersion(extensionId, fetchImpl = fetch) {
  if (!/^[a-p]{32}$/.test(extensionId)) throw new Error('Invalid extension ID.');
  const url = new URL('https://clients2.google.com/service/update2/crx');
  url.search = new URLSearchParams({ response: 'redirect', acceptformat: 'crx2,crx3', prodversion: '120.0', x: `id=${extensionId}&uc` });
  try {
    const response = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(10000) });
    if (response.status !== 302) throw new Error(`unexpected HTTP status ${response.status}`);
    return extractPublishedVersionFromUpdateResponse(response.headers.get('location'), extensionId);
  } catch (error) {
    throw new Error(`Cannot determine published Chrome Web Store version: ${error.message}. Check your connection and retry.`);
  }
}

export function assertVersionNewerThanPublished(candidateVersion, publishedVersion) {
  if (compareChromeVersions(candidateVersion, publishedVersion) <= 0) {
    throw new Error(`Candidate version ${candidateVersion} is not strictly greater than published Chrome Web Store version ${publishedVersion}; bump packages/extension/package.json.`);
  }
}

/** Chrome derives an extension ID from the first 16 bytes of SHA-256(DER key). */
export function extensionIdFromPublicKey(publicKeyBase64) {
  if (typeof publicKeyBase64 !== 'string' || publicKeyBase64.trim() === '') {
    throw new Error('A base64 DER public key is required.');
  }
  const der = Buffer.from(publicKeyBase64.replace(/\s+/g, ''), 'base64');
  if (der.length === 0) throw new Error('Public key is not valid base64 DER.');
  const canonical = der.toString('base64');
  if (canonical !== publicKeyBase64.replace(/\s+/g, '')) {
    throw new Error('Public key is not canonical base64 DER.');
  }
  return createHash('sha256').update(der).digest('hex').slice(0, 32).replace(/[0-9a-f]/g, (n) =>
    String.fromCharCode('a'.charCodeAt(0) + Number.parseInt(n, 16)),
  );
}

export function assertStorePublicKey(publicKeyBase64) {
  const extensionId = extensionIdFromPublicKey(publicKeyBase64);
  if (extensionId !== STORE_EXTENSION_ID) {
    throw new Error(
      `Public key derives to ${extensionId}, not required Store ID ${STORE_EXTENSION_ID}.`,
    );
  }
  return extensionId;
}

/**
 * Detect remote executable loading, not ordinary URL literals. This is a
 * deliberately narrow package preflight; it does not claim to detect runtime
 * networking such as fetch().
 */
export function remoteExecutableLoaderReason(content, fileName) {
  if (typeof content !== 'string' || typeof fileName !== 'string') {
    throw new Error('Content and file name must be strings.');
  }
  const remote = '(?:https?:)?\\/\\/';
  const quote = "['\"\\x60]";
  const patterns = fileName.endsWith('.html')
    ? [
        ['remote script source', new RegExp(`<script\\b[^>]*\\bsrc\\s*=\\s*${quote}(?:${remote}|data:)`, 'iu')],
        ['remote modulepreload', new RegExp(`<link\\b[^>]*\\brel\\s*=\\s*${quote}modulepreload${quote}[^>]*\\bhref\\s*=\\s*${quote}${remote}`, 'iu')],
      ]
    : [
        ['remote static import', new RegExp(`\\bimport\\s+(?:[^;\\n]*?\\s+from\\s+)?${quote}${remote}`, 'iu')],
        ['remote dynamic import', new RegExp(`\\bimport\\s*\\(\\s*${quote}${remote}`, 'iu')],
        ['remote importScripts', new RegExp(`\\bimportScripts\\s*\\(\\s*${quote}${remote}`, 'iu')],
        ['remote worker source', new RegExp(`\\b(?:new\\s+)?(?:Shared)?Worker\\s*\\(\\s*${quote}${remote}`, 'iu')],
      ];
  return patterns.find(([, pattern]) => pattern.test(content))?.[0];
}
