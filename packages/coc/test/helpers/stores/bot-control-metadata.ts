import { botController } from '@plusplusoneplusplus/coc-native';

type BotControlSource = 'teams' | 'whatsapp';

/** What a chat that a bot runs is marked with. */
export function createBotControlMetadata(source: BotControlSource): { state: 'active'; source: BotControlSource; controllerKey: string; controllerLabel: string } {
    const controller = botController(source);
    return {
        state: 'active',
        source,
        controllerKey: controller.key,
        controllerLabel: controller.label,
    };
}
