import { WebAudioEngine } from './web-audio-engine';
import { AudioDownloaderService } from './audio-downloader.service';
import { AnalyticsService } from './analytics.service';
import { Track } from '../models/track';

class FakeAudio extends EventTarget {
  preload = 'auto';
  paused = true;
  ended = false;
  currentTime = 0;
  duration = 120;
  readyState = 0;
  currentSrc = '';
  volume = 1;
  muted = false;
  playbackRate = 1;
  defaultPlaybackRate = 1;
  private _src = '';

  get src() {
    return this._src;
  }
  set src(value: string) {
    this._src = value;
    this.currentSrc = value;
    this.ended = false;
    // What a real element does when a new resource is loaded.
    this.playbackRate = this.defaultPlaybackRate;
  }

  setAttribute(name: string, value: string) {
    (this as unknown as Record<string, string>)[name] = value;
  }
  removeAttribute(name: string) {
    if (name === 'src') {
      this._src = '';
      this.currentSrc = '';
    }
  }
  load() {
    this.ended = false;
  }
  play() {
    this.paused = false;
    this.ended = false;
    this.dispatchEvent(new Event('play'));
    this.dispatchEvent(new Event('playing'));
    return Promise.resolve();
  }
  pause() {
    if (this.paused) return;
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  }
}

function track(id: string, chapter: number): Track {
  return {
    id,
    book: 'John',
    chapter,
    title: `John ${chapter}`,
    fileName: `${id}.mp3`,
    url: `https://example.com/${id}.mp3`,
    status: 'pending',
  };
}

function finish(el: FakeAudio) {
  el.currentTime = el.duration;
  el.ended = true;
  el.paused = true;
  el.dispatchEvent(new Event('pause'));
  el.dispatchEvent(new Event('ended'));
}

describe('WebAudioEngine auto-advance', () => {
  let instances: FakeAudio[];
  let mediaHandlers: Record<string, Function | null>;
  let positionStates: { playbackRate?: number }[];
  let service: WebAudioEngine;
  let downloader: { download: ReturnType<typeof vi.fn>; localUrl: ReturnType<typeof vi.fn> };
  let analytics: { chapterCompleted: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    instances = [];
    mediaHandlers = {};
    positionStates = [];

    vi.stubGlobal(
      'Audio',
      class extends FakeAudio {
        constructor() {
          super();
          instances.push(this);
        }
      },
    );

    vi.stubGlobal('MediaMetadata', class {
      constructor(public data: unknown) {}
    });

    Object.defineProperty(navigator, 'mediaSession', {
      configurable: true,
      value: {
        playbackState: 'none',
        metadata: null,
        setActionHandler: (action: string, handler: Function | null) => {
          mediaHandlers[action] = handler;
        },
        setPositionState: (state: { playbackRate?: number }) => {
          positionStates.push(state);
        },
      },
    });

    downloader = { download: vi.fn().mockResolvedValue(undefined), localUrl: vi.fn().mockResolvedValue(null) };
    analytics = { chapterCompleted: vi.fn() };
    service = new WebAudioEngine(
      downloader as unknown as AudioDownloaderService,
      analytics as unknown as AnalyticsService,
    );
  });

  afterEach(() => {
    service.stop();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function startTwoChapterPlaylist() {
    const tracks = [track('j1', 1), track('j2', 2)];
    await service.playPlaylist(tracks, 0);
    return tracks;
  }

  it('starts the next chapter when the current one ends', async () => {
    await startTwoChapterPlaylist();
    expect(service.currentTrack$.value?.id).toBe('j1');
    expect(service.isPlaying$.value).toBe(true);

    finish(instances[0]);
    await Promise.resolve();
    await Promise.resolve();

    expect(analytics.chapterCompleted).toHaveBeenCalledWith(expect.objectContaining({ book: 'John', chapter: 1 }));
    expect(service.currentTrack$.value?.id).toBe('j2');
    expect(service.isPlaying$.value).toBe(true);
    expect(instances[0].paused).toBe(false);
    expect(instances[0].src).toContain('j2.mp3');
  });

  it('keeps playing the next chapter when the OS fires pause at the chapter boundary', async () => {
    await startTwoChapterPlaylist();

    finish(instances[0]);
    // Simulate Android invoking Media Session pause because it saw the
    // previous element stop — this is what happens on the phone speaker
    // and typically does not happen over car Bluetooth.
    mediaHandlers['pause']?.();
    await Promise.resolve();
    await Promise.resolve();

    expect(service.currentTrack$.value?.id).toBe('j2');
    expect(service.isPlaying$.value).toBe(true);
    expect(instances[0].paused).toBe(false);
    expect(navigator.mediaSession.playbackState).toBe('playing');
  });

  it('still honors an in-app pause during the transition window', async () => {
    await startTwoChapterPlaylist();

    finish(instances[0]);
    service.pause();
    await Promise.resolve();

    expect(instances[0].paused).toBe(true);
    expect(service.isPlaying$.value).toBe(false);
  });

  it('honors a media-session pause after the transition hold', async () => {
    vi.useFakeTimers();
    await startTwoChapterPlaylist();

    finish(instances[0]);
    await Promise.resolve();
    await Promise.resolve();
    expect(service.currentTrack$.value?.id).toBe('j2');

    await vi.advanceTimersByTimeAsync(5000);
    mediaHandlers['pause']?.();

    expect(instances[0].paused).toBe(true);
    expect(service.isPlaying$.value).toBe(false);
  });

  it('does not auto-advance past the last chapter', async () => {
    const tracks = [track('j1', 1)];
    await service.playPlaylist(tracks, 0);

    finish(instances[0]);
    await Promise.resolve();

    expect(service.currentTrack$.value?.id).toBe('j1');
    expect(service.isPlaying$.value).toBe(false);
    expect(service.hasNext()).toBe(false);
  });

  it('does not skip two chapters when ended and nexttrack both fire', async () => {
    const tracks = [track('j1', 1), track('j2', 2), track('j3', 3)];
    await service.playPlaylist(tracks, 0);

    finish(instances[0]);
    mediaHandlers['nexttrack']?.();
    await Promise.resolve();
    await Promise.resolve();

    expect(service.currentTrack$.value?.id).toBe('j2');
    expect(service.isPlaying$.value).toBe(true);
  });

  it('falls back to the same element when the next chapter is not actually preloaded', async () => {
    await startTwoChapterPlaylist();
    const playingEl = instances[0];
    const preloadEl = instances[1];
    // A src on the other element is not enough — it must be our preloaded blob.
    preloadEl.src = 'https://example.com/j2.mp3';
    preloadEl.readyState = 4;

    finish(playingEl);
    await Promise.resolve();
    await Promise.resolve();

    expect(playingEl.src).toContain('j2.mp3');
    expect(playingEl.paused).toBe(false);
    expect(preloadEl.paused).toBe(true);
    expect(service.currentTrack$.value?.id).toBe('j2');
  });

  it('calls play() before notifying trackEnded subscribers', async () => {
    await startTwoChapterPlaylist();
    const playingEl = instances[0];
    let playCalled = false;
    const originalPlay = playingEl.play.bind(playingEl);
    playingEl.play = () => {
      playCalled = true;
      return originalPlay();
    };

    let notifiedBeforePlay = false;
    const sub = service.trackEnded$.subscribe(t => {
      if (t && t.id === 'j1' && !playCalled) notifiedBeforePlay = true;
    });

    finish(playingEl);
    sub.unsubscribe();

    expect(playCalled).toBe(true);
    expect(notifiedBeforePlay).toBe(false);
  });

  it('does not advance well before the current chapter is near its end', async () => {
    await startTwoChapterPlaylist();
    const current = instances[0];
    current.currentTime = current.duration - 1;
    current.dispatchEvent(new Event('timeupdate'));
    await Promise.resolve();

    expect(service.currentTrack$.value?.id).toBe('j1');
    expect(current.paused).toBe(false);
  });

  it('hands off a little before the real `ended` event once timeupdate reports the chapter is basically done', async () => {
    // 1.0.3's proven behavior: advance on timeupdate once we're in the last
    // ~0.35s, instead of waiting for the literal `ended` event. By then the
    // primed next chapter has had the whole lead window to settle, which is
    // what makes the handoff glitch-free — waiting for the exact boundary
    // is what stutters.
    vi.useFakeTimers();
    const tracks = await startTwoChapterPlaylist();
    // Let the post-start transition window (which also guards against
    // advancing twice) close before simulating the chapter's real end.
    await vi.advanceTimersByTimeAsync(3000);
    const current = instances[0];
    const nextEl = instances[1];
    nextEl.src = 'blob:j2';
    nextEl.readyState = 4;
    (service as unknown as { preloaded: { track: Track; url: string; ready: boolean } }).preloaded = {
      track: tracks[1],
      url: 'blob:j2',
      ready: true,
    };

    // Primed a couple of seconds out, same as a real device.
    current.currentTime = current.duration - 2;
    current.dispatchEvent(new Event('timeupdate'));
    expect(nextEl.paused).toBe(false);

    // The chapter is basically done — hand off before the real `ended` fires.
    current.currentTime = current.duration - 0.2;
    current.dispatchEvent(new Event('timeupdate'));
    await Promise.resolve();
    await Promise.resolve();

    expect(service.currentTrack$.value?.id).toBe('j2');
    expect(nextEl.paused).toBe(false);
    expect(current.paused).toBe(true);
  });

  it('starts the next chapter once at volume 0 shortly before the current one ends', async () => {
    const tracks = await startTwoChapterPlaylist();
    const current = instances[0];
    const nextEl = instances[1];
    nextEl.src = 'blob:j2';
    nextEl.readyState = 4;
    (service as unknown as { preloaded: { track: Track; url: string; ready: boolean } }).preloaded = {
      track: tracks[1],
      url: 'blob:j2',
      ready: true,
    };

    let playCount = 0;
    const originalPlay = nextEl.play.bind(nextEl);
    nextEl.play = () => {
      playCount += 1;
      return originalPlay();
    };

    current.currentTime = current.duration - 0.4;
    current.dispatchEvent(new Event('timeupdate'));
    nextEl.currentTime = 0.2;
    current.dispatchEvent(new Event('timeupdate'));

    expect(nextEl.paused).toBe(false);
    expect(nextEl.volume).toBe(0);
    expect(playCount).toBe(1);
    expect(nextEl.currentTime).toBe(0.2);
    expect(current.paused).toBe(false);
    expect(service.currentTrack$.value?.id).toBe('j1');
  });

  it('uses the same element and a preloaded blob for the next chapter', async () => {
    const tracks = await startTwoChapterPlaylist();
    const current = instances[0];
    const nextEl = instances[1];

    nextEl.src = 'blob:j2';
    nextEl.readyState = 4;
    (service as unknown as { preloaded: { track: Track; url: string; ready: boolean } }).preloaded = {
      track: tracks[1],
      url: 'blob:j2',
      ready: true,
    };

    finish(current);
    await Promise.resolve();
    await Promise.resolve();

    expect(service.currentTrack$.value?.id).toBe('j2');
    expect(current.src).toBe('blob:j2');
    expect(current.paused).toBe(false);
    expect(nextEl.paused).toBe(true);
  });

  it('resumes the next chapter when the OS pauses it right after auto-advance', async () => {
    await startTwoChapterPlaylist();
    const playingEl = instances[0];

    finish(playingEl);
    await Promise.resolve();
    await Promise.resolve();
    expect(service.currentTrack$.value?.id).toBe('j2');
    expect(playingEl.paused).toBe(false);

    // Android Now Playing / Media Session pauses the new element after ended.
    playingEl.pause();
    await Promise.resolve();

    expect(playingEl.paused).toBe(false);
    expect(service.isPlaying$.value).toBe(true);
    expect(navigator.mediaSession.playbackState).toBe('playing');
  });

  it('resumes from a media-session pause during the chapter-change hold', async () => {
    await startTwoChapterPlaylist();
    const playingEl = instances[0];

    finish(playingEl);
    await Promise.resolve();
    await Promise.resolve();
    playingEl.pause();
    mediaHandlers['pause']?.();
    await Promise.resolve();

    expect(playingEl.paused).toBe(false);
    expect(service.isPlaying$.value).toBe(true);
  });

  describe('playback speed', () => {
    it('applies the chosen speed to the playing chapter and tells the media session', async () => {
      await startTwoChapterPlaylist();
      service.setPlaybackRate(1.5);

      expect(instances[0].playbackRate).toBe(1.5);
      expect(positionStates.at(-1)?.playbackRate).toBe(1.5);
    });

    it('keeps the speed on the next chapter after an auto-advance on the same element', async () => {
      service.setPlaybackRate(1.25);
      await startTwoChapterPlaylist();

      finish(instances[0]);
      await Promise.resolve();
      await Promise.resolve();

      expect(service.currentTrack$.value?.id).toBe('j2');
      expect(instances[0].playbackRate).toBe(1.25);
      expect(positionStates.at(-1)?.playbackRate).toBe(1.25);
    });

    it('primes and hands off the next chapter at the chosen speed', async () => {
      vi.useFakeTimers();
      service.setPlaybackRate(1.5);
      const tracks = await startTwoChapterPlaylist();
      await vi.advanceTimersByTimeAsync(3000);
      const current = instances[0];
      const nextEl = instances[1];
      nextEl.src = 'blob:j2';
      nextEl.readyState = 4;
      (service as unknown as { preloaded: { track: Track; url: string; ready: boolean } }).preloaded = {
        track: tracks[1],
        url: 'blob:j2',
        ready: true,
      };

      current.currentTime = current.duration - 2;
      current.dispatchEvent(new Event('timeupdate'));
      expect(nextEl.paused).toBe(false);
      expect(nextEl.muted).toBe(true);
      expect(nextEl.playbackRate).toBe(1.5);

      current.currentTime = current.duration - 0.2;
      current.dispatchEvent(new Event('timeupdate'));
      await Promise.resolve();
      await Promise.resolve();

      expect(service.currentTrack$.value?.id).toBe('j2');
      expect(nextEl.muted).toBe(false);
      expect(nextEl.playbackRate).toBe(1.5);
    });

    it('measures the priming lead in real time, so a faster speed primes earlier in the audio', async () => {
      const tracks = await startTwoChapterPlaylist();
      const current = instances[0];
      const nextEl = instances[1];
      nextEl.src = 'blob:j2';
      (service as unknown as { preloaded: { track: Track; url: string; ready: boolean } }).preloaded = {
        track: tracks[1],
        url: 'blob:j2',
        ready: true,
      };

      // 3.5s of audio left: more than the 2.5s lead at 1x…
      current.currentTime = current.duration - 3.5;
      current.dispatchEvent(new Event('timeupdate'));
      expect(nextEl.paused).toBe(true);

      // …but only 2.33s of real time at 1.5x.
      service.setPlaybackRate(1.5);
      current.dispatchEvent(new Event('timeupdate'));
      expect(nextEl.paused).toBe(false);
    });

    it('restores the speed when the page becomes visible again (back from a locked screen)', async () => {
      service.setPlaybackRate(1.5);
      await startTwoChapterPlaylist();
      instances[0].playbackRate = 1; // reset by the browser while backgrounded

      document.dispatchEvent(new Event('visibilitychange'));

      expect(instances[0].playbackRate).toBe(1.5);
    });

    it('restores the speed if the browser resets it when playback resumes', async () => {
      service.setPlaybackRate(1.5);
      await startTwoChapterPlaylist();
      service.pause();
      instances[0].playbackRate = 1;

      service.play();

      expect(instances[0].playbackRate).toBe(1.5);
    });
  });

  describe('loadPlaylist (play on selection turned off)', () => {
    it('shows the chapter in the player without playing it', async () => {
      const tracks = [track('j1', 1), track('j2', 2)];
      let played = false;
      instances[0].play = () => {
        played = true;
        return Promise.resolve();
      };

      await service.loadPlaylist(tracks, 0);

      expect(played).toBe(false);
      expect(service.currentTrack$.value?.id).toBe('j1');
      expect(service.isPlaying$.value).toBe(false);
      expect(instances[0].src).toContain('j1.mp3');
      expect(service.hasNext()).toBe(true);
    });

    it('starts on play() and then auto-advances like any playlist', async () => {
      await service.loadPlaylist([track('j1', 1), track('j2', 2)], 0);

      service.play();
      await Promise.resolve();
      expect(service.isPlaying$.value).toBe(true);

      finish(instances[0]);
      await Promise.resolve();
      await Promise.resolve();
      expect(service.currentTrack$.value?.id).toBe('j2');
      expect(instances[0].paused).toBe(false);
    });
  });

  it('bypasses the service worker when falling back to a network URL', async () => {
    await startTwoChapterPlaylist();
    const playingEl = instances[0];

    finish(playingEl);
    await Promise.resolve();
    await Promise.resolve();

    expect(playingEl.src).toContain('j2.mp3');
    expect(playingEl.src).toContain('ngsw-bypass');
  });
});
