import { describe, expect, it } from "vitest";
import { Types } from "mongoose";
import { lineGoodIds } from "../../src/orders/lineGoodIds.ts";

describe("lineGoodIds", () => {
  it("lists the main good first, then one entry per add-on occurrence", () => {
    const main = new Types.ObjectId();
    const addOn = new Types.ObjectId();

    expect(lineGoodIds({ businessGoodId: main, addOns: [addOn, addOn] })).toEqual([
      main,
      addOn,
      addOn,
    ]);
  });

  it("accepts string ids and a missing add-ons list", () => {
    const main = new Types.ObjectId().toString();

    expect(lineGoodIds({ businessGoodId: main })).toEqual([main]);
    expect(lineGoodIds({ businessGoodId: main, addOns: [] })).toEqual([main]);
  });

  it("drops a missing main good and an empty line", () => {
    const addOn = new Types.ObjectId();

    expect(lineGoodIds({ addOns: [addOn] })).toEqual([addOn]);
    expect(lineGoodIds({})).toEqual([]);
  });
});
