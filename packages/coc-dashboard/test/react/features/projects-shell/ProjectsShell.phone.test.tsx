/**
 * ProjectsShell at phone width: one header row, a "New chat" link, and an
 * Escape that closes the side menu and returns focus to its menu button.
 * Wide screens keep their layout: no top bar, no hosted menu button.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const view = vi.hoisted(() => ({ mobile: true, hostsNav: false, renders: 0 }));

vi.mock('../../../../src/react/contexts/AppContext', () => ({
    useApp: () => ({ state: { workspaces: [] }, dispatch: vi.fn() }),
}));
vi.mock('../../../../src/react/contexts/ReposContext', () => ({
    useRepos: () => ({ repos: [], remoteGroupWorkspaces: [] }),
}));
vi.mock('../../../../src/react/hooks/ui/useBreakpoint', () => ({
    useBreakpoint: () => (view.mobile
        ? { isMobile: true, isTablet: false, isDesktop: false, breakpoint: 'mobile' }
        : { isMobile: false, isTablet: false, isDesktop: true, breakpoint: 'desktop' }),
}));
vi.mock('../../../../src/react/features/projects-shell/useProjectChats', () => ({
    useProjectChats: () => ({ chats: [], truncated: false, loaded: true, loading: false, error: null, refresh: vi.fn() }),
}));
vi.mock('../../../../src/react/features/projects-shell/InboxView', async importOriginal => ({
    ...(await importOriginal<object>()),
    InboxView: () => null,
    useInbox: () => [],
}));
// The project chat header hosts the menu button the way this stub does.
vi.mock('../../../../src/react/features/projects-shell/ProjectView', async () => {
    const { NavMenuButton, useHostedNavMenu } = await import('../../../../src/react/features/projects-shell/ProjectsNavMenu');
    function HostingHeader() {
        const menu = useHostedNavMenu();
        return <div data-testid="stub-project-header">{menu && <NavMenuButton menu={menu} />}</div>;
    }
    return { ProjectView: () => { view.renders++; return <div data-testid="stub-project-view">{view.hostsNav && <HostingHeader />}</div>; } };
});
vi.mock('../../../../src/react/features/projects-shell/ProjectDialogs', () => ({
    NewProjectDialog: () => null,
}));
vi.mock('../../../../src/react/features/projects-shell/AccountMenu', () => ({
    AccountMenu: () => <div data-testid="stub-account-menu" />,
}));

import { ProjectsShell } from '../../../../src/react/features/projects-shell/ProjectsShell';

describe('ProjectsShell at phone width', () => {
    const originalWidth = window.innerWidth;
    afterEach(() => {
        view.mobile = true;
        view.hostsNav = false;
        vi.useRealTimers();
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
        window.localStorage.clear();
    });

    it('names the new-chat link "New chat" in the top bar', () => {
        render(<ProjectsShell onAdminOpen={vi.fn()} />);
        const bar = screen.getByTestId('projects-mobile-bar');
        const link = screen.getByTestId('projects-mobile-new-thread');
        expect(bar.contains(link)).toBe(true);
        expect(link.textContent).toBe('New chat');
        expect(screen.getByRole('link', { name: 'New chat' })).toBe(link);
    });

    it('closes the side menu on Escape and returns focus to the menu button', () => {
        render(<ProjectsShell onAdminOpen={vi.fn()} />);
        const button = screen.getByTestId('projects-menu-btn');
        fireEvent.click(button);
        expect(screen.getByTestId('projects-sidebar-drawer')).toBeTruthy();
        expect(button.getAttribute('aria-expanded')).toBe('true');
        // Focus moved into the drawer, as it does after a tap inside it.
        screen.getByTestId('projects-sidebar-backdrop').focus();
        fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
        expect(screen.queryByTestId('projects-sidebar-drawer')).toBeNull();
        expect(document.activeElement).toBe(button);
        expect(button.getAttribute('aria-expanded')).toBe('false');
    });

    it('leaves the menu open when a control inside it already used Escape', () => {
        render(<ProjectsShell onAdminOpen={vi.fn()} />);
        fireEvent.click(screen.getByTestId('projects-menu-btn'));
        const drawer = screen.getByTestId('projects-sidebar-drawer');
        drawer.addEventListener('keydown', event => event.preventDefault(), { once: true });
        fireEvent.keyDown(drawer, { key: 'Escape' });
        expect(screen.getByTestId('projects-sidebar-drawer')).toBeTruthy();
    });

    it('opens the side menu on a swipe right and closes it on a swipe left, as the iOS app does', () => {
        render(<ProjectsShell onAdminOpen={vi.fn()} />);
        const swipe = (target: Element, from: number, to: number) => {
            fireEvent.touchStart(target, { touches: [{ clientX: from, clientY: 300 }] });
            fireEvent.touchEnd(target, { changedTouches: [{ clientX: to, clientY: 310 }] });
        };
        swipe(screen.getByTestId('stub-project-view'), 100, 240);
        swipe(screen.getByTestId('projects-sidebar-drawer'), 240, 100);
        expect(screen.queryByTestId('projects-sidebar-drawer')).toBeNull();
        swipe(screen.getByTestId('stub-project-view'), 100, 240);
        expect(screen.getByTestId('projects-sidebar-drawer')).toBeTruthy();
    });

    it('moves the drawer with the finger and restores it when a swipe is cancelled', () => {
        vi.useFakeTimers();
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
        render(<ProjectsShell onAdminOpen={vi.fn()} />);
        const page = screen.getByTestId('stub-project-view');
        fireEvent.touchStart(page, { touches: [{ clientX: 100, clientY: 300 }] });
        fireEvent.touchMove(page, { touches: [{ clientX: 180, clientY: 300 }] });
        const content = screen.getByTestId('projects-sidebar-drawer-content');
        expect(content.style.transform).toBe('translateX(-238.75px)');
        expect(screen.getByTestId('projects-sidebar-drawer').getAttribute('aria-hidden')).toBe('true');
        fireEvent.touchCancel(page);
        expect(content.style.transform).toBe('translateX(-318.75px)');
        act(() => { vi.advanceTimersByTime(180); });
        expect(screen.queryByTestId('projects-sidebar-drawer')).toBeNull();

        fireEvent.touchStart(page, { touches: [{ clientX: 100, clientY: 300 }] });
        fireEvent.touchMove(page, { touches: [{ clientX: 180, clientY: 300 }] });
        fireEvent.touchEnd(page, { changedTouches: [{ clientX: 180, clientY: 300 }] });
        expect(screen.getByTestId('projects-sidebar-drawer-content').style.transform).toBe('translateX(0px)');
        const drawer = screen.getByTestId('projects-sidebar-drawer');
        fireEvent.touchStart(drawer, { touches: [{ clientX: 240, clientY: 300 }] });
        fireEvent.touchMove(drawer, { touches: [{ clientX: 200, clientY: 300 }] });
        expect(screen.getByTestId('projects-sidebar-drawer-content').style.transform).toBe('translateX(-40px)');
        fireEvent.touchCancel(drawer);
        expect(screen.getByTestId('projects-sidebar-drawer-content').style.transform).toBe('translateX(0px)');
    });

    it('follows slow drags without repeatedly rendering the page and settles by position', () => {
        vi.useFakeTimers();
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
        render(<ProjectsShell onAdminOpen={vi.fn()} />);
        const page = screen.getByTestId('stub-project-view');
        view.renders = 0;
        const start = () => fireEvent.touchStart(page, { touches: [{ clientX: 100, clientY: 300 }] });
        const move = (x: number) => fireEvent.touchMove(page, { touches: [{ clientX: x, clientY: 300 }] });
        const end = (x: number) => fireEvent.touchEnd(page, { changedTouches: [{ clientX: x, clientY: 300 }] });

        start();
        move(140);
        act(() => { vi.advanceTimersByTime(800); });
        move(180);
        move(200);
        expect(view.renders).toBeLessThanOrEqual(1);
        expect(screen.getByTestId('projects-sidebar-drawer-content').style.transform).toBe('translateX(-218.75px)');
        end(200);
        expect(screen.getByTestId('projects-sidebar-drawer-content').style.transition).toContain('180ms ease-out');
        expect(screen.getByTestId('projects-sidebar-drawer-content').style.transform).toBe('translateX(-318.75px)');
        act(() => { vi.advanceTimersByTime(180); });
        expect(screen.queryByTestId('projects-sidebar-drawer')).toBeNull();

        start();
        move(150);
        act(() => { vi.advanceTimersByTime(800); });
        move(280);
        end(280);
        expect(screen.getByTestId('projects-menu-btn').getAttribute('aria-expanded')).toBe('true');
        expect(screen.getByTestId('projects-sidebar-drawer-content').style.transform).toBe('translateX(0px)');
        act(() => { vi.advanceTimersByTime(180); });
        const drawer = screen.getByTestId('projects-sidebar-drawer');
        fireEvent.touchStart(drawer, { touches: [{ clientX: 300, clientY: 300 }] });
        act(() => { vi.advanceTimersByTime(800); });
        fireEvent.touchMove(drawer, { touches: [{ clientX: 120, clientY: 300 }] });
        fireEvent.touchEnd(drawer, { changedTouches: [{ clientX: 120, clientY: 300 }] });
        expect(screen.getByTestId('projects-sidebar-drawer-content').style.transform).toBe('translateX(-318.75px)');
        act(() => { vi.advanceTimersByTime(180); });
        expect(screen.queryByTestId('projects-sidebar-drawer')).toBeNull();
    });

    it('does not animate the drawer when reduced motion is requested', () => {
        vi.useFakeTimers();
        const matchMedia = window.matchMedia;
        window.matchMedia = ((query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' })) as typeof window.matchMedia;
        try {
            render(<ProjectsShell onAdminOpen={vi.fn()} />);
            const page = screen.getByTestId('stub-project-view');
            fireEvent.touchStart(page, { touches: [{ clientX: 100, clientY: 300 }] });
            fireEvent.touchMove(page, { touches: [{ clientX: 180, clientY: 300 }] });
            fireEvent.touchCancel(page);
            expect(screen.getByTestId('projects-sidebar-drawer-content').style.transition).toBe('none');
            act(() => { vi.advanceTimersByTime(0); });
            expect(screen.queryByTestId('projects-sidebar-drawer')).toBeNull();
        } finally {
            window.matchMedia = matchMedia;
        }
    });

    it('drops the top bar when the page header holds the menu button, and Escape returns focus there', () => {
        view.hostsNav = true;
        render(<ProjectsShell onAdminOpen={vi.fn()} />);
        expect(screen.queryByTestId('projects-mobile-bar')).toBeNull();
        const buttons = screen.getAllByTestId('projects-menu-btn');
        expect(buttons).toHaveLength(1);
        const [button] = buttons;
        expect(screen.getByTestId('stub-project-header').contains(button)).toBe(true);
        fireEvent.click(button);
        expect(screen.getByTestId('projects-sidebar-drawer')).toBeTruthy();
        fireEvent.keyDown(document.body, { key: 'Escape' });
        expect(screen.queryByTestId('projects-sidebar-drawer')).toBeNull();
        expect(document.activeElement).toBe(button);
    });

    it('brings the top bar back when the hosting header goes away', () => {
        view.hostsNav = true;
        const { rerender } = render(<ProjectsShell onAdminOpen={vi.fn()} />);
        expect(screen.queryByTestId('projects-mobile-bar')).toBeNull();
        view.hostsNav = false;
        rerender(<ProjectsShell onAdminOpen={vi.fn()} />);
        expect(screen.getByTestId('projects-mobile-bar')).toBeTruthy();
    });

    it('removes the phone drawer during a drag when resized to desktop', () => {
        const result = render(<ProjectsShell onAdminOpen={vi.fn()} />);
        const page = screen.getByTestId('stub-project-view');
        fireEvent.touchStart(page, { touches: [{ clientX: 100, clientY: 300 }] });
        fireEvent.touchMove(page, { touches: [{ clientX: 180, clientY: 300 }] });
        const drawer = screen.getByTestId('projects-sidebar-drawer');
        expect(drawer.inert).toBe(true);
        view.mobile = false;
        result.rerender(<ProjectsShell onAdminOpen={vi.fn()} />);
        expect(drawer.isConnected).toBe(false);
        expect(screen.queryByTestId('projects-sidebar-drawer')).toBeNull();
        expect(screen.getByTestId('projects-sidebar').closest('[inert]')).toBeNull();
    });
});

describe('ProjectsShell on wide screens', () => {
    afterEach(() => { view.mobile = true; view.hostsNav = false; window.localStorage.clear(); });

    it('shows no phone top bar and gives page headers no menu button', () => {
        view.mobile = false;
        view.hostsNav = true;
        render(<ProjectsShell onAdminOpen={vi.fn()} />);
        expect(screen.queryByTestId('projects-mobile-bar')).toBeNull();
        expect(screen.queryByTestId('projects-menu-btn')).toBeNull();
        expect(screen.getByTestId('stub-project-header').childElementCount).toBe(0);
        expect(screen.getByTestId('projects-sidebar')).toBeTruthy();
    });
});
