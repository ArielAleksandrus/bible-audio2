import { ChangeDetectorRef, Component, DestroyRef, Input, OnInit, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BibleCatalogEntry, LANGUAGE_NAMES, LanguageOption, catalogEntry, languageOptions } from '../data/bible-catalog';
import { CatalogService } from '../services/catalog.service';
import { IonButton, IonIcon, IonItem, IonLabel, IonList, IonSpinner, ModalController } from '@ionic/angular';

/** How long the picker waits for catalog.json before offering the bundled list. */
const CATALOG_WAIT_MS = 5000;

/**
 * Texts of the version step, in the language just chosen: the app's
 * translations are not loaded yet at this point.
 */
const VERSION_STEP: Readonly<Record<string, { title: string; back: string }>> = {
  pt: { title: 'Escolha a versão da Bíblia', back: 'Voltar' },
  en: { title: 'Choose the Bible version', back: 'Back' },
  es: { title: 'Elige la versión de la Biblia', back: 'Volver' },
  zh: { title: '选择圣经版本', back: '返回' },
  ja: { title: '聖書の訳を選んでください', back: '戻る' },
};

/** Texts of the "switch language" mode, already translated by the opener. */
export interface SwitchTexts {
  title: string;
  downloaded: string;
  available: string;
  cancel: string;
}

/** A Bible already on the device, as listed apart from the others. */
export interface SavedOption {
  key: string;
  name: string;
  entry: BibleCatalogEntry;
}

/**
 * First-run (and Settings' "switch language") picker. In the switch mode the
 * Bibles already on the device come first, apart, and the others follow in
 * alphabetical order. The language comes first; a
 * language with two or more versions then asks which one. Dismisses with
 * e.g. `'pt-ara'`, and only once a version is chosen.
 *
 * The list stays hidden until catalog.json has been tried, so a first open
 * does not offer only the bundled language. If that check fails or takes
 * too long, the bundled list is the fallback; a late reply still replaces it.
 */
@Component({
  selector: 'app-language-selector-dialog',
  templateUrl: './language-selector-dialog.html',
  styleUrl: './language-selector-dialog.scss',
  imports: [IonList, IonItem, IonLabel, IonSpinner, IonButton, IonIcon],
})
export class LanguageSelectorDialog implements OnInit {
  private modalCtrl = inject(ModalController);
  private catalog = inject(CatalogService);
  private cdr = inject(ChangeDetectorRef);
  private destroyRef = inject(DestroyRef);

  /** Bibles saved on this device, e.g. ['pt-otb', 'en-otb']; set by the opener. */
  @Input() downloaded: string[] = [];
  /** The Bible in use, e.g. 'pt-otb': marked, and choosing it just closes. */
  @Input() current?: string;
  /** Opened from Settings: texts in the app's language, and a way out without choosing. */
  @Input() switchTexts?: SwitchTexts;

  loading = false;

  /** The Bibles already on the device (switch mode). */
  saved: SavedOption[] = [];

  /** Spinner: the CDN list is not in yet, and the fallback is not offered yet. */
  waiting = true;

  /** Languages with at least one version that is not hidden. */
  options: LanguageOption[] = [];

  /** The language whose versions are being shown; undefined on the language step. */
  language?: LanguageOption;

  constructor() {
    this.catalog.changed$.pipe(takeUntilDestroyed()).subscribe(() => this.apply());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>(resolve => {
      timer = setTimeout(resolve, CATALOG_WAIT_MS);
    });
    this.destroyRef.onDestroy(() => clearTimeout(timer));
    void Promise.race([this.catalog.whenReady(), timeout]).then(() => {
      clearTimeout(timer);
      if (this.destroyRef.destroyed) return;
      this.waiting = false;
      this.apply();
    });
  }

  ngOnInit() {
    this.apply();
  }

  get versionStep() {
    return VERSION_STEP[this.language?.lang ?? ''] ?? VERSION_STEP['en'];
  }

  /** Re-read the catalog. A language that disappeared returns to the first step. */
  private apply() {
    const keys = new Set(this.downloaded);
    this.saved = this.downloaded.flatMap(key => {
      const [lang, version] = key.split('-');
      const entry = catalogEntry(lang, version);
      return entry ? [{ key, name: LANGUAGE_NAMES[entry.lang] ?? entry.lang, entry }] : [];
    });
    const all = languageOptions();
    this.options = keys.size === 0 ? all : all
      .map(o => ({ ...o, versions: o.versions.filter(v => !keys.has(`${v.lang}-${v.version}`)) }))
      .filter(o => o.versions.length > 0)
      .sort((a, b) => a.name.localeCompare(b.name));
    if (this.language) this.language = this.options.find(o => o.lang === this.language!.lang);
    this.cdr.markForCheck();
  }

  chooseLanguage(option: LanguageOption) {
    if (option.versions.length === 1) this.select(option.versions[0]);
    else this.language = option;
  }

  backToLanguages() {
    this.language = undefined;
  }

  cancel() {
    void this.modalCtrl.dismiss(undefined, 'cancel');
  }

  select(entry: BibleCatalogEntry) {
    this.loading = true;
    void this.modalCtrl.dismiss(`${entry.lang}-${entry.version}`, 'selected');
  }
}
