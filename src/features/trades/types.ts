export type ResourceMap = Record<string, number>;

export type TradeOffer = {
  id: string;
  incoming: boolean;
  requested: ResourceMap;
  offered: ResourceMap;
  inventory: ResourceMap;
  confidence: "high" | "low";
  rejectButton: HTMLElement | null;
};

export type TradeDecision = {
  shouldReject: boolean;
  missing: ResourceMap;
  reason: string;
};
