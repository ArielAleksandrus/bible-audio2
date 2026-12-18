import { appPathOf } from './native-shell.service';

describe('appPathOf (links that open the app)', () => {
  it('keeps the route and query of our links', () => {
    expect(appPathOf('https://bible-audio2.vercel.app/plans?plan=pascoa-7-dias&bible=pt-otb'))
      .toBe('/plans?plan=pascoa-7-dias&bible=pt-otb');
  });
  it('ignores other sites and bad URLs', () => {
    expect(appPathOf('https://example.com/plans?plan=x')).toBeNull();
    expect(appPathOf('http://bible-audio2.vercel.app/plans')).toBeNull();
    expect(appPathOf('not a url')).toBeNull();
  });
});
