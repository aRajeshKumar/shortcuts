/** AI command definitions for SPA menus. */
import { tr } from '../../i18n';

export interface DashboardAICommand {
    id: string;
    label: string;
    icon?: string;
    isCustomInput?: boolean;
}

export const DASHBOARD_AI_COMMANDS: readonly DashboardAICommand[] = [
    {
        id: 'clarify',
        label: tr('shared.clarify'),
        icon: '💡',
    },
    {
        id: 'go-deeper',
        label: tr('shared.goDeeper'),
        icon: '🔍',
    },
    {
        id: 'custom',
        label: tr('shared.custom2'),
        icon: '💬',
        isCustomInput: true,
    },
] as const;
