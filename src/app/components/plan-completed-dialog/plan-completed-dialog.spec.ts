import { TestBed } from '@angular/core/testing';

import { PlanCompletedDialog } from './plan-completed-dialog';
import { appTestProviders } from '../../../testing/test-providers';
import { Plan } from '../../models/plan';

describe('PlanCompletedDialog', () => {
  const plan = (days: number, description = 'Curto'): Plan =>
    ({ id: 'p', title: 'Plano', description, days, goals: [] });

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [PlanCompletedDialog], providers: appTestProviders() })
      .compileComponents();
  });

  function create(p: Plan) {
    const fixture = TestBed.createComponent(PlanCompletedDialog);
    fixture.componentInstance.plan = p;
    fixture.detectChanges();
    return fixture.componentInstance;
  }

  it('a medal below 90 days, a trophy from 90 days', () => {
    expect(create(plan(89)).trophy).toBe(false);
    expect(create(plan(90)).trophy).toBe(true);
  });

  it('shows the title and a long description shortened', () => {
    const dialog = create(plan(7, 'palavra '.repeat(60)));
    expect(dialog.title).toBe('Plano');
    expect(dialog.description.endsWith('…')).toBe(true);
    expect(dialog.description.length).toBeLessThanOrEqual(141);
  });
});
