/**
 * i18n — the readable stand-in for WeMeet's custom "meet" FlatBuffers string
 * table (`module.res` / `wemeet.res`, docs 04 §1): locale-tagged UTF-8 strings
 * with `{placeholder}` interpolation (the same placeholder vocabulary WeMeet
 * uses: `{app_name}`, `{meeting_code}`, …).
 */

export type LocaleBundle = Record<string, string>;
export type BundleSet = Record<string, LocaleBundle>;

export type InterpolationParams = Record<string, string | number>;

/** `{name}` → value. Unknown placeholders are left intact on purpose:
 *  partial data should render, not throw. */
export function interpolate(
  template: string,
  params: InterpolationParams = {},
): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) => {
    const value = params[key];
    return value === undefined ? match : String(value);
  });
}

export class MissingStringError extends Error {
  constructor(public readonly key: string, public readonly locale: string) {
    super(`missing string ${key} (locale ${locale})`);
    this.name = 'MissingStringError';
  }
}

/**
 * Locale aliases for WeMeet's own language-tag vocabulary. WeMeet's string
 * tables use `tc` for Traditional Chinese (docs 04 §1) alongside
 * zh (default) / en / ja / ko / ms, rather than BCP-47 `zh-TW`.
 */
const LOCALE_ALIASES: Record<string, string[]> = {
  'zh-TW': ['tc', 'zh-Hant'],
  'zh-HK': ['tc', 'zh-Hant'],
  'zh-MO': ['tc', 'zh-Hant'],
  'zh-Hant': ['tc'],
};

export class Strings {
  constructor(
    private readonly bundles: BundleSet,
    private readonly fallbackLocale: string,
  ) {}

  /**
   * Candidate locales for a request, most specific first: the exact tag,
   * WeMeet-style aliases, the base language, any bundle sharing the base
   * language (so `zh` finds `zh-CN`), then the fallback.
   */
  candidates(locale: string): string[] {
    const out: string[] = [locale, ...(LOCALE_ALIASES[locale] ?? [])];
    const base = locale.split('-')[0] ?? locale;
    if (base !== locale) out.push(base);

    for (const available of this.locales) {
      const availableBase = (available.split('-')[0] ?? available).toLowerCase();
      if (availableBase === base.toLowerCase()) out.push(available);
    }

    out.push(this.fallbackLocale);
    return [...new Set(out)];
  }

  has(locale: string, key: string): boolean {
    return this.candidates(locale).some((l) => this.bundles[l]?.[key] !== undefined);
  }

  get(locale: string, key: string): string {
    for (const candidate of this.candidates(locale)) {
      const value = this.bundles[candidate]?.[key];
      if (value !== undefined) return value;
    }
    throw new MissingStringError(key, locale);
  }

  /** get + interpolation; unknown placeholders survive. */
  format(locale: string, key: string, params?: InterpolationParams): string {
    return interpolate(this.get(locale, key), params);
  }

  /** All keys visible for a locale request (for diagnostics). */
  keys(locale: string): string[] {
    const seen = new Set<string>();
    for (const candidate of this.candidates(locale)) {
      for (const key of Object.keys(this.bundles[candidate] ?? {})) seen.add(key);
    }
    return [...seen].sort();
  }

  get locales(): string[] {
    return Object.keys(this.bundles).sort();
  }
}
