import test from "node:test";
import assert from "node:assert/strict";

import { materializeObligation, scriptedObligationPlan } from "../src/obligations.js";
import { advanceTown, createInitialTown } from "../src/simulation.js";
import {
  bestObligationOrder,
  nextPlanningTurn,
  obligationsBeforeNextTurn,
  projectObligationOrder,
  schedulePlanActions,
  travelMinutesBetween,
} from "../src/travel.js";

function physicalConflict() {
  const town = createInitialTown();
  const resident = town.residents.find(({ id }) => id === "sal");
  const now = new Date(resident.nextPlanAt);
  resident.locationId = "square";
  town.obligations[0].dueAt = new Date(now.getTime() + 25 * 60 * 1000).toISOString();
  town.obligations.push(materializeObligation({
    id: "travel-test-route",
    kind: "civic-request",
    ownerId: "sal",
    counterpartyId: "amos",
    destinationId: "square",
    requiredAction: "observe",
    title: "Amos Foster's route report",
    description: "The closing round depends on this report.",
    dueAt: new Date(now.getTime() + 25 * 60 * 1000).toISOString(),
  }, now));
  return { town, resident, now, obligations: town.obligations };
}

test("map distance and service time shift the authoritative action queue", () => {
  const { town, resident, now } = physicalConflict();
  assert.equal(travelMinutesBetween(town, "square", "town-hall"), 11);
  const timings = schedulePlanActions(town, resident, [
    { action: "observe", locationId: "square", offsetMinutes: 0 },
    { action: "deliver", locationId: "town-hall", offsetMinutes: 1 },
  ], now);
  assert.equal(timings[0].scheduledAt, now.toISOString());
  assert.equal(timings[0].serviceMinutes, 30);
  assert.equal(timings[1].travelMinutes, 11);
  assert.equal(new Date(timings[1].scheduledAt) - now, 41 * 60 * 1000);
});

test("the feasibility solver distinguishes a true conflict and queues the losing attempt", () => {
  const { town, resident, now, obligations } = physicalConflict();
  assert.ok(obligations.every((obligation) => (
    projectObligationOrder(town, resident, [obligation], now).allMeet
  )));
  const best = bestObligationOrder(town, resident, obligations, now);
  assert.equal(best.projection.allMeet, false);
  assert.equal(best.projection.metCount, 1);

  const plan = scriptedObligationPlan({ town, resident, now });
  assert.equal(plan.obligationDecisions.length, 2);
  assert.equal(plan.obligationDecision.obligationId, "travel-test-route");
  assert.deepEqual(new Set(plan.obligationDecisions.map(({ obligationId }) => obligationId)), new Set(obligations.map(({ id }) => id)));

  town.relationships.find(({ id }) => id === "rel-vey-sal").tension = 30;
  const rebalanced = scriptedObligationPlan({ town, resident, now });
  assert.equal(rebalanced.obligationDecision.obligationId, "obligation-sal-vey-notice");
});

test("the planning window runs to the resident's real next turn, not a fixed day", () => {
  const town = createInitialTown();
  const DAY = 24 * 60 * 60 * 1000;
  const gaps = town.residents.map((resident) => {
    const now = new Date(resident.nextPlanAt);
    return { resident, now, gap: nextPlanningTurn(town, resident, now) - now };
  });
  const long = gaps.find(({ gap }) => gap > DAY);
  const short = gaps.find(({ gap }) => gap < DAY);
  for (const { resident, now, gap } of [long, short]) {
    const due = (id, ms) => materializeObligation({
      id,
      ownerId: resident.id,
      destinationId: "square",
      dueAt: new Date(now.getTime() + ms).toISOString(),
    }, now);
    town.obligations = [due("before", gap - 1), due("after", gap + 1)];
    assert.deepEqual(obligationsBeforeNextTurn(town, resident, now).map(({ id }) => id), ["before"]);
  }
});

test("a starving resident eats and still gets to report a delay on a last-chance promise", async () => {
  let town = createInitialTown();
  const sal = town.residents.find(({ id }) => id === "sal");
  const planAt = new Date(sal.nextPlanAt);
  sal.hunger = 100;
  town.obligations[0].dueAt = new Date(planAt.getTime() + 3 * 60 * 60 * 1000).toISOString();
  town = await advanceTown(town, { minutes: 24 * 60 });
  const notice = town.obligations.find(({ id }) => id === "obligation-sal-vey-notice");
  assert.equal(notice.status, "delayed");
  const decisions = town.events.filter(({ actorId, type }) => actorId === "sal" && type === "decision");
  assert.equal(decisions[0].action, "eat");
});
