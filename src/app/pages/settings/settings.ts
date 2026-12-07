import { Component, OnInit, ChangeDetectorRef, DestroyRef, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DecimalPipe } from '@angular/common';
import { Router } from '@angular/router';
import {
  IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonContent, IonHeader, IonIcon,
  IonProgressBar, IonSpinner, IonTitle, IonToggle, IonToolbar, ModalController, ViewWillEnter,
} from '@ionic/angular';
import { dbPromise, AvailableSpace, getAllSavedBibles } from '../../storage/my-db';
import { TranslateService, TranslatePipe } from '@ngx-translate/core';

import { BibleService } from '../../services/bible.service';
import { AuthService } from '../../services/auth.service';
import { SyncService } from '../../services/sync.service';
import { NotificationsService } from '../../services/notifications.service';
import { CatalogService } from '../../services/catalog.service';
import { AudioDownloaderService } from '../../services/audio-downloader.service';
import { VoiceDownloadService } from '../../services/voice-download.service';
import { UiService } from '../../services/ui.service';
import { Bible } from '@arielaleksandrus/bible-picker';
import type { User } from 'firebase/auth';

import { ConfirmationDialog } from '../../confirmation-dialog/confirmation-dialog';
import { LanguageSelectorDialog, SwitchTexts } from '../../language-selector-dialog/language-selector-dialog';

import { environment } from '../../../environments/environment';
import { nativePlatform } from '../../utils/platform.util';
import { PreferencesService } from '../../services/preferences.service';
import {
  BibleCatalogEntry, BibleNarrator, catalogEntry, narratorChoices, versionsForLanguage,
} from '../../data/bible-catalog';

@Component({
  selector: 'app-settings',
  imports: [
    DecimalPipe, TranslatePipe,
    IonHeader, IonToolbar, IonTitle, IonContent, IonCard, IonCardHeader, IonCardTitle, IonCardContent,
    IonButton, IonIcon, IonProgressBar, IonSpinner, IonToggle,
  ],
  templateUrl: './settings.html',
  styleUrl: './settings.scss'
})
export class Settings implements ViewWillEnter {
  usedByAudiosMB: number = 0;
  usedByPlansMB: number = 0;
  usedByBiblesMB: number = 0;
  totalUsedMB: number = 0;
  availableMB: number = 0;
  percentageUsed: number = 0;

  version = environment.appVersion;

  loading = true;

  private availableSpace = new AvailableSpace();
  private bibleData?: Bible;

  currentLanguageName: string = "Português";
  languageMap = {
    "pt": "Português",
    "en": "English",
    "es": "Español",
    "zh": "中文 (Chinese)",
    "ja": "日本語 (Japanese)"
  };

  user: User | null = null;

  notifSubscribed = false;
  notifBusy = false;
  notifError: string | null = null;
  signingIn = false;
  deletingAccount = false;
  // Sign in with Apple: on the web and in the iOS app (App Store guideline
  // 4.8). The Android app offers Google only.
  readonly showAppleSignIn = nativePlatform() !== 'android';

  private prefs = inject(PreferencesService);
  autoplay = this.prefs.autoplay;
  /** Versions of the current language / voices of the current version. Each control shows only with two or more. */
  versions: BibleCatalogEntry[] = [];
  currentVersion?: BibleCatalogEntry;
  narrators: BibleNarrator[] = [];
  currentNarrator?: string;
  switchingVersion = false;
  switchingLanguage = false;
  /** Voices of the current version complete on the device. */
  downloadedVoices: string[] = [];
  /** A voice is being removed (its id). */
  removingVoice?: string;
  online = navigator.onLine;
  private voiceDownload = inject(VoiceDownloadService);

  constructor(
    private translate: TranslateService,
    private bibleServ: BibleService,
    private modals: ModalController,
    private ui: UiService,
    private router: Router,
    private downloader: AudioDownloaderService,
    private cdr: ChangeDetectorRef,
    public authServ: AuthService,
    private syncServ: SyncService,
    public notifServ: NotificationsService
  ) {
    this.notifSubscribed = this.notifServ.isSubscribed;

    // user$ is a BehaviorSubject, so subscribing here replays its current
    // value synchronously, before Angular has finished creating this
    // component's own view. Calling detectChanges() — an immediate,
    // synchronous re-check — from inside that replay re-enters Angular's
    // change detection while this view's own initial pass is still running,
    // which threw "ASSERTION ERROR: Should be run in update mode" on every
    // navigation to Settings (confirmed via repeated Home<->Settings
    // navigation in a real browser) and left that render half-applied —
    // this is what was behind the settings gear icon intermittently
    // rendering as raw clipped text after switching tabs. markForCheck()
    // just flags the view for the next cycle instead of forcing one now, so
    // it's safe to call from here (see AudioPlayer's ctor for the same
    // pattern). takeUntilDestroyed() additionally stops this from leaking a
    // subscriber (holding a dead view's ChangeDetectorRef) on every visit,
    // since Settings is recreated each time the route is entered.
    this.authServ.user$.pipe(takeUntilDestroyed()).subscribe(user => {
      this.user = user;
      this.cdr.markForCheck();
    });

    // The list of versions and narrators was updated from the CDN.
    inject(CatalogService).changed$.pipe(takeUntilDestroyed()).subscribe(() => {
      if (this.bibleData) this.useBible(this.bibleData);
    });
    // The version can also be switched from Home, and the narrator from the player.
    this.bibleServ.bibleChanged$.pipe(takeUntilDestroyed()).subscribe(bible => this.useBible(bible));
    this.prefs.narratorChanged$.pipe(takeUntilDestroyed()).subscribe(() => {
      this.currentNarrator = this.prefs.narratorFor(this.currentVersion);
      this.cdr.markForCheck();
    });
    const onLine = () => { this.online = navigator.onLine; this.cdr.markForCheck(); };
    window.addEventListener('online', onLine);
    window.addEventListener('offline', onLine);
    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('online', onLine);
      window.removeEventListener('offline', onLine);
    });
    // A full download ended: which voices are complete may have changed.
    this.bibleServ.downloadProgress$.pipe(takeUntilDestroyed()).subscribe(p => {
      if (p.status !== 'running' && p.context === 'full-bible') void this.refreshVoices();
    });
    this.prefs.autoplay$.pipe(takeUntilDestroyed()).subscribe(on => {
      this.autoplay = on;
      this.cdr.markForCheck();
    });

    let bibleJson = localStorage.getItem("selectedBible");
    if(!bibleJson) {
      void this.router.navigateByUrl('/home');
    }

    let selected = localStorage.getItem("selectedBible") || "";
    this.bibleServ.loadBibleVersion(selected.split("-")[0], selected.split("-")[1]).then(res => {
      if(res) {
        this.useBible(res);
      } else {
        void this.router.navigateByUrl('/home');
      }
    });

  }

  private useBible(bible: Bible) {
    this.bibleData = bible;
    const savedLang = bible.language?.split("-")[0]; // e.g. 'pt-br' -> 'pt'
    if(savedLang) {
      this.translate.use(savedLang);
    }
    //@ts-ignore
    this.currentLanguageName = this.languageMap[savedLang || "pt"] || "Português";
    this.versions = versionsForLanguage(bible.language || '');
    this.currentVersion = catalogEntry(bible.language || '', bible.version);
    this.narrators = narratorChoices(this.currentVersion);
    this.currentNarrator = this.prefs.narratorFor(this.currentVersion);
    this.cdr.markForCheck();
    void this.refreshVoices();
  }

  private async refreshVoices(): Promise<void> {
    const bible = this.bibleData;
    this.downloadedVoices = bible && this.narrators.length ? await this.bibleServ.narratorsDownloaded(bible) : [];
    this.cdr.markForCheck();
  }

  /** Offline, only a voice that is on the device can be chosen (the one in use always stays shown). */
  narratorDisabled(id: string): boolean {
    return !this.online && id !== this.currentNarrator && !this.downloadedVoices.includes(id);
  }

  /** There is a voice of this version that is not complete on the device yet. */
  get canDownloadAnotherVoice(): boolean {
    return this.narrators.some(n => !this.downloadedVoices.includes(n.id));
  }

  narratorLabel(id: string): string {
    return this.narrators.find(n => n.id === id)?.label ?? id;
  }

  /** Same dialog as Home's "Download the entire Bible": tick voices, see sizes. Progress shows on Home. */
  async downloadAnotherVoice() {
    if (!this.bibleData) return;
    const download = this.voiceDownload.chooseAndDownload(this.bibleData);
    void download.then(() => this.refreshVoices());
    // Started (not cancelled) when progress turns to running: say where to follow it.
    const sub = this.bibleServ.downloadProgress$.subscribe(p => {
      if (p.status === 'running' && p.context === 'full-bible') {
        sub.unsubscribe();
        void this.ui.toast(this.translate.instant('settings.voices.download_started'));
      }
    });
    void download.finally(() => sub.unsubscribe());
  }

  async removeVoice(id: string) {
    const bible = this.bibleData;
    if (!bible || !this.currentVersion || this.removingVoice) return;
    const ok = await this.ui.confirm(this.translate.instant('settings.voices.remove_confirm', { name: this.narratorLabel(id) }));
    if (!ok) return;
    this.removingVoice = id;
    this.cdr.markForCheck();
    try {
      await this.bibleServ.removeVoice(bible, id);
      await this.refreshVoices();
      // What plays should be on the device: move to another downloaded voice.
      const other = this.downloadedVoices.find(v => v !== id);
      if (id === this.currentNarrator && other) this.prefs.setNarrator(this.currentVersion, other);
      await this.calculateStorage();
    } finally {
      this.removingVoice = undefined;
      this.cdr.markForCheck();
    }
  }

  /** There is another version to switch to (see Home.canSwitchVersion). */
  get canSwitchVersion(): boolean {
    return this.versions.some(v => v !== this.currentVersion);
  }

  setAutoplay(on: boolean) {
    this.autoplay = on;
    this.prefs.setAutoplay(on);
  }

  // Downloads (if this device doesn't have it yet) and selects another
  // version of the same language. Versions already saved are kept, and no
  // language reset is involved. Audio chosen from now on uses the new one.
  async changeVersion(version: string) {
    const entry = this.versions.find(v => v.version === version);
    if (!entry || entry === this.currentVersion || this.switchingVersion) return;
    this.switchingVersion = true;
    this.cdr.markForCheck();
    try {
      const bible = await this.bibleServ.switchVersion(entry.lang, entry.version);
      if (!bible) await this.ui.alert(this.translate.instant('version.switch_failed'));
    } finally {
      this.switchingVersion = false;
      this.cdr.markForCheck();
    }
  }

  changeNarrator(narratorId: string) {
    if (!this.currentVersion) return;
    this.prefs.setNarrator(this.currentVersion, narratorId);
    this.currentNarrator = this.prefs.narratorFor(this.currentVersion);
  }

  // Tabs keep this page alive, so recompute storage every time it's shown
  // (chapters may have been downloaded or played since the last visit).
  ionViewWillEnter() {
    this.calculateStorage().then(() => {
      this.loading = false;
      this.cdr.detectChanges();
    });
  }

  /**
   * Choose another Bible: the ones already on the device are listed apart,
   * so going back to one is instant. Nothing is deleted; every page follows
   * the switch through bibleChanged$, and the interface changes language with it.
   */
  async switchLanguage() {
    if (this.switchingLanguage) return;
    const downloaded = (await getAllSavedBibles()).map(b => String(b.id));
    const current = localStorage.getItem('selectedBible') ?? undefined;
    const t = (key: string) => this.translate.instant(`settings.language.${key}`);
    const switchTexts: SwitchTexts = {
      title: t('switch_title'), downloaded: t('downloaded'), available: t('available'), cancel: t('cancel'),
    };
    const modal = await this.modals.create({
      component: LanguageSelectorDialog,
      cssClass: 'app-dialog',
      componentProps: { downloaded, current, switchTexts },
    });
    await modal.present();
    const { data: key } = await modal.onDidDismiss<string>();
    if (!key || key === current) return;

    const [lang, version] = key.split('-');
    this.switchingLanguage = true;
    this.cdr.markForCheck();
    try {
      const bible = await this.bibleServ.switchVersion(lang, version);
      if (!bible) await this.ui.alert(this.translate.instant('version.switch_failed'));
    } finally {
      this.switchingLanguage = false;
      this.cdr.markForCheck();
    }
  }

  async signIn(provider: 'google' | 'apple' = 'google') {
    this.signingIn = true;
    try {
      if (provider === 'apple') await this.authServ.signInWithApple();
      else await this.authServ.signInWithGoogle();
    } catch (err) {
      console.warn('Settings::signIn', err);
    } finally {
      this.signingIn = false;
      this.cdr.markForCheck();
    }
  }

  // Hold-to-confirm, then the OS sign-in sheet again (AuthService.deleteAccount).
  async deleteAccount() {
    const modal = await this.modals.create({ component: ConfirmationDialog, cssClass: 'app-dialog' });
    await modal.present();
    const { data: confirmed } = await modal.onDidDismiss<boolean>();
    if (confirmed !== true) return;

    this.deletingAccount = true;
    this.cdr.markForCheck();
    try {
      await this.authServ.deleteAccount(uid => this.syncServ.deleteRemoteData(uid));
      await this.ui.alert(this.translate.instant('settings.account.deleted'));
    } catch (err) {
      console.warn('Settings::deleteAccount', err);
      await this.ui.alert(this.translate.instant('settings.account.delete_failed'));
    } finally {
      this.deletingAccount = false;
      this.cdr.markForCheck();
    }
  }

  signOut() {
    this.authServ.signOut();
  }

  async toggleNotifications() {
    this.notifError = null;
    this.notifBusy = true;
    try {
      if (this.notifSubscribed) {
        await this.notifServ.unsubscribe();
        this.notifSubscribed = false;
      } else {
        await this.notifServ.subscribe(this.bibleData?.language || 'en');
        this.notifSubscribed = true;
      }
    } catch (err) {
      console.warn('Settings::toggleNotifications', err);
      this.notifError = 'permission';
    } finally {
      this.notifBusy = false;
      this.cdr.detectChanges();
    }
  }

  async calculateStorage() {
    // 1. Espaço disponível total (do dispositivo)
    this.availableMB = this.fixNumber(await this.availableSpace.inMB());

    // 2. Tamanho dos áudios baixados (IndexedDB na web, arquivos no app nativo)
    const audiosSize = await this.downloader.getDownloadedBytes();
    this.usedByAudiosMB = this.fixNumber(audiosSize / (1024 * 1024));
    const db = await dbPromise;

    // 3. Tamanho dos planos (store 'plans') – geralmente menos de 1 MB
    const plansTx = db.transaction('plans', 'readonly');
    const plansStore = plansTx.objectStore('plans');
    const allPlans = await plansStore.getAll();
    let plansSize = 0;
    for (const plan of allPlans) {
      plansSize += new Blob([JSON.stringify(plan)]).size;
    }
    this.usedByPlansMB = this.fixNumber(plansSize / (1024 * 1024));

    // 4. Tamanho das bíblias em texto - geralmente poucos Mb
    const biblesTx = db.transaction('bibles', 'readonly');
    const biblesStore = biblesTx.objectStore('bibles');
    const allBibles = await biblesStore.getAll();
    let biblesSize = 0;
    for(const bible of allBibles) {
      biblesSize += new Blob([JSON.stringify(bible)]).size;
    }
    this.usedByBiblesMB = this.fixNumber(biblesSize / (1024 * 1024));

    // 5. Total usado pelo app
    this.totalUsedMB = this.fixNumber(this.usedByAudiosMB + this.usedByPlansMB + this.usedByBiblesMB);

    // 6. Porcentagem usada (baseado no disponível)
    if (this.availableMB > 0) {
      this.percentageUsed = this.fixNumber(Math.min(100, Math.round((this.totalUsedMB / (this.totalUsedMB + this.availableMB)) * 100)));
    }
  }

  fixNumber(n: number, decimals: number = 2): number {
    return Number(n.toFixed(decimals));
  }

  async clearAllAudios() {
    const modal = await this.modals.create({ component: ConfirmationDialog, cssClass: 'app-dialog' });
    await modal.present();
    const { data: result } = await modal.onDidDismiss<boolean>();
    if (result !== true) return;

    await this.downloader.clearAll();
    await this.calculateStorage();
    this.cdr.detectChanges();
    await this.ui.alert('Pronto/Done/Listo/好了');
  }
}
