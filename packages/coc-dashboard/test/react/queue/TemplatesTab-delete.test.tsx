/**
 * Deleting a saved template asks first, naming it. The question lives in the shared template hook, so both the
 * Enqueue dialog's TemplatesTab and the Run Script dialog's list ask the same way.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { TemplatesTab } from '../../../src/react/queue/TemplatesTab';
import { useSkillTemplates } from '../../../src/react/features/templates/hooks/useSkillTemplates';
import { useScriptTemplates } from '../../../src/react/features/templates/hooks/useScriptTemplates';

const fetchMock = vi.fn();

vi.mock('../../../src/react/utils/config', () => ({
    getApiBase: () => '',
    isRalphEnabled: () => false,
}));

const SKILL_TEMPLATES = [
    { id: 'keep', name: 'Keep me', model: '', mode: 'task', skills: [] },
    { id: 'drop', name: 'Nightly review', model: '', mode: 'task', skills: ['impl'] },
];

function respond(body: unknown) {
    return { ok: true, json: async () => body } as Response;
}

function patchCalls() {
    return fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH');
}

function Harness({ onSelect = vi.fn() }: { onSelect?: () => void }) {
    const { templates, loaded, deleteTemplate } = useSkillTemplates('ws1');
    return (
        <TemplatesTab
            templates={templates}
            loaded={loaded}
            currentModel=""
            currentMode="task"
            currentSkills={[]}
            currentPostActions={[]}
            selectedTemplateId={null}
            onSelect={onSelect}
            onSave={vi.fn()}
            onDelete={deleteTemplate}
        />
    );
}

describe('deleting a saved template', () => {
    beforeEach(() => {
        fetchMock.mockReset();
        vi.stubGlobal('fetch', fetchMock);
        fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
            respond(init?.method === 'PATCH' ? {} : { skillTemplates: SKILL_TEMPLATES, scriptTemplates: [{ id: 's1', name: 'Deploy', scriptPath: './deploy.sh' }] }));
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('declining keeps the template, sends nothing and does not choose it', async () => {
        const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
        const onSelect = vi.fn();
        render(<Harness onSelect={onSelect} />);
        await screen.findByTestId('template-card-drop');

        fireEvent.click(screen.getByTestId('template-delete-drop'));

        expect(confirmSpy).toHaveBeenCalledTimes(1);
        expect(confirmSpy.mock.calls[0][0]).toContain('Nightly review');
        expect(screen.getByTestId('template-card-drop')).toBeTruthy();
        expect(onSelect).not.toHaveBeenCalled();
        expect(patchCalls()).toHaveLength(0);
    });

    it('accepting deletes exactly that template with one save', async () => {
        vi.spyOn(window, 'confirm').mockReturnValue(true);
        render(<Harness />);
        await screen.findByTestId('template-card-drop');

        fireEvent.click(screen.getByTestId('template-delete-drop'));

        expect(screen.queryByTestId('template-card-drop')).toBeNull();
        expect(screen.getByTestId('template-card-keep')).toBeTruthy();
        await waitFor(() => expect(patchCalls()).toHaveLength(1));
        const body = JSON.parse(patchCalls()[0][1].body as string);
        expect(body.skillTemplates.map((t: { id: string }) => t.id)).toEqual(['keep']);
    });

    it('Enter on the delete mark asks too, and declining keeps the template', async () => {
        const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
        render(<Harness />);
        await screen.findByTestId('template-card-drop');

        fireEvent.keyDown(screen.getByTestId('template-delete-drop'), { key: 'Enter' });

        expect(confirmSpy).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('template-card-drop')).toBeTruthy();
        expect(patchCalls()).toHaveLength(0);
    });

    it('Space on the delete mark deletes after the question is accepted', async () => {
        vi.spyOn(window, 'confirm').mockReturnValue(true);
        render(<Harness />);
        await screen.findByTestId('template-card-drop');

        fireEvent.keyDown(screen.getByTestId('template-delete-drop'), { key: ' ' });

        expect(screen.queryByTestId('template-card-drop')).toBeNull();
        await waitFor(() => expect(patchCalls()).toHaveLength(1));
    });

    it('a script template is named in the question, and declining keeps it', async () => {
        const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
        const { result } = renderHook(() => useScriptTemplates('ws1'));
        await waitFor(() => expect(result.current.loaded).toBe(true));

        act(() => { result.current.deleteTemplate('s1'); });

        expect(confirmSpy.mock.calls[0][0]).toContain('Deploy');
        expect(result.current.templates).toHaveLength(1);
        expect(patchCalls()).toHaveLength(0);
    });
});
