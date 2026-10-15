import { describe, expect, it } from 'vitest';
import {
  densityOf,
  interpolate,
  MissingStringError,
  resolveResource,
  ResourceNotFoundError,
  scoreEntry,
  Strings,
  type ResourceEnv,
  type ResourceIndex,
} from '../src/index';

const strings = new Strings(
  {
    en: {
      'app.title': 'OpenMeet',
      'app.greeting': 'Hello {name}, welcome to {place}',
      'meeting.code': 'Meeting code: {code}',
    },
    'zh-CN': {
      'app.title': 'OpenMeet',
      'app.greeting': '{name}，欢迎来到 {place}',
      'app.subtitle': '模块化会议应用',
    },
    // WeMeet's Traditional Chinese bundle is tagged `tc`, not `zh-TW`
    // (docs 04 §1).
    tc: {
      'app.title': 'OpenMeet',
      'app.subtitle': '模組化會議應用',
    },
  },
  'en',
);

describe('interpolate', () => {
  it('substitutes known placeholders', () => {
    expect(interpolate('Hi {name}', { name: 'Ada' })).toBe('Hi Ada');
  });

  it('leaves unknown placeholders intact instead of throwing', () => {
    expect(interpolate('Hi {name}, code {code}', { name: 'Ada' })).toBe(
      'Hi Ada, code {code}',
    );
  });

  it('ignores non-identifier braces', () => {
    expect(interpolate('100% {done} { spaced }', { done: 'yes' })).toBe(
      '100% yes { spaced }',
    );
  });
});

describe('Strings', () => {
  it('resolves exact locale, WeMeet aliases, base language, then fallback', () => {
    expect(strings.get('zh-CN', 'app.greeting')).toBe('{name}，欢迎来到 {place}');
    // zh-TW → tc alias for subtitle; no tc greeting → zh-CN
    expect(strings.get('zh-TW', 'app.subtitle')).toBe('模組化會議應用');
    expect(strings.get('zh-TW', 'app.greeting')).toBe('{name}，欢迎来到 {place}');
    expect(strings.get('fr-FR', 'app.title')).toBe('OpenMeet');
  });

  it('lets a bare base language find any same-base bundle', () => {
    expect(strings.get('zh', 'app.subtitle')).toBe('模块化会议应用');
  });

  it('formats with interpolation', () => {
    expect(strings.format('en', 'app.greeting', { name: 'Ada', place: 'OpenMeet' })).toBe(
      'Hello Ada, welcome to OpenMeet',
    );
    expect(strings.format('en', 'meeting.code', { code: '123 456' })).toBe(
      'Meeting code: 123 456',
    );
  });

  it('throws for keys absent from every candidate locale', () => {
    expect(() => strings.get('en', 'nope')).toThrow(MissingStringError);
  });

  it('reports visibility and locales', () => {
    expect(strings.locales).toEqual(['en', 'tc', 'zh-CN']);
    expect(strings.keys('fr-FR')).toContain('meeting.code');
    expect(strings.has('zh', 'app.subtitle')).toBe(true);
    expect(strings.has('zh-TW', 'app.subtitle')).toBe(true);
    expect(strings.has('fr', 'app.subtitle')).toBe(false);
  });
});

const index: ResourceIndex = {
  'icon.share': [
    { path: 'icon.svg' },
    { path: 'icon-dark.svg', dark: true },
    { path: 'icon-en.svg', lang: 'en' },
    { path: 'icon-en-dark.svg', lang: 'en', dark: true },
    { path: 'icon-xxhdpi.svg', density: 'xxhdpi' },
    { path: 'icon-dark-xxhdpi.svg', dark: true, density: 'xxhdpi' },
  ],
};

const darkCn: ResourceEnv = { dark: true, lang: 'zh-CN', density: 'xhdpi' };
const lightEn: ResourceEnv = { dark: false, lang: 'en', density: 'xxhdpi' };
const darkEn: ResourceEnv = { dark: true, lang: 'en', density: 'mdpi' };

describe('qualifier scoring', () => {
  it('ranks language above night above density above unqualified', () => {
    const lang = scoreEntry({ path: 'a', lang: 'en' }, lightEn);
    const night = scoreEntry({ path: 'a', dark: false }, lightEn);
    const density = scoreEntry({ path: 'a', density: 'xxhdpi' }, lightEn);
    const plain = scoreEntry({ path: 'a' }, lightEn);
    expect(lang).toBeGreaterThan(night);
    expect(night).toBeGreaterThan(density);
    expect(density).toBeGreaterThan(plain);
  });

  it('disqualifies any qualifier mismatch', () => {
    expect(scoreEntry({ path: 'a', lang: 'ja' }, lightEn)).toBeLessThan(0);
    expect(scoreEntry({ path: 'a', dark: true }, lightEn)).toBeLessThan(0);
    expect(scoreEntry({ path: 'a', density: 'mdpi' }, lightEn)).toBeLessThan(0);
  });

  it('scores a base-language entry below the exact tag', () => {
    expect(scoreEntry({ path: 'a', lang: 'en' }, { ...lightEn, lang: 'en-GB' })).toBeLessThan(
      scoreEntry({ path: 'a', lang: 'en' }, lightEn),
    );
  });
});

describe('resolveResource', () => {
  it('picks the plain default when nothing is qualified', () => {
    expect(resolveResource(index, 'icon.share', darkCn).path).toBe('icon-dark.svg');
  });

  it('prefers the exact language+night combination', () => {
    expect(resolveResource(index, 'icon.share', darkEn).path).toBe('icon-en-dark.svg');
  });

  it('keeps the base-language entry for regional locales', () => {
    expect(resolveResource(index, 'icon.share', { ...darkEn, lang: 'en-GB' }).path).toBe(
      'icon-en-dark.svg',
    );
  });

  it('drops language-mismatched candidates, keeping the density match', () => {
    // env ja + light + xxhdpi: every `lang: en` candidate is disqualified,
    // so the density-matched unqualified candidate wins.
    expect(resolveResource(index, 'icon.share', { ...lightEn, lang: 'ja' }).path).toBe(
      'icon-xxhdpi.svg',
    );
  });

  it('uses density only as a tiebreaker', () => {
    // No density-matched candidate → the plain entry.
    expect(
      resolveResource(index, 'icon.share', { dark: false, lang: 'zh', density: 'xhdpi' })
        .path,
    ).toBe('icon.svg');
    // A density-matched candidate outranks the plain one.
    expect(
      resolveResource(index, 'icon.share', {
        dark: false,
        lang: 'zh',
        density: 'xxhdpi',
      }).path,
    ).toBe('icon-xxhdpi.svg');
  });

  it('throws for unknown resource names', () => {
    expect(() => resolveResource(index, 'icon.missing', lightEn)).toThrow(
      ResourceNotFoundError,
    );
  });

  it('throws when every candidate is language-mismatched and none is plain', () => {
    const enOnly: ResourceIndex = { x: [{ path: 'x-en.svg', lang: 'en' }] };
    expect(() => resolveResource(enOnly, 'x', { ...lightEn, lang: 'ja' })).toThrow(
      ResourceNotFoundError,
    );
  });
});

describe('densityOf', () => {
  it('buckets scale factors like Android', () => {
    expect(densityOf(1)).toBe('mdpi');
    expect(densityOf(1.25)).toBe('mdpi');
    expect(densityOf(2)).toBe('xhdpi');
    expect(densityOf(3)).toBe('xxhdpi');
  });
});
