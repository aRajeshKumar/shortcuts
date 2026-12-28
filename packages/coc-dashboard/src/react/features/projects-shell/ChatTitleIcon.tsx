import { ChatTopic } from '@plusplusoneplusplus/coc-api';
import { PROJECT_ICONS } from './projectAppearance';
import { cn } from '../../ui';

type TopicName = 'general' | 'bug' | 'feature' | 'research' | 'design' | 'security' | 'release' | 'testing' | 'documentation' | 'infrastructure';

const EXTRA_ICONS: Record<'orchestrator' | 'general' | 'feature' | 'research' | 'design' | 'documentation', JSX.Element> = {
    orchestrator: <><circle cx="8" cy="3" r="1.5" /><circle cx="3.5" cy="12.5" r="1.5" /><circle cx="12.5" cy="12.5" r="1.5" /><path d="M8 4.5v3M3.5 11V8h9v3" /></>,
    general: <><circle cx="3" cy="4" r="1.3" /><circle cx="13" cy="4" r="1.3" /><circle cx="8" cy="12" r="1.3" /><path d="M4.3 4h3.2A2.5 2.5 0 0 1 10 6.5V8M11.7 4H10M8 8v2.7" /></>,
    feature: <><path d="m8 1 .8 3.2L12 5l-3.2.8L8 9l-.8-3.2L4 5l3.2-.8z" /><path d="m12.5 9 .5 2 2 .5-2 .5-.5 2-.5-2-2-.5 2-.5zM3 9.5l.4 1.4 1.4.4-1.4.4L3 13l-.4-1.3-1.4-.4 1.4-.4z" /></>,
    research: <><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3.5 3.5" /></>,
    design: <><rect x="2" y="2.5" width="12" height="11" rx="1.5" /><path d="M2 6h12M7 6v7.5" /></>,
    documentation: <><path d="M4 2h5.5L12 4.5V14H4z" /><path d="M9.5 2v2.5H12M6 8h4M6 10.5h4" /></>,
};

const TOPIC_ICONS: Record<TopicName, JSX.Element> = {
    general: EXTRA_ICONS.general,
    bug: PROJECT_ICONS.bug,
    feature: EXTRA_ICONS.feature,
    research: EXTRA_ICONS.research,
    design: EXTRA_ICONS.design,
    security: PROJECT_ICONS.shield,
    release: PROJECT_ICONS.rocket,
    testing: PROJECT_ICONS.flask,
    documentation: EXTRA_ICONS.documentation,
    infrastructure: PROJECT_ICONS.server,
};

export function chatTopicName(topic: ChatTopic | number | undefined): TopicName {
    switch (topic) {
        case ChatTopic.BUG: return 'bug';
        case ChatTopic.FEATURE: return 'feature';
        case ChatTopic.RESEARCH: return 'research';
        case ChatTopic.DESIGN: return 'design';
        case ChatTopic.SECURITY: return 'security';
        case ChatTopic.RELEASE: return 'release';
        case ChatTopic.TESTING: return 'testing';
        case ChatTopic.DOCUMENTATION: return 'documentation';
        case ChatTopic.INFRASTRUCTURE: return 'infrastructure';
        default: return 'general';
    }
}

export function ChatTitleIcon({ topic, orchestrator = false, className }: { topic?: ChatTopic | number; orchestrator?: boolean; className?: string }) {
    const name = orchestrator ? 'orchestrator' : chatTopicName(topic);
    const glyph = orchestrator ? EXTRA_ICONS.orchestrator : TOPIC_ICONS[chatTopicName(topic)];
    return (
        <span aria-hidden="true" data-testid="chat-title-topic-icon" data-topic={name}
            className={cn('flex h-4 w-4 flex-none items-center justify-center text-ink-soft dark:text-ink-dark-soft', className)}>
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round">
                {glyph}
            </svg>
        </span>
    );
}
