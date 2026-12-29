import type { BrowserStreamApp, BrowserStreamScreen } from '@plusplusoneplusplus/coc-shared/coc';
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import type { ServerBrowserConnection } from './serverBrowser';
import { ServerBrowserView, type ServerBrowserViewProps } from './ServerBrowserView';

type Family = NonNullable<BrowserStreamApp['simulator']>['family'];
interface PageSize { width: number; height: number }

/** A device's corners, in percent of its shorter side. */
const CORNER: Record<Family, number> = { phone: 15, duo: 8, tablet: 4, tv: 2, vision: 4 };

/** Where the simulator's page of this size shows the screen; the last known place until it says. */
export function useSimulatorScreen(connection: ServerBrowserConnection | undefined, tab: string, page: PageSize): BrowserStreamScreen | undefined {
    const [screen, setScreen] = useState<BrowserStreamScreen>();
    const { width, height } = page;
    useEffect(() => connection?.onMessage(message => {
        // The page may still have the size that another view gave it.
        if (message.type === 'screen' && message.tab === tab && message.page.width === width && message.page.height === height) setScreen(message);
    }), [connection, tab, width, height]);
    return screen;
}

/** A device's edge around a screen of these proportions. */
export function SimulatorFrame({ family, width, height, style, className = '', children }: { family: Family; width: number; height: number; style?: CSSProperties; className?: string; children: ReactNode }) {
    const corner = CORNER[family] * Math.min(width, height);
    const corners = { borderRadius: `${corner / width}% / ${corner / height}%` };
    return (
        <div className={`bg-black p-1.5 shadow-xl ring-2 ring-[#6e6e73] ${className}`} style={{ ...corners, ...style }}>
            <div className="relative h-full overflow-hidden" style={{ ...corners, aspectRatio: `${width} / ${height}` }}>{children}</div>
        </div>
    );
}

/** The simulator's screen alone, cut out of its page, in a frame that fills `style`. */
export function SimulatorScreen({ screen, family, page, style, children, ...view }: Omit<ServerBrowserViewProps, 'page' | 'shown'> & {
    screen: BrowserStreamScreen | undefined;
    family: Family;
    page: PageSize;
    shown: boolean;
    style?: CSSProperties;
    /** Drawn over the screen. */
    children?: ReactNode;
}) {
    const percent = (part: number, whole: number) => `${100 * part / whole}%`;
    const { x, y, width, height, page: from } = screen ?? { x: 0, y: 0, ...page, page };
    return (
        <SimulatorFrame family={family} width={width} height={height} style={style} className={screen ? '' : 'invisible'}>
            {/* The whole page, moved so that only the screen is seen. */}
            <div className="absolute flex" style={{ left: percent(-x, width), top: percent(-y, height), width: percent(from.width, width), height: percent(from.height, height) }}>
                <ServerBrowserView {...view} page={page} />
            </div>
            {children}
        </SimulatorFrame>
    );
}
