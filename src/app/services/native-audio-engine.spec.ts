import { Subject } from 'rxjs';

import { Track } from '../models/track';
import { AudioDownloaderService } from './audio-downloader.service';
import { AnalyticsService } from './analytics.service';

const plugin = (() => {
  let listener: ((e: { status: unknown }) => void) | null = null;
  // Same values as the plugin's RmxAudioStatusMessage enum.
  const RmxAudioStatusMessage = {
    RMXSTATUS_ERROR: 5, RMXSTATUS_CANPLAY: 11, RMXSTATUS_LOADED: 15, RMXSTATUS_PLAYING: 30,
    RMXSTATUS_PAUSE: 35, RMXSTATUS_PLAYBACK_POSITION: 40, RMXSTATUS_SEEK: 45, RMXSTATUS_COMPLETED: 50,
    RMXSTATUS_DURATION: 55, RMX_STATUS_SKIP_FORWARD: 90, RMXSTATUS_TRACK_CHANGED: 100,
    RMXSTATUS_PLAYLIST_COMPLETED: 105,
  };
  return {
    RmxAudioStatusMessage,
    emit: (status: unknown) => listener?.({ status }),
    Playlist: {
      setOptions: vi.fn().mockResolvedValue(undefined),
      initialize: vi.fn().mockResolvedValue(undefined),
      addListener: vi.fn(async (_: string, fn: (e: { status: unknown }) => void) => {
        listener = fn;
        return { remove: vi.fn() };
      }),
      setPlaylistItems: vi.fn().mockResolvedValue(undefined),
      playTrackByIndex: vi.fn().mockResolvedValue(undefined),
      replaceItem: vi.fn().mockResolvedValue(undefined),
      play: vi.fn().mockResolvedValue(undefined),
      pause: vi.fn().mockResolvedValue(undefined),
      skipForward: vi.fn().mockResolvedValue(undefined),
      skipBack: vi.fn().mockResolvedValue(undefined),
      seekTo: vi.fn().mockResolvedValue(undefined),
      clearAllItems: vi.fn().mockResolvedValue(undefined),
      selectTrackByIndex: vi.fn().mockResolvedValue(undefined),
      setPlaybackRate: vi.fn().mockResolvedValue(undefined),
    },
  };
})();

const { RmxAudioStatusMessage } = plugin;

import { NativeAudioEngine } from './native-audio-engine';

function track(id: string, chapter: number): Track {
  return {
    id, book: 'João', chapter, title: `João ${chapter}`, fileName: `${id}.mp3`,
    url: `https://cdn.example/${id}.mp3`, status: 'pending',
  };
}

describe('NativeAudioEngine', () => {
  let engine: NativeAudioEngine;
  let local: Record<string, string>;
  let downloaded: Subject<Track>;
  let analytics: { chapterCompleted: ReturnType<typeof vi.fn> };

  function create(platform: 'android' | 'ios') {
    const downloader = {
      localUrl: vi.fn(async (t: Track) => local[t.id] ?? null),
      trackDownloaded$: downloaded,
    };
    return new NativeAudioEngine(
      downloader as unknown as AudioDownloaderService,
      analytics as unknown as AnalyticsService,
      platform,
      () => Promise.resolve('file:///data/artwork-512.png'),
      plugin.Playlist as never,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    local = { j1: 'file:///data/audios/j1.mp3' };
    downloaded = new Subject<Track>();
    analytics = { chapterCompleted: vi.fn() };
    engine = create('android');
  });

  afterEach(() => vi.useRealTimers());

  async function start(tracks = [track('j1', 1), track('j2', 2), track('j3', 3)], at = 0) {
    await engine.playPlaylist(tracks, at);
    const items = plugin.Playlist.setPlaylistItems.mock.calls[0][0].items;
    return { tracks, items };
  }

  it('queues the whole playlist natively, preferring local files', async () => {
    const { items } = await start();
    expect(items.map((i: { assetUrl: string }) => i.assetUrl)).toEqual([
      'file:///data/audios/j1.mp3',
      'https://cdn.example/j2.mp3',
      'https://cdn.example/j3.mp3',
    ]);
    expect(new Set(items.map((i: { trackId: string }) => i.trackId)).size).toBe(3);
    expect(items[0].albumArt).toBe('file:///data/artwork-512.png');
    expect(plugin.Playlist.playTrackByIndex).toHaveBeenCalledWith({ index: 0 });
  });

  it('re-initializes the plugin before every playback on Android (restarts its position ticker)', async () => {
    await start();
    const initCalls = plugin.Playlist.initialize.mock.calls.length;
    const order = (fn: { mock: { invocationCallOrder: number[] } }) => fn.mock.invocationCallOrder.at(-1)!;
    expect(order(plugin.Playlist.initialize)).toBeLessThan(order(plugin.Playlist.setPlaylistItems));

    engine.play();
    await vi.waitFor(() => expect(plugin.Playlist.play).toHaveBeenCalled());
    expect(plugin.Playlist.initialize.mock.calls.length).toBe(initCalls + 1);
  });

  it('does not re-initialize the plugin on iOS', async () => {
    engine = create('ios');
    await vi.waitFor(() => expect(plugin.Playlist.addListener).toHaveBeenCalledTimes(2)); // both engines' init done
    plugin.Playlist.initialize.mockClear();
    await start();
    engine.play();
    await vi.waitFor(() => expect(plugin.Playlist.play).toHaveBeenCalled());
    expect(plugin.Playlist.initialize).not.toHaveBeenCalled();
  });

  it('percent-encodes the space in CDN chapter URLs (iOS < 17 URL(string:) rejects it)', async () => {
    const gn1 = { ...track('gn1', 1), url: 'https://cdn.example/GN/GN 1.mp3' };
    const { items } = await start([gn1]);
    expect(items[0].assetUrl).toBe('https://cdn.example/GN/GN%201.mp3');
  });

  it('keeps duplicate chapters as distinct queue entries', async () => {
    const { items } = await start([track('ps23', 23), track('ps23', 23)]);
    expect(items[0].trackId).not.toBe(items[1].trackId);
  });

  it('follows native track changes and play state', async () => {
    const { items, tracks } = await start();
    plugin.emit({
      msgType: RmxAudioStatusMessage.RMXSTATUS_TRACK_CHANGED,
      trackId: items[1].trackId,
      value: { currentItem: items[1], currentIndex: 1, hasNext: true, hasPrevious: true },
    });
    plugin.emit({ msgType: RmxAudioStatusMessage.RMXSTATUS_PLAYING, trackId: items[1].trackId, value: { currentPosition: 3, duration: 200 } });

    expect(engine.currentTrack$.value).toBe(tracks[1]);
    expect(engine.isPlaying$.value).toBe(true);
    expect(engine.timeUpdate$.value).toEqual({ currentTime: 3, duration: 200 });
    expect(engine.hasNext()).toBe(true);
    expect(engine.hasPrevious()).toBe(true);

    plugin.emit({ msgType: RmxAudioStatusMessage.RMXSTATUS_PAUSE, trackId: items[1].trackId, value: { currentPosition: 4, duration: 200 } });
    expect(engine.isPlaying$.value).toBe(false);
  });

  it('reports a chapter as ended only when it plays to completion', async () => {
    const { items, tracks } = await start();
    const ended: (Track | null)[] = [];
    engine.trackEnded$.subscribe(t => ended.push(t));

    plugin.emit({ msgType: RmxAudioStatusMessage.RMX_STATUS_SKIP_FORWARD, trackId: items[0].trackId, value: {} });
    expect(ended.filter(Boolean)).toEqual([]);

    plugin.emit({ msgType: RmxAudioStatusMessage.RMXSTATUS_COMPLETED, trackId: items[0].trackId, value: {} });
    expect(ended.filter(Boolean)).toEqual([tracks[0]]);
    expect(analytics.chapterCompleted).toHaveBeenCalledWith(tracks[0]);
  });

  it('ignores events from a previous playlist', async () => {
    const first = await start();
    plugin.Playlist.setPlaylistItems.mockClear();
    const second = await start([track('a1', 1), track('a2', 2)]);
    plugin.emit({
      msgType: RmxAudioStatusMessage.RMXSTATUS_TRACK_CHANGED,
      trackId: first.items[2].trackId,
      value: { currentItem: first.items[2], hasNext: false, hasPrevious: true },
    });
    expect(engine.currentTrack$.value).toBe(second.tracks[0]);
  });

  it('swaps a queued stream for the local file once it downloads (Android: right away)', async () => {
    const { tracks } = await start();
    local['j3'] = 'file:///data/audios/j3.mp3';
    downloaded.next(tracks[2]);
    await vi.waitFor(() => expect(plugin.Playlist.replaceItem).toHaveBeenCalled());
    const call = plugin.Playlist.replaceItem.mock.calls[0][0];
    expect(call.index).toBe(2);
    expect(call.item.assetUrl).toBe('file:///data/audios/j3.mp3');
  });

  describe('downloads finishing while on iOS', () => {
    const status = (msgType: number, trackId: string, currentPosition: number) =>
      plugin.emit({ msgType, trackId, value: { currentPosition, duration: 200 } });
    const { RMXSTATUS_PLAYING: PLAYING, RMXSTATUS_PAUSE: PAUSE, RMXSTATUS_PLAYBACK_POSITION: POSITION,
      RMXSTATUS_CANPLAY: CANPLAY, RMXSTATUS_TRACK_CHANGED: CHANGED } = RmxAudioStatusMessage;

    async function listening() {
      engine = create('ios');
      const started = await start();
      plugin.Playlist.setPlaylistItems.mockClear();
      vi.useFakeTimers();
      status(PLAYING, started.items[0].trackId, 0);
      status(POSITION, started.items[0].trackId, 12);
      return started;
    }
    function download(...tracks: Track[]) {
      for (const t of tracks) {
        local[t.id] = `file:///data/audios/${t.id}.mp3`;
        downloaded.next(t);
      }
    }

    it('rebuilds the queue once, when they go quiet, and goes on from the same point', async () => {
      const { tracks, items } = await listening();
      download(tracks[1]);
      await vi.advanceTimersByTimeAsync(2000);
      download(tracks[2]);
      await vi.advanceTimersByTimeAsync(3000);
      expect(plugin.Playlist.setPlaylistItems).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(10000);

      expect(plugin.Playlist.replaceItem).not.toHaveBeenCalled();
      expect(plugin.Playlist.setPlaylistItems).toHaveBeenCalledTimes(1);
      const call = plugin.Playlist.setPlaylistItems.mock.calls[0][0];
      expect(call.items.map((i: { assetUrl: string }) => i.assetUrl)).toEqual(
        ['j1', 'j2', 'j3'].map(id => `file:///data/audios/${id}.mp3`));
      expect(call.options).toEqual({ startPaused: false, retainPosition: true, playFromId: items[0].trackId });
    });

    it('does not show the chapter starting over, and seeks if the plugin lost the position', async () => {
      const { tracks, items } = await listening();
      download(tracks[1]);
      await vi.advanceTimersByTimeAsync(5000);
      const seen: number[] = [];
      engine.timeUpdate$.subscribe(t => seen.push(t.currentTime));
      status(PAUSE, items[0].trackId, 0);
      plugin.emit({ msgType: CHANGED, trackId: items[0].trackId, value: { currentItem: items[0], hasNext: true } });
      status(PLAYING, items[0].trackId, 0);
      status(POSITION, items[0].trackId, 1);
      await vi.advanceTimersByTimeAsync(0);
      expect(plugin.Playlist.seekTo).toHaveBeenCalledWith({ position: 12 });

      plugin.Playlist.seekTo.mockClear();
      status(POSITION, items[0].trackId, 13);
      await vi.advanceTimersByTimeAsync(0);
      expect(plugin.Playlist.seekTo).not.toHaveBeenCalled();
      expect(engine.timeUpdate$.value.currentTime).toBe(13);
      expect(seen.slice(0, 4).every(t => t === 12)).toBe(true);
    });

    it('leaves playback alone while the next chapter is not among them', async () => {
      const { tracks, items } = await listening();
      download(tracks[2]);
      await vi.advanceTimersByTimeAsync(10000);
      expect(plugin.Playlist.setPlaylistItems).not.toHaveBeenCalled();

      plugin.emit({ msgType: CHANGED, trackId: items[1].trackId, value: { currentItem: items[1], hasNext: true } });
      await vi.advanceTimersByTimeAsync(5000);
      expect(plugin.Playlist.setPlaylistItems).toHaveBeenCalledTimes(1);
    });

    it('never starts a paused player; play() brings them in', async () => {
      const { tracks, items } = await listening();
      status(PAUSE, items[0].trackId, 12);
      download(tracks[1], tracks[2]);
      await vi.advanceTimersByTimeAsync(10000);
      expect(plugin.Playlist.setPlaylistItems).not.toHaveBeenCalled();

      engine.play();
      await vi.advanceTimersByTimeAsync(0);
      expect(plugin.Playlist.setPlaylistItems).toHaveBeenCalledTimes(1);
      expect(plugin.Playlist.play).not.toHaveBeenCalled();
    });

    it('keeps the speed when the player only starts once the chapter is ready', async () => {
      const { items } = await listening();
      engine.setPlaybackRate(1.5);
      await vi.advanceTimersByTimeAsync(0);
      status(CANPLAY, items[0].trackId, 12);
      await vi.advanceTimersByTimeAsync(0);
      expect(plugin.Playlist.setPlaybackRate.mock.calls.map(c => c[0].rate)).toEqual([1.5, 1.5]);
    });
  });

  it('never swaps the item that is currently playing', async () => {
    const { tracks } = await start();
    local['j1'] = 'file:///data/audios/j1.mp3';
    downloaded.next(tracks[0]);
    await new Promise(r => setTimeout(r, 0));
    expect(plugin.Playlist.replaceItem).not.toHaveBeenCalled();
  });

  describe('playback speed', () => {
    const playing = (items: { trackId: string }[], i = 0) =>
      plugin.emit({ msgType: RmxAudioStatusMessage.RMXSTATUS_PLAYING, trackId: items[i].trackId, value: { currentPosition: 0, duration: 200 } });
    const paused = (items: { trackId: string }[], i = 0) =>
      plugin.emit({ msgType: RmxAudioStatusMessage.RMXSTATUS_PAUSE, trackId: items[i].trackId, value: { currentPosition: 5, duration: 200 } });
    const changedTo = (items: { trackId: string }[], i: number) =>
      plugin.emit({
        msgType: RmxAudioStatusMessage.RMXSTATUS_TRACK_CHANGED,
        trackId: items[i].trackId,
        value: { currentItem: items[i], hasNext: true, hasPrevious: true },
      });
    const rates = () => plugin.Playlist.setPlaybackRate.mock.calls.map(c => c[0].rate);

    it('sends a new speed to the native player while playing', async () => {
      const { items } = await start();
      playing(items);
      engine.setPlaybackRate(1.25);
      await vi.waitFor(() => expect(rates()).toEqual([1.25]));
    });

    it('re-applies the speed when the next chapter starts by itself', async () => {
      const { items } = await start();
      playing(items);
      engine.setPlaybackRate(1.5);
      await vi.waitFor(() => expect(rates()).toEqual([1.5]));

      changedTo(items, 1);
      await vi.waitFor(() => expect(rates()).toEqual([1.5, 1.5]));
    });

    it('re-applies the speed when playback resumes (iOS play() goes back to 1x)', async () => {
      engine = create('ios');
      const { items } = await start();
      playing(items);
      engine.setPlaybackRate(1.5);
      await vi.waitFor(() => expect(rates()).toEqual([1.5]));

      paused(items);
      playing(items);
      await vi.waitFor(() => expect(rates()).toEqual([1.5, 1.5]));
    });

    it('does not answer a repeated "playing" status with another speed change', async () => {
      const { items } = await start();
      engine.setPlaybackRate(1.5);
      playing(items);
      playing(items);
      playing(items);
      await new Promise(r => setTimeout(r, 0));
      // one from setPlaybackRate (Android takes it while paused), one from the start of playback
      expect(rates()).toEqual([1.5, 1.5]);
    });

    it('on iOS, holds a speed chosen while paused until playback starts (setting it would start the player)', async () => {
      engine = create('ios');
      const { items } = await start();
      engine.setPlaybackRate(1.5);
      await new Promise(r => setTimeout(r, 0));
      expect(rates()).toEqual([]);

      playing(items);
      await vi.waitFor(() => expect(rates()).toEqual([1.5]));
    });

    it('leaves the native player alone at normal speed', async () => {
      const { items } = await start();
      playing(items);
      changedTo(items, 1);
      await new Promise(r => setTimeout(r, 0));
      expect(rates()).toEqual([]);
    });
  });

  it('loadPlaylist queues the chapters and selects the first without playing', async () => {
    await engine.loadPlaylist([track('j1', 1), track('j2', 2)], 0);

    expect(plugin.Playlist.setPlaylistItems).toHaveBeenCalled();
    expect(plugin.Playlist.selectTrackByIndex).toHaveBeenCalledWith({ index: 0 });
    expect(plugin.Playlist.playTrackByIndex).not.toHaveBeenCalled();
    expect(engine.currentTrack$.value?.id).toBe('j1');
    expect(engine.isPlaying$.value).toBe(false);
  });

  it('maps player controls onto the plugin', async () => {
    const { items } = await start();
    plugin.emit({
      msgType: RmxAudioStatusMessage.RMXSTATUS_TRACK_CHANGED,
      trackId: items[0].trackId,
      value: { currentItem: items[0], hasNext: true, hasPrevious: false },
    });
    engine.next();
    engine.previous(); // no previous at index 0 → ignored
    engine.seekTo(42);
    await new Promise(r => setTimeout(r, 0));
    expect(plugin.Playlist.skipForward).toHaveBeenCalledTimes(1);
    expect(plugin.Playlist.skipBack).not.toHaveBeenCalled();
    expect(plugin.Playlist.seekTo).toHaveBeenCalledWith({ position: 42 });
  });

  describe('chapters chosen on Android Auto', () => {
    const book = [track('m1', 1), track('m2', 2), track('m3', 3)];
    const playing = (trackId: string) => plugin.emit({
      msgType: RmxAudioStatusMessage.RMXSTATUS_PLAYING, trackId, value: { currentPosition: 5, duration: 100 },
    });

    it('show up in the app, which then follows the car', async () => {
      const onQueue = vi.fn();
      engine.connectCar(async () => book, onQueue);
      await start();

      playing('car:40:2');
      await vi.waitFor(() => expect(engine.currentTrack$.value).toBe(book[1]));
      expect(onQueue).toHaveBeenCalledWith(book);
      expect(engine.isPlaying$.value).toBe(true);
      expect(engine.timeUpdate$.value.currentTime).toBe(5);

      plugin.emit({
        msgType: RmxAudioStatusMessage.RMXSTATUS_TRACK_CHANGED, trackId: 'car:40:3',
        value: { currentItem: { trackId: 'car:40:3' }, hasNext: false, hasPrevious: true },
      });
      expect(engine.currentTrack$.value).toBe(book[2]);
      expect(engine.hasNext()).toBe(false);
    });

    it('follow a reading plan too, day by day', async () => {
      const day = (id: string, chapter: number, planDay: number): Track =>
        ({ ...track(id, chapter), planId: 'a:b', planDay });
      // The same chapter on two days: told apart by the day.
      const days = [day('p1', 1, 2), day('p2', 2, 2), day('p1', 1, 3)];
      const resolve = vi.fn(async () => days);
      engine.connectCar(resolve, vi.fn());
      await start();

      playing('carplan:2:2:1:a:b');
      await vi.waitFor(() => expect(engine.currentTrack$.value).toBe(days[1]));
      expect(resolve).toHaveBeenCalledWith({ planId: 'a:b', startDay: 2 });

      const ended: (Track | null)[] = [];
      engine.trackEnded$.subscribe(t => ended.push(t));
      plugin.emit({ msgType: RmxAudioStatusMessage.RMXSTATUS_COMPLETED, trackId: 'carplan:2:2:1:a:b', value: {} });
      expect(ended.at(-1)).toBe(days[1]);
      plugin.emit({
        msgType: RmxAudioStatusMessage.RMXSTATUS_TRACK_CHANGED, trackId: 'carplan:2:3:0:a:b',
        value: { currentItem: { trackId: 'carplan:2:3:0:a:b' }, hasNext: false, hasPrevious: true },
      });
      expect(engine.currentTrack$.value).toBe(days[2]);
      expect(resolve).toHaveBeenCalledTimes(1);
    });

    it('wait for the Bible to load', async () => {
      let tracks: Track[] | undefined;
      const resolve = vi.fn(async () => tracks);
      engine.connectCar(resolve, vi.fn());
      await start();
      playing('car:40:1');
      await vi.waitFor(() => expect(resolve).toHaveBeenCalledTimes(1));
      await Promise.resolve();
      tracks = book;
      await vi.waitFor(() => {
        playing('car:40:1');
        expect(engine.currentTrack$.value).toBe(book[0]);
      });
    });

    it('do not come back while the app is replacing them', async () => {
      const resolve = vi.fn(async () => book);
      engine.connectCar(resolve, vi.fn());
      let release!: () => void;
      plugin.Playlist.setPlaylistItems.mockImplementationOnce(() => new Promise<void>(r => (release = r)) as never);
      const mine = [track('a1', 1)];
      const started = engine.playPlaylist(mine, 0);
      await vi.waitFor(() => expect(plugin.Playlist.setPlaylistItems).toHaveBeenCalled());
      playing('car:40:2');
      release();
      await started;
      expect(resolve).not.toHaveBeenCalled();
      expect(engine.currentTrack$.value).toBe(mine[0]);
    });
  });
});
