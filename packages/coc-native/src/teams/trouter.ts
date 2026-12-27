export interface TrouterMessageUpdate {
    conversationId: string;
    messageId: string;
    rootMessageId?: string;
    /** Uninterpreted EventMessage.time; receipt time and message creation time are not substitutes. */
    eventTime?: unknown;
    /** Native reaction payload, including removals. This is not an admission decision. */
    emotions: unknown;
}
