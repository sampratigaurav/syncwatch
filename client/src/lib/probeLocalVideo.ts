// Check that this browser can parse the selected local video before reporting
// readiness. Metadata does not guarantee every frame can be decoded.
export function probeLocalVideo(url: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    const timer = setTimeout(() => finish(new Error('Video metadata timeout')), 15000);
    function finish(error?: Error) {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      if (error) reject(error);
      else resolve();
    }
    function abort() { finish(new Error('Selection cancelled')); }
    video.preload = 'metadata';
    video.onloadedmetadata = () => {
      if (video.videoWidth > 0 && Number.isFinite(video.duration) && video.duration > 0) finish();
      else finish(new Error('No playable video metadata'));
    };
    video.onerror = () => finish(new Error('Unsupported video'));
    if (signal.aborted) { abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
    video.src = url;
  });
}
