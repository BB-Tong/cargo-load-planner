import { beforeEach, describe, expect, it } from 'vitest';
import { makeSpec } from '../data/seed';
import { createVehicle } from '../domain/presets';
import { defaultSettings } from '../domain/settings';
import type { Plan } from '../domain/types';
import { useStore } from './store';

function stackedPlan(): Plan {
  const vehicle = createVehicle('container-40hc', 'veh-test');
  return {
    version: 1,
    id: 'plan-support',
    name: 'Support test',
    meta: { date: '', time: '', dock: '', route: '', returnKm: 0, driver: '', notes: '' },
    customers: [],
    stops: [],
    lines: [
      {
        id: 'line-lower',
        spec: makeSpec({
          name: 'Lower',
          dims: { l: 1, w: 1, h: 1 },
          weightKg: 500,
          stackable: true,
          maxLoadOnTopKg: 1000,
          maxStackLayers: 2,
        }),
        quantity: 1,
        stopId: 'stop-1',
        priority: 'normal' as const,
      },
      {
        id: 'line-upper',
        spec: makeSpec({
          name: 'Upper',
          dims: { l: 1, w: 1, h: 0.8 },
          weightKg: 400,
          stackable: false,
          maxLoadOnTopKg: 0,
          maxStackLayers: 2,
        }),
        quantity: 1,
        stopId: 'stop-1',
        priority: 'normal' as const,
      },
    ],
    vehicles: [vehicle],
    placements: {
      'line-lower#0': { unitId: 'line-lower#0', vehicleId: 'veh-test', pos: { x: 0, y: 0, z: 0 }, orient: 0 },
      'line-upper#0': { unitId: 'line-upper#0', vehicleId: 'veh-test', pos: { x: 0, y: 0, z: 1 }, orient: 0 },
    },
    settings: defaultSettings(),
  };
}

describe('native unplace cascades dangling dependents (R5-P0-2)', () => {
  beforeEach(() => {
    useStore.getState().replacePlan(stackedPlan());
  });

  it('moves pallets resting on a removed supporter to the dock and keeps undo consistent', () => {
    useStore.getState().unplaceUnits(['line-lower#0']);
    const state = useStore.getState();
    expect(state.plan.placements['line-lower#0']).toBeUndefined();
    expect(state.plan.placements['line-upper#0']).toBeUndefined();
    expect(state.past).toHaveLength(1);

    state.undo();
    expect(useStore.getState().plan.placements['line-lower#0']).toBeDefined();
    expect(useStore.getState().plan.placements['line-upper#0']).toBeDefined();
  });

  it('keeps the supporter when only the upper pallet is removed', () => {
    useStore.getState().unplaceUnits(['line-upper#0']);
    const { placements } = useStore.getState().plan;
    expect(placements['line-lower#0']).toBeDefined();
    expect(placements['line-upper#0']).toBeUndefined();
  });
});
