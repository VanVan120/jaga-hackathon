import { describe, expect, it } from 'vitest';
import { configChanges, releaseChanges } from './change-view.tsx';

describe('change view', () => {
  it('keeps only the lines a release really changed', () => {
    const patch = [
      '--- a/patient/src/shop.ts', '+++ b/patient/src/shop.ts', '@@ -1,3 +1,4 @@',
      "-import { readMenu } from './menu.ts';", '-const same = 1;', '',
      "+import { readMenu as readBaseMenu } from './menu.ts';", '+const same = 1;',
      "+const extra = { id: 'teh-o', name: 'Teh O' };",
    ].join('\n');
    expect(releaseChanges(patch)).toEqual([
      { file: 'patient/src/shop.ts', sign: '-', text: "import { readMenu } from './menu.ts';" },
      { file: 'patient/src/shop.ts', sign: '+', text: "import { readMenu as readBaseMenu } from './menu.ts';" },
      { file: 'patient/src/shop.ts', sign: '+', text: "const extra = { id: 'teh-o', name: 'Teh O' };" },
    ]);
    expect(releaseChanges('')).toEqual([]);
  });

  it('reads the newest developer settings change and ignores the settings section after the list', () => {
    const text = `Recorded config changes\n${JSON.stringify([
      { actor: 'developer', detail: { key: 'PAYMENT_URL', value: 'http://shop/v2', previous_value: 'http://shop' } },
      { actor: 'jaga', detail: { version: 1 } },
    ], null, 2)}\n\nCurrent masked config\n{\n  "version": 1\n}\n`;
    expect(configChanges(text)).toEqual([
      { file: 'shop settings', sign: '-', text: 'PAYMENT_URL = http://shop' },
      { file: 'shop settings', sign: '+', text: 'PAYMENT_URL = http://shop/v2' },
    ]);
    expect(configChanges('not a list')).toEqual([]);
  });
});
