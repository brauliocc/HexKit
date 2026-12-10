import { describe, expect, it } from "vitest";
import { evaluateTrade } from "../src/features/trades/policy";
import type { TradeOffer } from "../src/features/trades/types";

function offer(overrides: Partial<TradeOffer> = {}): TradeOffer {
  return {
    id: "trade-1",
    incoming: true,
    requested: { ore: 2 },
    offered: { wood: 1 },
    inventory: { ore: 1 },
    confidence: "high",
    rejectButton: null,
    ...overrides,
  };
}

describe("trade rejection policy", () => {
  it("rejects when any requested quantity is missing", () => {
    expect(evaluateTrade(offer())).toMatchObject({ shouldReject: true, missing: { ore: 1 } });
  });

  it("allows an offer when all requested resources are available", () => {
    expect(evaluateTrade(offer({ inventory: { ore: 2 } }))).toMatchObject({ shouldReject: false, missing: {} });
  });

  it("fails closed for outgoing or ambiguous offers", () => {
    expect(evaluateTrade(offer({ incoming: false })).shouldReject).toBe(false);
    expect(evaluateTrade(offer({ confidence: "low" })).shouldReject).toBe(false);
  });

  it("requires a requested resource before rejecting", () => {
    expect(evaluateTrade(offer({ requested: {} })).shouldReject).toBe(false);
  });
});
