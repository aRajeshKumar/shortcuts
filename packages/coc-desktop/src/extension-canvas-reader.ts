/** What an extension page shows, as text for the chat's agent. */
export interface ExtensionPageText {
    title: string;
    text: string;
    /** The page has more text than `text`. */
    truncated: boolean;
}

/** The server takes no more than this (`live_relays/extension_page.rs`). */
const TEXT_LIMIT = 20_000;
const TITLE_LIMIT = 512;

/** Runs in the page: its visible text, then what its fields hold (never a password). */
export const EXTENSION_PAGE_READER = `(() => {
    const fields = [...document.querySelectorAll('input, textarea, select')]
        .filter(field => !['hidden', 'password', 'button', 'submit', 'reset', 'image'].includes(field.type) && field.getClientRects().length)
        .map(field => {
            const name = field.labels?.[0]?.innerText.trim() || field.getAttribute('aria-label') || field.placeholder || field.name || field.id || field.type;
            const value = field.type === 'checkbox' || field.type === 'radio' ? (field.checked ? 'checked' : 'not checked')
                : field.tagName === 'SELECT' ? [...field.selectedOptions].map(option => option.text).join(', ') : field.value;
            return '- ' + name + ': ' + value;
        });
    const text = document.body?.innerText.trim() ?? '';
    return { title: document.title, text: fields.length ? text + '\\n\\nFields:\\n' + fields.join('\\n') : text };
})()`;

export function extensionPageText(page: { title: string; text: string }): ExtensionPageText {
    return {
        title: page.title.slice(0, TITLE_LIMIT),
        text: page.text.slice(0, TEXT_LIMIT),
        truncated: page.text.length > TEXT_LIMIT,
    };
}
