import { Component, Input, OnInit, inject } from '@angular/core';
import { IonButton, IonIcon, ModalController } from '@ionic/angular';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { Capacitor } from '@capacitor/core';
import { Share } from '@capacitor/share';

import { Plan } from '../../models/plan';
import { UiService } from '../../services/ui.service';
import { launchConfetti } from '../../utils/confetti';
import { planLink, planText, truncate } from '../../utils/plan-text';

/** Plans this long or longer earn a trophy; shorter ones a medal. */
export const TROPHY_DAYS = 90;
const DESCRIPTION_MAX = 140;

/**
 * Shown when the last chapter of a plan is heard: confetti, a medal (a
 * trophy for long plans), the plan's name and a short description, and a
 * button to share it with a link that opens this plan in the app.
 */
@Component({
  selector: 'app-plan-completed-dialog',
  templateUrl: './plan-completed-dialog.html',
  styleUrl: './plan-completed-dialog.scss',
  imports: [IonButton, IonIcon, TranslatePipe],
})
export class PlanCompletedDialog implements OnInit {
  @Input({ required: true }) plan!: Plan;
  /** How many times the user has finished it, this one included. */
  @Input() count = 1;

  private modalCtrl = inject(ModalController);
  private translate = inject(TranslateService);
  private ui = inject(UiService);

  title = '';
  description = '';

  get trophy(): boolean { return this.plan.days >= TROPHY_DAYS; }

  ngOnInit(): void {
    this.title = planText(this.translate, this.plan, 'title');
    this.description = truncate(planText(this.translate, this.plan, 'description'), DESCRIPTION_MAX);
    launchConfetti();
  }

  close(): void {
    void this.modalCtrl.dismiss();
  }

  async share(): Promise<void> {
    const text = this.translate.instant('plans.celebrate.share_text', { title: this.title });
    const url = planLink(this.plan.id, localStorage.getItem('selectedBible'));
    // The native share sheet needs the Share plugin in the installed app
    // (builds after 3.6.0); without it, and in browsers without Web Share,
    // the message is copied instead.
    const canShare = Capacitor.isNativePlatform()
      ? Capacitor.isPluginAvailable('Share')
      : typeof navigator !== 'undefined' && !!navigator.share;
    if (canShare) {
      try {
        await Share.share({ title: this.title, text, url });
      } catch {
        // closed without sharing
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(`${text} ${url}`);
      void this.ui.toast(this.translate.instant('plans.celebrate.copied'));
    } catch {
      void this.ui.alert(`${text} ${url}`);
    }
  }
}
