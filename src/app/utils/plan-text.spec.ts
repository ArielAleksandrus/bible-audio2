import { planLink, truncate } from './plan-text';

describe('plan text helpers', () => {
  it('keeps short texts and cuts long ones at a word, with an ellipsis', () => {
    expect(truncate('Curto.', 140)).toBe('Curto.');
    const long = 'Leia todo o Novo Testamento em apenas três meses, com passagens diárias para quem quer constância.';
    const cut = truncate(long, 40);
    expect(cut.endsWith('…')).toBe(true);
    expect(cut.length).toBeLessThanOrEqual(41);
    expect(long.startsWith(cut.slice(0, -1))).toBe(true);
    expect(cut).not.toMatch(/\s…$/);
  });

  it('links to the web app, opening the plan', () => {
    expect(planLink('natal-7-dias')).toBe('https://bible-audio2.vercel.app/plans?plan=natal-7-dias');
    expect(planLink('natal-7-dias', 'pt-otb')).toBe('https://bible-audio2.vercel.app/plans?plan=natal-7-dias&bible=pt-otb');
  });
});
