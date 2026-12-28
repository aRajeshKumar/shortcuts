import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ADMIN_SETTING_DEFINITIONS, FEATURE_CARD_GROUPS } from '@plusplusoneplusplus/coc-shared/coc';
import en from '../../src/i18n/locales/en';
import zhHans from '../../src/i18n/locales/zh-Hans';

type Texts = Record<string, string>;
const TRANSLATIONS: Record<string, Record<string, Texts>> = { 'zh-Hans': zhHans };
const areas = Object.entries(en as Record<string, Texts>);
const marks = (text: string) => [...new Set(text.match(/\{\{\w+\}\}|<\/?\w+>/g))].sort();

/** Keys written twice in one object of a JSON text; `JSON.parse` keeps only the last. */
function duplicateKeys(text: string): string[] {
    const objects: (Set<string> | null)[] = [];
    const twice: string[] = [];
    let last = '';
    for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\]:]/g)) {
        if (token === '{' || token === '[') {objects.push(token === '{' ? new Set() : null);}
        else if (token === '}' || token === ']') {objects.pop();}
        else if (token !== ':') {last = token;}
        else {
            const keys = objects.at(-1)!;
            const key = JSON.parse(last) as string;
            if (keys.has(key)) {twice.push(key);} else {keys.add(key);}
        }
    }
    return twice;
}

/** The English text for a translated key; a language without a singular form has only `_other`. */
const pluralBase = (key: string) => key.replace(/_(one|other)$/, '');

describe.each(Object.entries(TRANSLATIONS))('%s', (language, translation) => {
    it.each(areas)('has every message of %s, with the same placeholders', (area, texts) => {
        const translated = translation[area] ?? {};
        const missing = Object.keys(texts).filter(key => !(key in translated)
            && !(key.endsWith('_one') && `${pluralBase(key)}_other` in translated));
        const extra = Object.keys(translated).filter(key => !(key in texts));
        const different = Object.keys(translated).filter(key => key in texts && `${marks(texts[key])}` !== `${marks(translated[key])}`);
        expect({ missing, extra, different }).toEqual({ missing: [], extra: [], different: [] });
    });

    it('has a text for every setting of the config registry', () => {
        const texts = translation.configSettings;
        const settings = ADMIN_SETTING_DEFINITIONS.filter(def => def.ui);
        const expected = [
            ...settings.flatMap(def => [`${def.key}.label`, `${def.key}.hint`]),
            ...FEATURE_CARD_GROUPS.map(group => `group.${group.id}`),
        ];
        const options = settings.flatMap(def => def.ui!.control?.type === 'select'
            ? def.ui!.control.options.map(o => `${def.key}.options.${o.value}`) : []);
        expect(expected.filter(key => !texts[key]), `add these to ${language}/configSettings.json`).toEqual([]);
        expect(Object.keys(texts).filter(key => !expected.includes(key) && !options.includes(key))).toEqual([]);
    });
});

it('has English text for both forms of every counted message', () => {
    const odd = areas.flatMap(([area, texts]) => Object.keys(texts)
        .filter(key => /_(one|other)$/.test(key))
        .filter(key => !(`${pluralBase(key)}_one` in texts && `${pluralBase(key)}_other` in texts))
        .map(key => `${area}.${key}`));
    expect(odd).toEqual([]);
});

describe('duplicateKeys', () => {
    it('finds a key written twice in the same object only', () => {
        expect(duplicateKeys('{"a": "x", "b": {"a": "y"}, "c": ["a", {"a": 1}], "a": "z:\\"a\\""}')).toEqual(['a']);
        expect(duplicateKeys('{"a": "{", "b": "a"}')).toEqual([]);
    });
});

const LOCALES = resolve(__dirname, '../../src/i18n/locales');
const files = readdirSync(LOCALES).flatMap(language => readdirSync(resolve(LOCALES, language))
    .filter(name => name.endsWith('.json')).map(name => `${language}/${name}`));

it.each(files)('writes each key of %s once', file => {
    expect(duplicateKeys(readFileSync(resolve(LOCALES, file), 'utf8'))).toEqual([]);
});
