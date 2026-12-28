/**
 * New project dialog: the goal box starts the project chat after the project
 * is created; repos are optional and folded away.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, useState } from 'react';

const createProject = vi.fn();
const startProjectWithGoal = vi.fn();
const registerFolder = vi.fn();
vi.mock('../../../../src/react/features/projects-shell/projectActions', () => ({
    createProject: (...args: unknown[]) => createProject(...args),
    startProjectWithGoal: (...args: unknown[]) => startProjectWithGoal(...args),
    attachToProject: vi.fn(),
    registerFolder: (...args: unknown[]) => registerFolder(...args),
}));

import { AppProvider, useApp } from '../../../../src/react/contexts/AppContext';
import { NewProjectDialog } from '../../../../src/react/features/projects-shell/ProjectDialogs';

function renderDialog(onCreated = vi.fn()) {
    render(<AppProvider><NewProjectDialog open onClose={vi.fn()} onCreated={onCreated} /></AppProvider>);
    return onCreated;
}

beforeEach(() => {
    vi.clearAllMocks();
    createProject.mockResolvedValue({ id: 'group-p', name: 'P' });
    startProjectWithGoal.mockResolvedValue('queue_1');
    registerFolder.mockResolvedValue({ id: 'folder', name: 'Folder' });
});

function DialogOwner() {
    const [open, setOpen] = useState(false);
    const { dispatch } = useApp();
    useEffect(() => {
        dispatch({ type: 'WORKSPACE_REGISTERED', workspace: { id: 'repo-1', name: 'Repo', rootPath: '/repo' } });
    }, [dispatch]);
    return <>
        <button onClick={() => setOpen(true)}>Projects page</button>
        <button onClick={() => setOpen(true)}>Sidebar</button>
        <NewProjectDialog open={open} onClose={() => setOpen(false)} onCreated={() => setOpen(false)} />
    </>;
}

function fillDraft() {
    fireEvent.change(screen.getByTestId('projects-name-input'), { target: { value: 'Draft project' } });
    fireEvent.change(screen.getByTestId('projects-goal-input'), { target: { value: 'Draft goal' } });
    fireEvent.change(screen.getByTestId('projects-goal-file-input'), { target: { files: [new File(['x'], 'draft.md')] } });
    fireEvent.click(screen.getByTestId('projects-start-coordinator'));
    fireEvent.click(screen.getByTestId('projects-show-repos'));
    fireEvent.click(screen.getByText('Repo').closest('label')!.querySelector('input')!);
    fireEvent.change(screen.getByTestId('projects-folder-input'), { target: { value: '/folder' } });
}

function expectDraft() {
    expect((screen.getByTestId('projects-name-input') as HTMLInputElement).value).toBe('Draft project');
    expect((screen.getByTestId('projects-goal-input') as HTMLTextAreaElement).value).toBe('Draft goal');
    expect(screen.getByTestId('projects-goal-file').textContent).toContain('draft.md');
    expect((screen.getByTestId('projects-start-coordinator') as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText('Repo').closest('label')!.querySelector('input')!.checked).toBe(true);
    expect((screen.getByTestId('projects-folder-input') as HTMLInputElement).value).toBe('/folder');
}

function expectEmptyDraft() {
    expect((screen.getByTestId('projects-name-input') as HTMLInputElement).value).toBe('');
    expect((screen.getByTestId('projects-goal-input') as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByTestId('projects-goal-file')).toBeNull();
    expect((screen.getByTestId('projects-start-coordinator') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByTestId('projects-show-repos'));
    expect(screen.getByText('Repo').closest('label')!.querySelector('input')!.checked).toBe(false);
    expect((screen.getByTestId('projects-folder-input') as HTMLInputElement).value).toBe('');
}

describe('NewProjectDialog', () => {
    it.each(['outside', 'Escape', 'close button'])('preserves the draft after %s and reopening from the other entry point', method => {
        render(<AppProvider><DialogOwner /></AppProvider>);
        fireEvent.click(screen.getByText('Projects page'));
        fillDraft();
        if (method === 'outside') fireEvent.click(screen.getByTestId('dialog-overlay'));
        else if (method === 'Escape') fireEvent.keyDown(document, { key: 'Escape' });
        else fireEvent.click(screen.getByTestId('dialog-close-btn'));
        expect(screen.queryByTestId('projects-name-input')).toBeNull();
        fireEvent.click(screen.getByText('Sidebar'));
        expectDraft();
    });

    it('clears the draft on Cancel', () => {
        render(<AppProvider><DialogOwner /></AppProvider>);
        fireEvent.click(screen.getByText('Sidebar'));
        fillDraft();
        fireEvent.click(screen.getByText('Cancel'));
        fireEvent.click(screen.getByText('Projects page'));
        expectEmptyDraft();
    });

    it.each([false, true])('clears the draft after creation (chat fails: %s)', async chatFails => {
        if (chatFails) startProjectWithGoal.mockRejectedValue(new Error('offline'));
        render(<AppProvider><DialogOwner /></AppProvider>);
        fireEvent.click(screen.getByText('Projects page'));
        fillDraft();
        fireEvent.click(screen.getByTestId('projects-start-coordinator'));
        fireEvent.click(screen.getByTestId('projects-create-submit'));
        await waitFor(() => expect(screen.queryByTestId('projects-name-input')).toBeNull());
        expect(startProjectWithGoal).toHaveBeenCalledOnce();
        fireEvent.click(screen.getByText('Sidebar'));
        expectEmptyDraft();
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('clears old errors on reopening without clearing the draft', async () => {
        createProject.mockRejectedValue(new Error('offline'));
        render(<AppProvider><DialogOwner /></AppProvider>);
        fireEvent.click(screen.getByText('Projects page'));
        fillDraft();
        fireEvent.click(screen.getByTestId('projects-create-submit'));
        await screen.findByRole('alert');
        fireEvent.click(screen.getByTestId('dialog-close-btn'));
        fireEvent.click(screen.getByText('Sidebar'));
        expect(screen.queryByRole('alert')).toBeNull();
        expectDraft();
    });

    it('creates the project, then starts its chat on the goal with the added files', async () => {
        const onCreated = renderDialog();
        fireEvent.change(screen.getByTestId('projects-name-input'), { target: { value: 'P' } });
        fireEvent.change(screen.getByTestId('projects-goal-input'), { target: { value: 'Ship the parser' } });
        const file = new File(['x'], 'spec.md');
        fireEvent.change(screen.getByTestId('projects-goal-file-input'), { target: { files: [file] } });
        expect(screen.getByTestId('projects-goal-file').textContent).toContain('spec.md');
        expect(screen.getByTestId('projects-create-submit').textContent).toBe('Create and start');
        fireEvent.click(screen.getByTestId('projects-create-submit'));
        await waitFor(() => expect(onCreated).toHaveBeenCalledWith('group-p'));
        expect(createProject).toHaveBeenCalledWith('P', []);
        expect(startProjectWithGoal).toHaveBeenCalledWith('group-p', 'Ship the parser', [file]);
    });

    it('creates an idle project when the switch is off or the goal is empty', async () => {
        const onCreated = renderDialog();
        fireEvent.change(screen.getByTestId('projects-name-input'), { target: { value: 'P' } });
        fireEvent.change(screen.getByTestId('projects-goal-input'), { target: { value: 'Later' } });
        fireEvent.click(screen.getByTestId('projects-start-coordinator'));
        expect(screen.getByTestId('projects-create-submit').textContent).toBe('Create project');
        fireEvent.click(screen.getByTestId('projects-create-submit'));
        await waitFor(() => expect(onCreated).toHaveBeenCalledWith('group-p'));
        expect(startProjectWithGoal).not.toHaveBeenCalled();
    });

    it('opens the created project with a note when only the chat failed to start', async () => {
        startProjectWithGoal.mockRejectedValue(new Error('offline'));
        const onCreated = renderDialog();
        fireEvent.change(screen.getByTestId('projects-name-input'), { target: { value: 'P' } });
        fireEvent.change(screen.getByTestId('projects-goal-input'), { target: { value: 'Go' } });
        fireEvent.click(screen.getByTestId('projects-create-submit'));
        await waitFor(() => expect(onCreated).toHaveBeenCalledWith('group-p'));
        expect(screen.getByRole('alert').textContent).toContain('The project was created');
    });

    it('keeps the repo picker folded until asked', () => {
        renderDialog();
        expect(screen.queryByTestId('projects-repo-picker')).toBeNull();
        fireEvent.click(screen.getByTestId('projects-show-repos'));
        expect(screen.getByTestId('projects-repo-picker')).toBeTruthy();
    });
});
