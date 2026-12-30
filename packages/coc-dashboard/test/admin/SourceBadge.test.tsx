import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import en from '../../src/i18n/locales/en/admin.json';
import zhHans from '../../src/i18n/locales/zh-Hans/admin.json';
import { SourceBadge } from '../../src/react/admin/adminControls';

const locale = vi.hoisted(() => ({ language: 'en' }));
vi.mock('../../src/i18n', () => ({
    tr: (key: string, vars: Record<string, string> = {}) => {
        const messages: Record<string, string> = locale.language === 'en' ? en : zhHans;
        return messages[key.replace('admin.', '')].replace(/\{\{(\w+)\}\}/g, (_, name: string) => vars[name]);
    },
}));

afterEach(cleanup);

describe.each([
    ['en', 'config file', 'command line', 'environment', 'modified', 'built-in default'],
    ['zh-Hans', '配置文件', '命令行', '环境变量', '已修改', '内置默认值'],
])('SourceBadge in %s', (language, file, cli, env, modified, builtInDefault) => {
    const messages = language === 'en' ? en : zhHans;

    it.each([
        ['file', file, 'ar-src-config', messages.valueSetInConfigFile],
        ['config', file, 'ar-src-config', messages.valueSetInConfigFile],
        ['cli', cli, 'ar-src-cli', messages.valueSetOnCommandLine],
        ['env', env, 'ar-src-env', messages.valueSetInEnvironment],
    ])('describes %s without changing its color or visibility', (source, label, color, title) => {
        locale.language = language;
        const view = render(<SourceBadge source={source} isDefault={true} />);
        const badge = view.container.querySelector('.ar-src')!;
        expect(badge.textContent).toBe(label);
        expect(badge.getAttribute('title')).toBe(title);
        expect(badge.classList.contains(color)).toBe(true);
        expect(badge.classList.contains('ar-src-modified')).toBe(false);
        view.rerender(<SourceBadge source={source} />);
        expect(badge.textContent).toBe(label);
    });

    it.each([
        ['file', file], ['config', file], ['cli', cli], ['env', env],
        ['default', builtInDefault], [undefined, builtInDefault],
    ])('keeps modified and names the %s source in its tooltip', (source, sourceName) => {
        locale.language = language;
        const { container } = render(<SourceBadge source={source} isDefault={false} />);
        const badge = container.querySelector('.ar-src')!;
        expect(badge.textContent).toBe(modified);
        expect(badge.getAttribute('title')).toBe(messages.valueDiffersFromTheBuiltIn.replace('{{s}}', sourceName));
        expect(badge.classList.contains('ar-src-modified')).toBe(true);
    });

    it.each([undefined, 'default'])('hides the unchanged %s source', source => {
        locale.language = language;
        const view = render(<SourceBadge source={source} />);
        expect(view.container.childElementCount).toBe(0);
        view.rerender(<SourceBadge source={source} isDefault={true} />);
        expect(view.container.childElementCount).toBe(0);
    });

    it('keeps an unrecognized source visible', () => {
        locale.language = language;
        const { container } = render(<SourceBadge source="runtime" />);
        expect(container.textContent).toBe('runtime');
        expect(container.firstElementChild?.getAttribute('title'))
            .toBe(messages.sourceOf.replace('{{source}}', 'runtime'));
    });
});
