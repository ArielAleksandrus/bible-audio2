import { TestBed } from '@angular/core/testing';
import { ModalController } from '@ionic/angular';
import { provideTranslateService } from '@ngx-translate/core';

import { FeedbackDialog } from './feedback-dialog';

describe('FeedbackDialog', () => {
  const modal = { dismiss: vi.fn().mockResolvedValue(true) };

  beforeEach(async () => {
    vi.clearAllMocks();
    await TestBed.configureTestingModule({
      imports: [FeedbackDialog],
      providers: [provideTranslateService(), { provide: ModalController, useValue: modal }],
    }).compileComponents();
  });

  function create(chapterLabel?: string) {
    const fixture = TestBed.createComponent(FeedbackDialog);
    fixture.componentInstance.chapterLabel = chapterLabel;
    fixture.detectChanges();
    return { fixture, dialog: fixture.componentInstance, el: fixture.nativeElement as HTMLElement };
  }

  it('is about the chapter when there is one, and offers only the app when not', () => {
    const withChapter = create('Salmos 1');
    expect(withChapter.dialog.about()).toBe('chapter');
    expect(withChapter.el.querySelectorAll('option').length).toBe(2);
    const without = create();
    expect(without.dialog.about()).toBe('app');
    expect(without.el.querySelectorAll('option').length).toBe(1);
  });

  it('sends nothing empty, and dismisses with the draft', () => {
    const { dialog } = create('Salmos 1');
    dialog.setText('   ');
    dialog.send();
    expect(modal.dismiss).not.toHaveBeenCalled();

    dialog.kind.set('feedback');
    dialog.about.set('app');
    dialog.setText('  Muito bom!  ');
    dialog.send();
    expect(modal.dismiss).toHaveBeenCalledWith({ kind: 'feedback', about: 'app', text: 'Muito bom!' });
  });

  it('cuts the text at the limit', () => {
    const { dialog } = create();
    dialog.setText('x'.repeat(5000));
    expect(dialog.text().length).toBe(4000);
  });
});
