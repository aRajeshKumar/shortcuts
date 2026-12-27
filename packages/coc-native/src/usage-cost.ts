/**
 * What a conversation's token usage cost, as `rust/core/src/usage_cost/` answers it.
 */

export interface ConversationCostBreakdown {
    inputUsd: number;
    cachedInputUsd: number;
    cacheWriteUsd: number;
    outputUsd: number;
}

export interface ConversationCostEstimate {
    actualUsdCost?: number;
    estimatedUsdCost: number;
    displayedUsdCost?: number;
    displayedUsdCostSource?: 'native' | 'estimated' | 'mixed';
    costBreakdown: ConversationCostBreakdown;
    pricingSource?: string;
    unpricedTurnCount: number;
    pricingUnavailable: boolean;
}
