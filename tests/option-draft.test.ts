import assert from "node:assert/strict";
import test from "node:test";
import {
  matchesRequest,
  newLeg,
  priceLegs,
} from "../apps/web/src/insights/optionDraft";
import type {
  OptionContract,
  OptionsResponse,
} from "../apps/web/src/insights/types";

const expiration = "2027-01-15";
const call: OptionContract = {
  type: "call",
  contractSymbol: "ABC-C",
  strike: 100,
  expiration,
  bid: 1,
  ask: 2,
  mark: 1.5,
  currency: "USD",
  multiplier: 100,
  last: null,
  impliedVolatility: null,
  inTheMoney: null,
  delta: null,
  gamma: null,
  theta: null,
  vega: null,
  rho: null,
  volume: null,
  openInterest: null,
};
const put: OptionContract = { ...call, type: "put", contractSymbol: "ABC-P" };
const chain = {
  calls: [call],
  puts: [put],
  expiration,
  feed: null,
  delayed: true,
  source: "fixture",
  asOf: null,
};

test("D27: a draft cannot supply stale prices or silently drop a missing leg", () => {
  const legs = [newLeg(call, "buy"), newLeg(put, "sell")];
  assert.ok(!("ask" in legs[0]!.contract));
  assert.deepEqual(
    priceLegs(legs, { ...chain, calls: [{ ...call, ask: 7 }] })?.map(
      (leg) => leg.price,
    ),
    [7, 1],
  );
  for (const change of [
    { strike: 101 },
    { contractSymbol: "ABC2-P" },
    { currency: "EUR" },
    { expiration: "2027-02-19" },
    { multiplier: 10 },
    { bid: 0 },
    { bid: 4 },
  ]) {
    assert.equal(
      priceLegs(legs, { ...chain, puts: [{ ...put, ...change }] }),
      null,
    );
  }
  assert.equal(priceLegs(legs, { ...chain, puts: [] }), null);
});

test("D27: reject wrong underlying, side, expiration or malformed quotes before switching", () => {
  const result: OptionsResponse = {
    symbol: "ABC",
    underlying: null,
    generatedAt: 0,
    chain,
    gaps: [],
    source: null,
    expirations: [],
  };
  assert.ok(matchesRequest(result, "ABC", expiration));
  assert.equal(matchesRequest(result, "XYZ", null), false);
  assert.equal(matchesRequest(result, "ABC", "2027-02-19"), false);
  for (const item of [
    call,
    { ...put, expiration: "" },
    { ...put, multiplier: NaN },
  ]) {
    assert.equal(
      matchesRequest(
        { ...result, chain: { ...chain, puts: [item] } },
        "ABC",
        null,
      ),
      false,
    );
  }
});
