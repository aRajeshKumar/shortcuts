/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { useShellRoute } from '../../../../src/react/features/projects-shell/ProjectsShell';
import { useProjectPanelSelection } from '../../../../src/react/features/projects-shell/useProjectPanelSelection';
import { panelThreadFromHash } from '../../../../src/react/features/projects-shell/projectsModel';

function Harness() {
    const route = useShellRoute();
    const selection = 'selectionId' in route ? route.selectionId : null;
    const restored = useProjectPanelSelection(route, selection);
    return <div data-testid="restored">{restored?.threadId ?? ''}</div>;
}

function navigate(hash: string) {
    act(() => {
        window.history.replaceState(null, '', hash);
        window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
}

afterEach(cleanup);

describe('per-project panel selection', () => {
    it('starts at Threads and restores each project independently without an extra history entry', () => {
        navigate('#repos/group-a/project');
        render(<Harness />);
        expect(panelThreadFromHash(window.location.hash)).toBeNull();
        navigate('#repos/group-a/project?thread=queue_a');
        navigate('#repos/group-b/project');
        expect(panelThreadFromHash(window.location.hash)).toBeNull();
        navigate('#repos/group-b/project?thread=sandbox%3Alink-b');
        const length = window.history.length;
        navigate('#repos/group-a/project');
        expect(window.location.hash).toBe('#repos/group-a/project?thread=queue_a');
        expect(screen.getByTestId('restored')).toHaveTextContent('queue_a');
        navigate('#repos/group-b/project');
        expect(panelThreadFromHash(window.location.hash)).toBe('sandbox:link-b');
        expect(window.history.length).toBe(length);
    });

    it('remembers returning to Threads rather than reopening the old thread', () => {
        navigate('#repos/group-a/project?thread=queue_a');
        render(<Harness />);
        navigate('#repos/group-a/project');
        navigate('#repos/group-b/project');
        navigate('#repos/group-a/project');
        expect(panelThreadFromHash(window.location.hash)).toBeNull();
    });

    it('keeps a selection through pages that unmount the project view', () => {
        navigate('#repos/group-a/project?thread=queue_a');
        render(<Harness />);
        navigate('#inbox');
        navigate('#repos/group-a/project');
        expect(panelThreadFromHash(window.location.hash)).toBe('queue_a');
    });

    it('honors explicit thread links and does not change center-chat navigation', () => {
        navigate('#repos/group-a/project?thread=queue_a');
        render(<Harness />);
        navigate('#repos/group-b/project');
        navigate('#repos/group-a/project?thread=queue_linked');
        expect(panelThreadFromHash(window.location.hash)).toBe('queue_linked');
        expect(screen.getByTestId('restored')).toHaveTextContent('');
        navigate('#repos/group-b/project');
        navigate('#repos/group-a/chats/queue_center');
        expect(window.location.hash).toBe('#repos/group-a/chats/queue_center');
    });

    it('keeps remote selections separate even when their workspace ids match', () => {
        navigate('#repos/remote%3Aserver-a%3Agroup-p/project?thread=queue_a');
        render(<Harness />);
        navigate('#repos/remote%3Aserver-b%3Agroup-p/project?thread=queue_b');
        navigate('#repos/remote%3Aserver-a%3Agroup-p/project');
        expect(panelThreadFromHash(window.location.hash)).toBe('queue_a');
        navigate('#repos/remote%3Aserver-b%3Agroup-p/project');
        expect(panelThreadFromHash(window.location.hash)).toBe('queue_b');
    });

    it('forgets a cleared restored selection and starts fresh after remount', async () => {
        navigate('#repos/group-a/project?thread=queue_a');
        const view = render(<Harness />);
        navigate('#repos/group-b/project');
        navigate('#repos/group-a/project');
        expect(screen.getByTestId('restored')).toHaveTextContent('queue_a');
        navigate('#repos/group-a/project');
        await waitFor(() => expect(screen.getByTestId('restored')).toHaveTextContent(''));
        navigate('#repos/group-b/project');
        navigate('#repos/group-a/project');
        expect(panelThreadFromHash(window.location.hash)).toBeNull();
        navigate('#repos/group-a/project?thread=queue_new');
        view.unmount();
        navigate('#repos/group-a/project');
        render(<Harness />);
        expect(panelThreadFromHash(window.location.hash)).toBeNull();
    });
});
