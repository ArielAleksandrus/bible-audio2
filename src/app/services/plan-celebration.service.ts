import { Injectable, inject } from '@angular/core';
import { ModalController } from '@ionic/angular';

import { Plan } from '../models/plan';

/** Opens the "plan completed" celebration (confetti, medal or trophy, share). */
@Injectable({ providedIn: 'root' })
export class PlanCelebrationService {
  private modals = inject(ModalController);

  async show(plan: Plan, count: number): Promise<void> {
    // Loaded on demand: the dialog and its share plugin aren't needed until a plan is finished.
    const { PlanCompletedDialog } = await import('../components/plan-completed-dialog/plan-completed-dialog');
    const modal = await this.modals.create({
      component: PlanCompletedDialog,
      componentProps: { plan, count },
      cssClass: 'app-dialog',
    });
    await modal.present();
  }
}
