import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';

import { nativePlatform } from '../utils/platform.util';
import { ANALYTICS_CONFIG, currentBible, installId } from './analytics.service';
import { AudioService } from './audio.service';
import { PreferencesService } from './preferences.service';

const EVERY_MS = 60 * 1000;

/**
 * "Using the app right now", for the live count in the statistics panel: a
 * small ping every minute while the app is on screen or playing. The server
 * keeps pings only in memory (who pinged in the last 2 minutes), never on
 * disk. A ping that fails is not retried: it only matters now.
 *
 * When the OS puts the app to sleep (iOS with the screen off, mostly), the
 * pings stop even if the chapter plays on; the live count can come out a
 * little low then, never high.
 */
@Injectable({ providedIn: 'root' })
export class PresenceService {
  private readonly config = inject(ANALYTICS_CONFIG);
  private readonly audio = inject(AudioService);
  private readonly prefs = inject(PreferencesService);
  private readonly router = inject(Router);
  private readonly url = this.config.url ? new URL('/api/ping', this.config.url).href : '';
  private lastAt = 0;

  constructor() {
    if (!this.url) return;
    setInterval(() => this.tick(), EVERY_MS);
    document.addEventListener('visibilitychange', () => this.tick());
    this.audio.isPlaying$.subscribe(() => this.tick());
    setTimeout(() => this.tick(), 3000);
  }

  private tick() {
    const visible = document.visibilityState === 'visible';
    const playing = this.audio.isPlaying$.value;
    if (!visible && !playing) return;
    if (!navigator.onLine) return;
    // At most one ping every half minute, whatever triggered it.
    if (Date.now() - this.lastAt < EVERY_MS / 2) return;
    this.lastAt = Date.now();
    void fetch(this.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({
        install: installId(),
        platform: nativePlatform(),
        bible: currentBible(this.prefs),
        playing,
        screen: this.router.url.split(/[?#]/)[0],
      }),
      keepalive: true,
    }).catch(() => undefined);
  }
}
