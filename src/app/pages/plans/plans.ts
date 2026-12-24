import { Component, ChangeDetectorRef, DestroyRef, ViewChild, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, NavigationEnd, Router } from '@angular/router';
import { TranslateService, TranslatePipe } from '@ngx-translate/core';
import {
  IonButton, IonButtons, IonCard, IonCardContent, IonCardHeader, IonCardSubtitle, IonCardTitle,
  IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonList, IonProgressBar, IonSegment, IonSegmentButton,
  IonTitle, IonToolbar,
  ModalController,
} from '@ionic/angular';

import { AudioDownloaderService } from '../../services/audio-downloader.service';
import { AudioService } from '../../services/audio.service';
import { BibleService } from '../../services/bible.service';
import { PlanService } from '../../services/plan.service';
import { AnalyticsService } from '../../services/analytics.service';
import { SyncService } from '../../services/sync.service';
import { InAppBrowserWarningService } from '../../services/in-app-browser-warning.service';
import { UiService } from '../../services/ui.service';
import { PlanSort, PreferencesService } from '../../services/preferences.service';
import { PlanStats, PlanStatsService } from '../../services/plan-stats.service';
import { PlanProgressService } from '../../services/plan-progress.service';

import { combineLatest } from 'rxjs';

import { Plan, DailyGoal } from '../../models/plan';
import { Track } from '../../models/track';
import { SamplePlan } from '../../data/my-plans';
import { PENDING_BIBLE_LINK, PENDING_PLAN_LINK, planText } from '../../utils/plan-text';

import { Bible } from '@arielaleksandrus/bible-picker';

import { ConfirmationDialog } from '../../confirmation-dialog/confirmation-dialog';


const PRELOAD_DAYS = 7;
/** Days per page in the current plan's day list (a week at a time). */
const PAGE_SIZE = 7;
/** Plans per page in the "started", "available" and "completed" lists. */
const LIST_PAGE_SIZE = 5;

export type PlanTab = 'started' | 'available' | 'completed';

@Component({
  selector: 'app-plans',
  imports: [
    TranslatePipe,
    IonHeader, IonToolbar, IonTitle, IonButtons, IonButton, IonIcon, IonContent, IonList, IonItem,
    IonLabel, IonProgressBar, IonCard, IonCardHeader, IonCardTitle, IonCardSubtitle, IonCardContent,
    IonSegment, IonSegmentButton,
  ],
  templateUrl: './plans.html',
  styleUrl: './plans.scss',
})
export class Plans {
  availablePlans: Plan[] = [];
  startedPlans: Plan[] = [];
  completedPlans: Plan[] = [];
  completionCounts: Record<string, number> = {};
  /** When each plan was last finished (ms since epoch), where known. */
  completionDates: Record<string, number> = {};

  readonly tabs: PlanTab[] = ['started', 'available', 'completed'];
  /** The tab the user picked; until then, "in progress" when there is one, else "available". */
  private chosenTab: PlanTab | null = null;
  completedPage = 0;
  /** The plan a shared link points at (?plan=<id>), shown highlighted in "available". */
  highlightedPlanId?: string;
  private linkedPlanId?: string;
  private route = inject(ActivatedRoute);

  currentPlan?: Plan;
  currentDay: number = 1;
  stoppedAt: {day: number, portionIdx: number} = {day: 0, portionIdx: 0};

  bibleData?: Bible;

  tracks: Track[] = [];
  curTrackIdx: number = 0;

  readonly pageSize = PAGE_SIZE;
  pageIndex = 0;

  @ViewChild(IonContent) private content?: IonContent;

  // ---- "started" / "available" lists: sorting, 5 per page ----

  readonly listPageSize = LIST_PAGE_SIZE;
  readonly sortModes: PlanSort[] = ['days', 'alpha', 'listens'];
  /** null = no preference: started plans by most recent use, available plans in catalog order. */
  sortMode: PlanSort | null = null;
  startedPage = 0;
  availablePage = 0;
  /** Global counters per plan; null until fetched, and if the fetch failed. */
  stats: Record<string, PlanStats> | null = null;
  /** Long descriptions the user tapped open (collapsed to 3 lines otherwise). */
  private expanded = new Set<string>();

  private prefs = inject(PreferencesService);
  private planStats = inject(PlanStatsService);
  private planProgress = inject(PlanProgressService);
  private destroyRef = inject(DestroyRef);
  /** A plan whose playback was asked for and hasn't begun yet (see countListenWhenPlaybackStarts). */
  private pendingListen?: string;

  get activeTab(): PlanTab {
    return this.chosenTab ?? (this.startedPlans.length > 0 ? 'started' : 'available');
  }
  selectTab(tab: PlanTab | string | number | undefined) {
    if (tab === 'started' || tab === 'available' || tab === 'completed') this.chosenTab = tab;
  }

  /**
   * Every plan finished at least once — a history, apart from the plan's
   * progress: restarting a plan begins a new run and it stays listed here.
   * Most recently finished first, unless a sort is chosen.
   */
  get completedList(): Plan[] {
    const byId = new Map<string, Plan>();
    // Catalog copies first (clean texts), then saved ones for plans no longer in the catalog.
    for (const plan of [...this.availablePlans, ...this.startedPlans, ...this.completedPlans])
      if (!byId.has(plan.id)) byId.set(plan.id, plan);
    const finished = [...byId.values()].filter(plan =>
      this.completionCount(plan) > 0 || this.completedPlans.some(p => p.id === plan.id));
    const when = (plan: Plan) => this.completionDates[plan.id]
      ?? this.completedPlans.find(p => p.id === plan.id)?.updatedAt ?? 0;
    finished.sort((a, b) => when(b) - when(a));
    return this.sorted(finished);
  }

  /** The date it was last finished, in the app's language; empty when unknown. */
  lastCompletedOn(plan: Plan): string {
    const at = this.completionDates[plan.id] ?? this.completedPlans.find(p => p.id === plan.id)?.updatedAt;
    return at ? new Date(at).toLocaleDateString(this.translate.currentLang || undefined) : '';
  }

  /** The plans of the tab being shown. */
  get activeList(): Plan[] {
    const tab = this.activeTab;
    return tab === 'started' ? this.startedPlans : tab === 'available' ? this.availablePlans : this.completedList;
  }

  isInProgress(plan: Plan): boolean {
    return this.startedPlans.some(p => p.id === plan.id);
  }

  get sortedStarted(): Plan[] { return this.sorted(this.startedPlans); }
  get sortedAvailable(): Plan[] { return this.sorted(this.availablePlans); }

  /** The list in the chosen order. Ties, and "most listened" without stats, keep the list's own order. */
  private sorted(plans: Plan[]): Plan[] {
    const mode = this.sortMode;
    if (!mode) return plans;
    const copy = [...plans]; // Array.prototype.sort is stable
    if (mode === 'days') {
      copy.sort((a, b) => b.days - a.days);
    } else if (mode === 'alpha') {
      const lang = this.translate.currentLang || undefined;
      copy.sort((a, b) =>
        this.planText(a, 'title').localeCompare(this.planText(b, 'title'), lang, { sensitivity: 'base' }));
    } else if (this.stats) {
      const listens = (p: Plan) => this.stats?.[p.id]?.listens ?? 0;
      copy.sort((a, b) => listens(b) - listens(a));
    }
    return copy;
  }

  /** Tapping the active mode again clears it (back to the default order). */
  setSort(mode: PlanSort) {
    this.sortMode = this.sortMode === mode ? null : mode;
    this.prefs.setPlanSort(this.sortMode);
    this.startedPage = this.availablePage = this.completedPage = 0;
  }

  pageCountOf(plans: Plan[]): number {
    return Math.ceil(plans.length / LIST_PAGE_SIZE);
  }

  /** One page of a list; a page index past the end (the list shrank) shows the last page. */
  pageOf(plans: Plan[], page: number): Plan[] {
    const last = Math.max(0, this.pageCountOf(plans) - 1);
    const start = Math.min(page, last) * LIST_PAGE_SIZE;
    return plans.slice(start, start + LIST_PAGE_SIZE);
  }

  clampPage(plans: Plan[], page: number): number {
    return Math.max(0, Math.min(page, this.pageCountOf(plans) - 1));
  }

  isExpanded(key: string): boolean { return this.expanded.has(key); }
  toggleExpanded(key: string) {
    if (!this.expanded.delete(key)) this.expanded.add(key);
  }

  get pageCount(): number {
    return this.currentPlan ? Math.ceil(this.currentPlan.goals.length / this.pageSize) : 0;
  }

  get pagedGoals(): DailyGoal[] {
    if (!this.currentPlan) return [];
    const start = this.pageIndex * this.pageSize;
    return this.currentPlan.goals.slice(start, start + this.pageSize);
  }

  goToPage(index: number) {
    this.pageIndex = Math.max(0, Math.min(index, this.pageCount - 1));
  }

  constructor(private planServ: PlanService,
    private dlServ: AudioDownloaderService,
    private bibleServ: BibleService,
    private audioService: AudioService,
    private cdr: ChangeDetectorRef,
    private modals: ModalController,
    private ui: UiService,
    private router: Router,
    private translate: TranslateService,
    private analytics: AnalyticsService,
    private syncServ: SyncService,
    private inAppBrowserWarning: InAppBrowserWarningService
  ) {

    this.sortMode = this.prefs.planSort;
    // Another version of the language was chosen: plan audio follows it.
    this.bibleServ.bibleChanged$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(bible => {
      this.bibleData = bible;
      this.cdr.markForCheck();
    });

    // The tab page is kept alive: when it was first opened before a language
    // was chosen, the Bible is loaded on the way back instead of leaving the
    // page empty. (ionViewWillEnter doesn't fire then: the page never entered.)
    this.router.events.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(event => {
      if(event instanceof NavigationEnd && event.urlAfterRedirects.startsWith('/plans')
         && !this.bibleData && localStorage.getItem("selectedBible")) this.loadBible();
    });

    if(!localStorage.getItem("selectedBible")) {
      // A shared plan link opened before choosing a language: Home takes the
      // user back to the plan once the language is chosen.
      // From the navigation itself: when a link opens the installed app, the
      // address bar hasn't changed yet at this point.
      const query = this.router.currentNavigation()?.extractedUrl.queryParamMap;
      const linked = query?.get('plan');
      if(linked) localStorage.setItem(PENDING_PLAN_LINK, linked);
      const bible = query?.get('bible');
      if(bible) localStorage.setItem(PENDING_BIBLE_LINK, bible);
      void this.router.navigateByUrl('/home');
      return;
    }
    this.loadBible();
  }

  private loadBible() {
    const selected = localStorage.getItem("selectedBible") || "";
    this.bibleServ.loadBibleVersion(selected.split("-")[0], selected.split("-")[1]).then(res => {
      if(res) {
        this.bibleData = res;
        const savedLang = this.bibleData.language?.split("-")[0]; // e.g. 'pt-br' -> 'pt'
        if(savedLang) {
          this.translate.use(savedLang);
        }
        this.cdr.markForCheck();
      } else {
        void this.router.navigateByUrl('/home');
      }
    });
  }

  // Plan title/author/description come from the plan JSON in a single base language.
  // Translations for them (when available) live in the i18n files under
  // plan_content.<planId>.<field>; if no translation exists for the current
  // language, the original text from the plan is used.
  planText(plan: Plan | undefined, field: 'title' | 'author' | 'description'): string {
    return planText(this.translate, plan, field);
  }

  completionCount(plan: Plan): number {
    return this.completionCounts[plan.id] || 0;
  }

  daysCompleted(plan: Plan): number {
    return plan.days - (plan.daysRemaining ?? 0);
  }

  ngOnInit() {
    this._loadPlans();

    // Landing on this page is itself a moment worth reminding the user
    // about, even if they dismissed the warning earlier elsewhere.
    this.inAppBrowserWarning.showNow();


    // Chapters are marked by PlanProgressService, open page or not; this
    // only shows the new progress.
    this.planProgress.planUpdated$.pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(plan => this.showProgress(plan));
    this.planProgress.completionCounted$.pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(({ planId, count }) => {
        this.completionCounts[planId] = count;
        this.completionDates[planId] = Date.now();
        this.cdr.markForCheck();
      });

    // Refresh the lists if a cross-device merge lands while this page is open.
    this.syncServ.syncCompleted$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      void this.refreshOpenPlan();
      this._loadPlans();
    });

    this.countListenWhenPlaybackStarts();

    // A shared link (?plan=<id>): show that plan once the lists are loaded.
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(params => {
      const id = params.get('plan');
      if (!id) return;
      this.linkedPlanId = id;
      this.showLinkedPlan();
    });

    // Only "most listened" needs these. If they can't be fetched the page
    // works the same and that order falls back to the catalog's.
    void this.planStats.fetchAll().then(stats => {
      this.stats = stats;
      this.cdr.markForCheck();
    });
  }

  /**
   * A "listen" is counted when audio really starts after the user asked to
   * hear a plan (start a plan, or the play button of a day) — once per
   * request. Not on resume, not when a plan is only opened, and not for the
   * chapters that follow by themselves: the request is forgotten as soon as
   * it is counted.
   *
   * Both streams are watched because the player reports "playing" a moment
   * before it reports which chapter: at that instant the current track can
   * still be the previous playlist's. The request simply stays pending until
   * one of this plan's own chapters is the one playing.
   */
  private countListenWhenPlaybackStarts() {
    combineLatest([this.audioService.isPlaying$, this.audioService.currentTrack$])
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(([playing, current]) => {
        if (!playing || !current || !this.pendingListen) return;
        if (!this.tracks.some(t => t.id === current.id)) return;
        const planId = this.pendingListen;
        this.pendingListen = undefined;
        this.planStats.countListen(planId);
      });
  }

  setGoalCompleted(goal: DailyGoal, completed: boolean) {
    if(!this.currentPlan)
      return;
    goal.completed = completed;
    for(let portion of goal.portions)
      portion.completed = completed;

    // Only an explicit reset of this day may unmark its chapters.
    void this.planProgress.saveProgress(this.currentPlan, completed ? {} : { resetDays: [goal.day] });
  }

  /** A plan's progress was saved (a chapter heard to its end, or a day ticked): show it. */
  private showProgress(plan: Plan) {
    const open = this.currentPlan;
    if(open && open.id === plan.id && open !== plan) {
      const dayDone = plan.goals.find(goal => goal.day === this.currentDay)?.completed;
      const wasDone = open.goals.find(goal => goal.day === this.currentDay)?.completed;
      Object.assign(open, plan);
      // The day being listened to was just finished: move on to the next one.
      if(dayDone && !wasDone) {
        const next = plan.goals.find(goal => goal.day > this.currentDay);
        if(next) this.currentDay = next.day;
      }
    }
    this._loadPlans();
    this.cdr.markForCheck();
  }

  /** The open plan as a sync left it: another device may have unmarked a day or started it over. */
  private async refreshOpenPlan() {
    const open = this.currentPlan;
    const stored = open && await this.planServ.get(open.id);
    if(!stored || this.currentPlan !== open) return;
    // A new object, not a change to the old one: that one may be on its way to be saved.
    this.currentPlan = stored;
    this.cdr.markForCheck();
  }

  /**
   * The plan of a shared link: opened when the user already follows it,
   * otherwise its card is shown highlighted in "available", ready to start.
   * Waits for the catalog when it hasn't loaded yet.
   */
  private showLinkedPlan() {
    const id = this.linkedPlanId;
    if (!id) return;
    const started = this.startedPlans.find(p => p.id === id);
    if (started) {
      this.linkedPlanId = undefined;
      this.openStartedPlan(started);
      this.clearPlanParam();
      return;
    }
    const index = this.sortedAvailable.findIndex(p => p.id === id);
    if (index < 0) return;
    this.linkedPlanId = undefined;
    this.chosenTab = 'available';
    this.availablePage = Math.floor(index / LIST_PAGE_SIZE);
    this.highlightedPlanId = id;
    this.cdr.detectChanges();
    setTimeout(() => document.getElementById(`plan-card-${id}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 150);
    this.clearPlanParam();
  }

  /** Drops ?plan= from the address so going back or reloading doesn't show it again. */
  private clearPlanParam() {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { plan: null },
      queryParamsHandling: 'merge', replaceUrl: true });
  }

  /////////// START, RESUME, OPEN AND CLOSE PLANS ////////////

  setPlan(plan?: Plan) {
    if(!plan) {
      this.currentPlan = undefined;
      this.pageIndex = 0;
      return;
    }

    this.currentPlan = plan;
    // Saved along with the plan's next progress update (or right away when
    // opened/resumed from the started list — see useStartedPlan()).
    plan.lastUsedAt = Date.now();
    this.sortStartedPlans();
    this.stoppedAt = this.planServ.stoppedAt(plan);
    // A plan fresh from fetchPlans() (start of a new plan) has no
    // daysRemaining yet — daysCompleted() falls back to 0 via `?? 0`,
    // which reads as "days - 0 = every day already completed". Set it
    // here so it's correct from the moment a plan is opened/started, not
    // just after the first progress save.
    this.currentPlan.daysRemaining = this.currentPlan.days + 1 - this.stoppedAt.day;
    if(this.stoppedAt) {
      this.currentDay = this.stoppedAt.day;
      this.curTrackIdx = this.stoppedAt.portionIdx;
    }

    this.scrollToTop();
  }

  private scrollToTop() {
    // Delay slightly so the plan header has rendered first.
    setTimeout(() => void this.content?.scrollToTop(300), 30);
  }

  async deletePlan(plan: Plan) {
    const modal = await this.modals.create({ component: ConfirmationDialog, cssClass: 'app-dialog' });
    await modal.present();
    const { data: result } = await modal.onDidDismiss<boolean>();
    if(result === true) {
      if (this.currentPlan?.id === plan.id) this.setPlan(undefined);
      await this.planServ.delete(plan.id);
      this._loadPlans();
    }
  }

  startPlan(plan: Plan) {
    // A new run: nothing heard yet, even when started again from "Concluídos".
    for (const goal of plan.goals) {
      goal.completed = false;
      for (const portion of goal.portions) portion.completed = false;
    }
    delete plan.stoppedAt;
    plan.startedAt = new Date().toISOString();
    plan.status = "started";
    this.chosenTab = 'started';
    this.planServ.get(plan.id).then(res => {
      if(res && res.status !== "completed") {
        void this.ui.alert("Plano já iniciado. Caso queira recomeçá-lo, remova-o antes de adicionar novamente");
        return;
      } else {
        // Not started, or finished at 100%: (re)start from scratch.
        this.planServ.save(plan, { restart: true }).then(_ => {
          this.openPlan(plan, 1);
        });
        this.analytics.planStarted(plan.id);
        this.planStats.countStart(plan.id);
      }
    });
    this.openPlan(plan);
    // Starting a plan plays its first day only if "play on selection" is on;
    // otherwise the day is left ready in the player.
    this.currentDay = plan.goals[0].day;
    this.pendingListen = plan.id;
    void this.play(false);
  }

  openPlan(plan: Plan, day?: number) {
    this.setPlan(plan);
    if(day) {
      this.currentDay = day;
      this.curTrackIdx = 0;
    }

    this._goToStoppedAt(plan);
  }

  closePlan() {
    this.setPlan(undefined);
  }

  /** "Abrir" on a started plan: open it and remember it as the most recently used. */
  openStartedPlan(plan: Plan) {
    this.openPlan(plan);
    void this.planServ.save(plan);
  }

  resumePlan(plan: Plan) {
    this.setPlan(plan);
    void this.planServ.save(plan);
    this._goToStoppedAt(plan);
    // Same as starting one: plays by itself only with "play on selection" on.
    // A resume is not a new listen.
    this.pendingListen = undefined;
    void this.play(false);
  }

  /** Show the page of days that contains where the user stopped (or the day just opened). */
  private _goToStoppedAt(plan: Plan) {
    const day = this.currentDay || plan.stoppedAt?.day || 1;
    this.goToPage(Math.floor((Math.max(1, day) - 1) / this.pageSize));
  }
  //////////////////////////////////////////////////


  //////////////// PLAYING FUNCTIONS ////////////////////
  /** The play button of a day: an explicit request, so it plays whatever the "play on selection" setting says. */
  playGoal(goal: DailyGoal) {
    this.currentDay = goal.day;
    // Start at the day's first chapter not yet completed (the first one when
    // all are done, to listen again) — not at an index left over from opening.
    const pending = goal.portions.findIndex(p => !p.completed);
    this.curTrackIdx = pending >= 0 ? pending : 0;
    this.pendingListen = this.currentPlan?.id;
    void this.play(true);
  }

  async prepareToPlay(): Promise<void> {
    if(!this.currentPlan) {
      console.error("Plans::prepareToPlay", "currentPlan is not set");
      void this.ui.alert("Erro");
      return;
    }
    this.tracks = await this.buildTracks(this.currentPlan, this.currentDay, PRELOAD_DAYS);
  }

  /**
   * @param explicit true for the user's own tap on a play button. false for
   *   a selection (start/resume a plan), which only plays by itself when the
   *   "play on selection" setting is on.
   */
  async play(explicit = true) {
    await this.prepareToPlay();
    const start = this.tracks[this.curTrackIdx] ?? this.tracks[0];
    if (!start) {
      console.error("Plans::play", "no tracks to play");
      return;
    }
    this.inAppBrowserWarning.armForNextPlay();
    await this.dlServ.download(start);
    // if we await here, next lines will only run once audio playback is completed.
    if (explicit) void this.audioService.playPlaylist(this.tracks, this.curTrackIdx);
    else void this.audioService.openPlaylist(this.tracks, this.curTrackIdx);

    this.dlServ.downloadTracks(this.tracks).then(_ => {});

  }
  //////////////////////////////////////////////////////



  async buildTracks(plan: Plan, day: number, preloadDays: number = 0): Promise<Track[]> {
    if(!this.bibleData) return [];

    let tracks: Track[] = await this.bibleServ.genDailyPlanTracks(this.bibleData, plan, day);
    if(preloadDays > 0) {
      for(let i = 1; i <= preloadDays; i++) {
        if(day + i > plan.days) { // we have already preloaded the end of the plan
          break;
        } else {
          let preloaded = await this.bibleServ.genDailyPlanTracks(this.bibleData, plan, day + i);
          tracks = [...tracks, ...preloaded];
        }
      }

    }
    return tracks;
  }


  /** Most recently used first; plans never opened since this existed fall back to their last save/start. */
  private sortStartedPlans() {
    const lastUse = (p: Plan) =>
      p.lastUsedAt ?? p.updatedAt ?? (p.startedAt ? Date.parse(p.startedAt) || 0 : 0);
    this.startedPlans.sort((a, b) => lastUse(b) - lastUse(a));
  }

  private _loadPlans() {
    Promise.all([this.planServ.getAllCompletionCounts(), this.planServ.getAllCompletionDates()])
      .then(([counts, dates]) => {
        this.completionCounts = counts;
        this.completionDates = dates;
        this.cdr.detectChanges();
      });

    this.planServ.getAll().then(plans => {
      this.availablePlans = [];
      this.startedPlans = [];
      this.completedPlans = [];
      if(plans) {
        for(let plan of plans) {
          if(plan.status == "started" || plan.status == "late") {
            if(!plan.stoppedAt) {
              plan.stoppedAt = this.planServ.stoppedAt(plan);
            }
            plan.daysRemaining = plan.days + 1 - plan.stoppedAt.day;
            this.startedPlans.push(plan);
          } else if(plan.status == "completed") {
            this.completedPlans.push(plan);
          }
        }
      }
      this.sortStartedPlans();
      this.planServ.fetchPlans().then(res => {
        res.push(SamplePlan);
        for(let plan of res) {
          // do not include to Available Plans the ones that are already started
          if(!this.startedPlans.find(item => item.id === plan.id)) {
            this.availablePlans.push(plan);
          }
        }
        this.cdr.detectChanges();
        this.showLinkedPlan();
      });
    });
  }

}
