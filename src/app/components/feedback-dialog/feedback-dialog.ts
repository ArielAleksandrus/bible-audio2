import { Component, Input, OnInit, computed, inject, signal } from '@angular/core';
import { IonButton, IonIcon, ModalController } from '@ionic/angular';
import { TranslatePipe } from '@ngx-translate/core';

export type FeedbackKind = 'bug' | 'feedback';
export type FeedbackAbout = 'chapter' | 'app';
export interface FeedbackDraft {
  kind: FeedbackKind;
  about: FeedbackAbout;
  text: string;
}

export const FEEDBACK_TEXT_MAX = 4000;

/**
 * The "report a problem / send feedback" form (FeedbackService opens it):
 * problem or feedback, about this chapter or the app in general, and the
 * text. Dismisses with the draft, or with nothing when cancelled.
 */
@Component({
  selector: 'app-feedback-dialog',
  templateUrl: './feedback-dialog.html',
  styleUrl: './feedback-dialog.scss',
  imports: [IonButton, IonIcon, TranslatePipe],
})
export class FeedbackDialog implements OnInit {
  /** The chapter "this chapter" means (e.g. "Salmos 1"); without it, only "the app" can be picked. */
  @Input() chapterLabel?: string;

  private readonly modals = inject(ModalController);

  readonly max = FEEDBACK_TEXT_MAX;
  readonly kind = signal<FeedbackKind>('bug');
  readonly about = signal<FeedbackAbout>('app');
  readonly text = signal('');
  readonly canSend = computed(() => this.text().trim().length > 0);

  ngOnInit() {
    if (this.chapterLabel) this.about.set('chapter');
  }

  setText(value: string) {
    this.text.set(value.slice(0, FEEDBACK_TEXT_MAX));
  }

  close() {
    void this.modals.dismiss();
  }

  send() {
    if (!this.canSend()) return;
    const draft: FeedbackDraft = { kind: this.kind(), about: this.about(), text: this.text().trim() };
    void this.modals.dismiss(draft);
  }
}
