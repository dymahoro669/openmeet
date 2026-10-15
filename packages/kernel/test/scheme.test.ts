import { describe, expect, it } from 'vitest';
import {
  KERNEL_VERSION,
  SchemeParseError,
  isOpenMeetUrl,
  parseScheme,
} from '../src/index';

describe('parseScheme', () => {
  it('parses a simple page route', () => {
    const p = parseScheme('openmeet://page/settings');
    expect(p.scheme).toBe('openmeet');
    expect(p.area).toBe('page');
    expect(p.path).toBe('settings');
    expect(p.route).toBe('page/settings');
    expect(String(p.query)).toBe('');
  });

  it('parses multi-segment paths', () => {
    // Mirrors WeMeet's wemeet://page/inmeeting/setting (docs 03 §3)
    const p = parseScheme('openmeet://page/inmeeting/setting');
    expect(p.area).toBe('page');
    expect(p.path).toBe('inmeeting/setting');
  });

  it('parses an action route with query', () => {
    const p = parseScheme('openmeet://auth/sso?next=%2Fhome&x=1');
    expect(p.area).toBe('auth');
    expect(p.path).toBe('sso');
    expect(p.query.get('next')).toBe('/home');
    expect(p.query.get('x')).toBe('1');
  });

  it('keeps the empty catch-all route representable', () => {
    // WeMeet's root manifest registers { "name": "" } (docs 03 §2.3)
    const p = parseScheme('openmeet://');
    expect(p.area).toBe('');
    expect(p.path).toBe('');
    expect(p.route).toBe('');
  });

  it('rejects non-openmeet schemes', () => {
    expect(() => parseScheme('https://example.com/x')).toThrow(SchemeParseError);
    expect(() => parseScheme('wemeet://page/main')).toThrow(SchemeParseError);
  });

  it('rejects fragments', () => {
    expect(() => parseScheme('openmeet://page/settings#top')).toThrow(
      SchemeParseError,
    );
  });
});

describe('isOpenMeetUrl', () => {
  it('accepts case-insensitive scheme match', () => {
    expect(isOpenMeetUrl('OpenMeet://page/main')).toBe(true);
    expect(isOpenMeetUrl('openmeet://page/main')).toBe(true);
  });

  it('rejects other schemes', () => {
    expect(isOpenMeetUrl('https://example.com')).toBe(false);
    expect(isOpenMeetUrl('openmeetx://page/main')).toBe(false);
  });
});

describe('kernel metadata', () => {
  it('exports a version', () => {
    expect(KERNEL_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
