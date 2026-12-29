/**
 * AdminNavIcon — consistent line icons for the settings sidebar and search results.
 *
 * Keyed by nav item key; an unknown key falls back to the item's text glyph so new pages never render blank.
 */
import type { ReactNode } from 'react';

const PATHS: Record<string, ReactNode> = {
    'settings:appearance': <><circle cx="12" cy="12" r="9" /><path d="M12 3v18" /><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" /></>,
    'settings:chat': <path d="M21 12a8 8 0 0 1-11.7 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />,
    'settings:ai': <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.7 1.8L21.5 18.5l-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7z" />,
    'settings:features': <><path d="M8 7l-5 5 5 5" /><path d="M16 7l5 5-5 5" /></>,
    'settings:providers': <><circle cx="8" cy="15" r="4" /><path d="M11 12l9-9" /><path d="M16 7l3 3" /></>,
    'settings:integrations': <><path d="M7 7h11l-3-3" /><path d="M17 17H6l3 3" /></>,
    'admin:voice': <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></>,
    'admin:agents': <><rect x="5" y="8" width="14" height="11" rx="3" /><path d="M12 4v4M9 13h.01M15 13h.01" /></>,
    'admin:models': <><path d="M12 3l9 5-9 5-9-5z" /><path d="M3 13l9 5 9-5" /></>,
    'admin:prompts': <><path d="M4 20l1-4L16 5l3 3L8 19z" /><path d="M14 7l3 3" /></>,
    'tool:skills': <path d="M13 3L5 14h6l-1 7 8-11h-6z" />,
    'admin:plugins': <path d="M9 3v4M15 3v4M7 7h10v5a5 5 0 0 1-10 0zM12 17v4" />,
    'tool:dreams-admin': <path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z" />,
    'admin:browser': <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></>,
    'admin:sandboxes': <><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" /><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" /></>,
    'tool:servers': <><rect x="3" y="4" width="18" height="6" rx="1.5" /><rect x="3" y="14" width="18" height="6" rx="1.5" /><path d="M7 7h.01M7 17h.01" /></>,
    'admin:phones': <><rect x="7" y="2.5" width="10" height="19" rx="2" /><path d="M11 18h2" /></>,
    'admin:messaging': <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></>,
    'admin:slack': <path d="M5 9h14M5 15h14M10 4L8 20M16 4l-2 16" />,
    'admin:telegram': <path d="M21 4L3 11l5 2 2 6 3-4 5 4z" />,
    'admin:whatsapp': <path d="M4 20l1.3-4A8 8 0 1 1 8 18.7zM9 9c0 3 3 6 6 6l1-2-2-1-1 .5c-1-.5-2-1.500-2.500-2.500L11 9l-1-2z" />,
    'tool:stats': <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
    'admin:server': <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 9l3 3-3 3M12 15h5" /></>,
    'tool:logs': <><path d="M6 3h9l4 4v14H6z" /><path d="M9 12h7M9 16h7" /></>,
    'admin:data': <><ellipse cx="12" cy="6" rx="8" ry="3" /><path d="M4 6v12c0 1.700 3.600 3 8 3s8-1.300 8-3V6M4 12c0 1.700 3.600 3 8 3s8-1.300 8-3" /></>,
};

export function AdminNavIcon({ itemKey, glyph }: { itemKey: string; glyph: string }) {
    const path = PATHS[itemKey];
    if (!path) return <>{glyph}</>;
    return (
        <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            focusable="false"
        >
            {path}
        </svg>
    );
}
