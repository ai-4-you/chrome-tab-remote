export const STORE_EXTENSION_ID: string;
export const STORE_ORIGIN: string;
export function compareChromeVersions(a: string, b: string): number;
export function extractPublishedVersionFromUpdateResponse(location: string, extensionId: string): string;
export function fetchPublishedStoreVersion(extensionId: string, fetchImpl?: typeof fetch): Promise<string>;
export function assertVersionNewerThanPublished(candidateVersion: string, publishedVersion: string): void;
export function extensionIdFromPublicKey(publicKeyBase64: string): string;
export function assertStorePublicKey(publicKeyBase64: string): string;
export function remoteExecutableLoaderReason(content: string, fileName: string): string | undefined;
