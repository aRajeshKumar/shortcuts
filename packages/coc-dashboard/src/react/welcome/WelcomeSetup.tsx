import { tr } from '../../i18n';

const SETUP_CARDS = [
    { id: 'plugins', title: tr('welcome.plugins'), hint: tr('welcome.pluginsHint'), note: tr('welcome.pluginsSafety'), action: tr('welcome.browsePlugins'), hash: '#admin/plugins', icon: '▦' },
    { id: 'servers', title: tr('welcome.remote'), hint: tr('welcome.remoteHint'), note: tr('welcome.remotePlatforms'), action: tr('welcome.connectComputer'), hash: '#servers', icon: '⌘' },
    { id: 'voice', title: tr('welcome.voice'), hint: tr('welcome.voiceHint'), note: tr('welcome.voicePrivacy'), action: tr('welcome.setupVoice'), hash: '#admin/voice', icon: '♩' },
];

export function WelcomeSetup({ onOpen, saving }: { onOpen: (hash: string) => void; saving: boolean }) {
    return (
        <div className="welcome-tour__setup">
            <div className="welcome-tour__eyebrow">{tr('welcome.setupEyebrow')}</div>
            <h1 id="welcome-tour-title" className="welcome-tour__headline">{tr('welcome.setupHeadline')}</h1>
            <p className="welcome-tour__lede">{tr('welcome.setupIntro')}</p>
            <div className="welcome-tour__setup-cards">
                {SETUP_CARDS.map(card => (
                    <section key={card.id} className="welcome-tour__setup-card border-line dark:border-line-dark">
                        <span className="welcome-tour__setup-icon bg-hover dark:bg-hover-dark text-accent dark:text-accent-dark" aria-hidden="true">{card.icon}</span>
                        <h2>{card.title}</h2>
                        <p className="welcome-tour__dim">{card.hint}</p>
                        <button type="button" className="welcome-tour__btn welcome-tour__btn--secondary"
                            disabled={saving} onClick={() => onOpen(card.hash)} data-testid={`welcome-setup-${card.id}`}>
                            {card.action}
                        </button>
                        <small className="welcome-tour__dim">{card.note}</small>
                    </section>
                ))}
            </div>
            <p className="welcome-tour__foot-note">{tr('welcome.nothingInstalled')}</p>
        </div>
    );
}
