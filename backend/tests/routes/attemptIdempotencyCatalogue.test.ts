import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { getRouteInventory } from "../../src/routes/routeInventory.ts";
import { getTestApp } from "../setup.ts";

type AttemptClass = "keyed" | "natural" | "auth/session";

function parseAdrCatalogue(): Record<AttemptClass, string[]> {
  const adr = readFileSync(
    new URL(
      "../../../docs/adr/0020-api-attempt-idempotency.md",
      import.meta.url
    ),
    "utf8"
  );
  const section = adr
    .split("### 9. Current `/api/v1` catalogue")[1]
    ?.split("**Retrofit.**")[0];
  if (!section) throw new Error("ADR-0020 route catalogue section not found");

  const catalogue: Record<AttemptClass, string[]> = {
    keyed: [],
    natural: [],
    "auth/session": [],
  };
  let current: AttemptClass | null = null;
  for (const rawLine of section.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("**Keyed**")) current = "keyed";
    else if (line.startsWith("**Natural**")) current = "natural";
    else if (line.startsWith("**Auth / session")) current = "auth/session";
    const route = /^- `([A-Z]+) ([^`]+)`/.exec(line);
    if (route && current) {
      catalogue[current].push(`${route[1]} ${route[2]}`);
    }
  }
  return catalogue;
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

describe("attempt idempotency route catalogue", () => {
  it("classifies every registered mutating route per ADR-0020", async () => {
    const app = await getTestApp();
    const catalogue = parseAdrCatalogue();
    const registered = new Map(
      getRouteInventory(app)
        .filter((route) => MUTATING_METHODS.has(route.method.toUpperCase()))
        .map((route) => [`${route.method} ${route.url}`, route.idempotency])
    );

    const catalogued = new Map<string, AttemptClass>();
    for (const [classification, routes] of Object.entries(catalogue) as Array<
      [AttemptClass, string[]]
    >) {
      expect(routes.length, `${classification} catalogue is empty`).toBeGreaterThan(0);
      for (const route of routes) {
        expect(
          catalogued.has(route),
          `${route} appears in more than one ADR-0020 class`
        ).toBe(false);
        catalogued.set(route, classification);
      }
    }

    for (const [route, classification] of catalogued) {
      expect(
        registered.has(route),
        `${route} (${classification}) is catalogued but not registered`
      ).toBe(true);
      const configured = registered.get(route);
      if (classification === "keyed") {
        expect(configured, `${route} must require a key`).toBe("keyed");
      } else if (classification === "natural") {
        expect(configured, `${route} must be natural`).toBe("natural");
      } else {
        expect(configured, `${route} must stay outside required key replay`).toBe(
          undefined
        );
      }
    }

    for (const [route, configured] of registered) {
      expect(
        catalogued.has(route),
        `${route} is registered without an ADR-0020 catalogue entry`
      ).toBe(true);
      const expected =
        configured === "keyed"
          ? "keyed"
          : configured === "natural"
            ? "natural"
            : "auth/session";
      expect(
        catalogued.get(route),
        `${route} is configured ${configured ?? "unclassified"} but catalogued as ${catalogued.get(route)}`
      ).toBe(expected);
    }
  });
});
