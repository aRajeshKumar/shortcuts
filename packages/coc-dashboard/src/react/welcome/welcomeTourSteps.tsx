import type { ReactNode } from 'react';
import { CocIcon } from './CocIcon';
import { tr } from '../../i18n';
import { Tr } from '../../i18n/Tr';

/** A single tour step. `visual` is the right-pane illustration. */
export interface WelcomeTourStep {
    /** Stable identifier; used in keyboard navigation and tests. */
    id: string;
    /** Short label shown in the header step ladder ("Welcome", "Modes", …). */
    label: string;
    /** Eyebrow text above the headline ("Step 1 · Modes"). */
    eyebrow: string;
    /** Headline shown on the left pane. May contain a single <br/>. */
    headlineTop: string;
    headlineBottom?: string;
    /** Lead paragraph under the headline. */
    lede: string;
    /** Bullet list — each item is rich JSX. */
    bullets: ReactNode[];
    /** Footer note under the bullets. */
    footNote: ReactNode;
    visual: ReactNode;
}

const Check = () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true">
        <polyline points="5,12 10,17 19,7" />
    </svg>
);

const checkBullet = (head: string, dim: string): ReactNode => (
    <>
        <span className="welcome-tour__bullet-icon">
            <Check />
        </span>
        <div>
            <b>{head}</b>
            <span className="welcome-tour__dim"> — {dim}</span>
        </div>
    </>
);

function ProjectThreads() {
    return (
        <div className="welcome-tour__project-threads">
            <div className="welcome-tour__project-card bg-white dark:bg-panel-dark border-line dark:border-line-dark">
                <CocIcon size={28} idPrefix="welcome-project" aria-label={'CoC'} data-testid="welcome-tour-hero-icon" />
                <b>{tr('welcome.sampleProject')}</b>
                <span className="welcome-tour__dim">{tr('welcome.project')}</span>
                <div className="welcome-tour__project-repos">
                    {[tr('welcome.sampleWeb'), tr('welcome.sampleApi'), tr('welcome.sampleShared')].map(repo => <code key={repo}>{repo}</code>)}
                </div>
            </div>
            <div className="welcome-tour__branches border-line-strong dark:border-line-dark-strong" aria-hidden="true" />
            <div className="welcome-tour__parallel">
                {[tr('welcome.sampleCheckout'), tr('welcome.sampleTests')].map(title => (
                    <div className="welcome-tour__thread bg-white dark:bg-panel-dark border-line dark:border-line-dark" key={title}>
                        <span className="welcome-tour__thread-status"><span className="welcome-tour__hero-dot" />{tr('welcome.running')}</span>
                        <b>{title}</b>
                        <small className="welcome-tour__dim">{tr('welcome.thread')}</small>
                    </div>
                ))}
            </div>
            <p className="welcome-tour__dim">{tr('welcome.sharedContext')}</p>
        </div>
    );
}

export const WELCOME_TOUR_STEPS: WelcomeTourStep[] = [
    {
        id: 'welcome',
        label: tr('tasks.welcome'),
        eyebrow: tr('tasks.welcome'),
        headlineTop: tr('welcome.headline'),
        headlineBottom: tr('welcome.headlineBottom'),
        lede: tr('welcome.intro'),
        bullets: [
            checkBullet(tr('welcome.projectContext'), tr('welcome.projectContextHint')),
            checkBullet(tr('welcome.separateTasks'), tr('welcome.separateTasksHint')),
            checkBullet(tr('welcome.stayInControl'), tr('welcome.stayInControlHint')),
        ],
        footNote: (
            <><Tr k="tasks.takesAbout60SecondsToStep" tags={{ kbd: <kbd className="welcome-tour__kbd" /> }} /></>
        ),
        visual: <ProjectThreads />,
    },
    {
        id: 'modes',
        label: tr('tasks.modes'),
        eyebrow: tr('tasks.step1Modes'),
        headlineTop: tr('tasks.pickHowMuchRope'),
        headlineBottom: tr('tasks.theAgentGets'),
        lede: tr('tasks.everyTaskRunsInAMode'),
        bullets: [
            <>
                <span className="welcome-tour__bullet-icon welcome-tour__bullet-icon--info">A</span>
                <div>
                    <b>{'Ask'}</b>
                    <span className="welcome-tour__dim">{' '}{tr('tasks.readOnlyQAReadsCode')}</span>
                </div>
            </>,
            <>
                <span className="welcome-tour__bullet-icon welcome-tour__bullet-icon--accent">⇡</span>
                <div>
                    <b>{'Autopilot'}</b>
                    <span className="welcome-tour__dim">{' '}{tr('tasks.writesFilesRunsTestsCommitsRuns')}</span>
                </div>
            </>,
            <>
                <span className="welcome-tour__bullet-icon welcome-tour__bullet-icon--warn">R</span>
                <div>
                    <b>{'Ralph'}</b>
                    <span className="welcome-tour__dim">{' '}{tr('tasks.iteratesFromAGoalSpecWith')}</span>
                </div>
            </>,
        ],
        footNote: (
            <>
                <Tr k="tasks.rReadOnlyParallelSafeW" tags={{ span: <span className="welcome-tour__legend welcome-tour__legend--info" />, span2: <span className="welcome-tour__legend welcome-tour__legend--accent" /> }} /></>
        ),
        visual: (
            <div className="welcome-tour__modes">
                <div className="welcome-tour__mode-card">
                    <span className="welcome-tour__mode-dot welcome-tour__mode-dot--info" aria-hidden="true" />
                    <div className="welcome-tour__mode-name">
                        {'Ask '}<span className="welcome-tour__mode-sub">{tr('tasks.readOnly')}</span>
                    </div>
                    <span className="welcome-tour__mode-tag welcome-tour__mode-tag--info">{tr('tasks.parallel')}</span>
                    <div className="welcome-tour__mode-body">{tr('tasks.whereIsSessionValidationDefined')}</div>
                </div>
                <div className="welcome-tour__mode-card">
                    <span className="welcome-tour__mode-dot welcome-tour__mode-dot--warn" aria-hidden="true" />
                    <div className="welcome-tour__mode-name">
                    {'Autopilot '}<span className="welcome-tour__mode-sub">{tr('tasks.readWrite')}</span>
                </div>
                    <span className="welcome-tour__mode-tag welcome-tour__mode-tag--warn">{tr('tasks.sequential')}</span>
                    <div className="welcome-tour__mode-body">{tr('tasks.migrateAuthMiddlewareLandTestsOpen')}</div>
                </div>
                <div className="welcome-tour__mode-card welcome-tour__mode-card--featured">
                    <span className="welcome-tour__mode-dot welcome-tour__mode-dot--accent" aria-hidden="true" />
                    <div className="welcome-tour__mode-name">
                        {'Ralph '}<span className="welcome-tour__mode-sub">{tr('tasks.iterative')}</span>
                    </div>
                    <span className="welcome-tour__mode-tag welcome-tour__mode-tag--accent">{tr('tasks.goalLoop')}</span>
                    <div className="welcome-tour__mode-body">{tr('tasks.turnThisGoalIntoCommitsAnd')}</div>
                </div>
            </div>
        ),
    },
    {
        id: 'queue',
        label: tr('tasks.queue'),
        eyebrow: tr('tasks.step2Queue'),
        headlineTop: tr('tasks.dropWorkInWalkAway'),
        headlineBottom: tr('tasks.comeBackToPRs'),
        lede: tr('tasks.theQueueIsTheCentreOf'),
        bullets: [
            checkBullet(tr('tasks.liveStatus'), tr('tasks.seeWhoIsEditingWhatRight')),
            checkBullet(tr('tasks.reorderPause'), tr('tasks.pickTheNextTaskBeforeThe')),
            checkBullet(tr('tasks.resumeAnywhere'), tr('tasks.queuePersistsAcrossMachinesAndRestarts')),
        ],
        footNote: (
            <>
                {tr('tasks.tipPauseAutopilotOrAllFrom')}
            </>
        ),
        visual: (
            <div className="welcome-tour__queue">
                <div className="welcome-tour__queue-now">
                    <div className="welcome-tour__queue-now-head">
                        <span className="welcome-tour__queue-pulse" aria-hidden="true" />
                        {tr('tasks.running0412')}
                    </div>
                    <div className="welcome-tour__queue-now-name">{tr('tasks.refactorAuthMiddlewareToOAuth2')}</div>
                    <div className="welcome-tour__queue-now-meta">
                        <span>{tr('tasks.autopilot')}</span>
                        <span>{tr('tasks.acmePlatform')}</span>
                        <span>· +318 / −201</span>
                    </div>
                </div>
                <div className="welcome-tour__queue-sep">{tr('tasks.queued3')}</div>
                <div className="welcome-tour__queue-pending">
                    <span className="welcome-tour__queue-num">2</span>
                    <span className="welcome-tour__queue-name">{tr('tasks.auditLoggingCoverage')}</span>
                    <span className="welcome-tour__queue-meta">{tr('tasks.ask4Repos')}</span>
                </div>
                <div className="welcome-tour__queue-pending">
                    <span className="welcome-tour__queue-num">3</span>
                    <span className="welcome-tour__queue-name">{tr('tasks.sketchCacheLayerForApiV2')}</span>
                    <span className="welcome-tour__queue-meta">{tr('tasks.ask')}</span>
                </div>
                <div className="welcome-tour__queue-pending">
                    <span className="welcome-tour__queue-num">4</span>
                    <span className="welcome-tour__queue-name">{tr('tasks.bumpDepsWeeklySweep')}</span>
                    <span className="welcome-tour__queue-meta">{tr('tasks.script2')}</span>
                </div>
            </div>
        ),
    },
    {
        id: 'projects',
        label: tr('welcome.projects'),
        eyebrow: tr('welcome.projectsEyebrow'),
        headlineTop: tr('welcome.projectsHeadline'),
        headlineBottom: tr('welcome.projectsHeadlineBottom'),
        lede: tr('welcome.projectsIntro'),
        bullets: [
            checkBullet(tr('welcome.projectChat'), tr('welcome.projectChatHint')),
            checkBullet(tr('welcome.threads'), tr('welcome.threadsHint')),
        ],
        footNote: <>{tr('welcome.projectNote')}</>,
        visual: <ProjectThreads />,
    },
    {
        id: 'setup',
        label: tr('welcome.setup'),
        eyebrow: tr('welcome.setupEyebrow'),
        headlineTop: tr('welcome.setupHeadline'),
        lede: tr('welcome.setupIntro'),
        bullets: [],
        footNote: null,
        visual: null,
    },
];
