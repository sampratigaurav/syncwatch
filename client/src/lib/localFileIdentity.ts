// Full-file identity with bounded memory. Hash every 4 MiB chunk, then hash
// the ordered digest list. This is a versioned match key, not raw SHA-256(file).
export async function localFileIdentity(file: Blob, current: () => boolean): Promise<string | null> {
  const chunkSize = 4 * 1024 * 1024;
  const count = Math.ceil(file.size / chunkSize);
  if (!count) throw new Error('Empty video file');
  const prefix = new TextEncoder().encode('syncwatch-local-v1:' + file.size + ':');
  const digests = new Uint8Array(prefix.length + count * 32);
  digests.set(prefix);
  for (let i = 0; i < count; i++) {
    if (!current()) return null;
    const bytes = await file.slice(i * chunkSize, (i + 1) * chunkSize).arrayBuffer();
    if (!current()) return null;
    digests.set(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), prefix.length + i * 32);
  }
  if (!current()) return null;
  const hash = await crypto.subtle.digest('SHA-256', digests);
  return current() ? Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('') : null;
}
