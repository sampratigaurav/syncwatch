/**
 * Page script entry — MAIN world, document_start.
 *
 * Runs before YouTube's own JS.  Initialises the YouTube adapter which
 * waits for the player element and then starts syncing.
 */
import { initYouTubeAdapter } from './youtubeAdapter'

const scope = window as Window & { __syncWatchPageReady?: boolean }
if (!scope.__syncWatchPageReady) {
  scope.__syncWatchPageReady = true
  initYouTubeAdapter()
}
