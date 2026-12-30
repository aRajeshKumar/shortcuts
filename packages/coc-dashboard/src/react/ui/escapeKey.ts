const FIELDS = 'input, textarea, select, [contenteditable="true"]';

export function isField(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest(FIELDS) !== null;
}

/** Whether an Escape belongs to an open menu or dialog rather than the view around it. Some menus stay mounted while hidden. */
export function menuTakesEscape(target: EventTarget | null): boolean {
    if (target instanceof Element && target.closest('[role="dialog"], [role="menu"], [role="listbox"]')) return true;
    return [...document.querySelectorAll('[role="dialog"], [role="menu"]')].some(element => !element.closest('.hidden, [hidden]'));
}
