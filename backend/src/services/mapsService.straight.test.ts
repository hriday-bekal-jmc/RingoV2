/** 直線距離 (住宅手当's エリア).  npx vitest run src/services/mapsService.straight.test.ts */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../config/env', () => ({ env: {} }));
vi.mock('./cache', () => ({ getJsonCache: async () => null, setJsonCache: async () => undefined }));
import { straightLineMeters } from './mapsService';

describe('straightLineMeters', () => {
  it('same point is 0', () => {
    expect(straightLineMeters({ latitude: 33.56, longitude: 133.53 }, { latitude: 33.56, longitude: 133.53 })).toBe(0);
  });
  it('高知駅 → 高松駅 ≈ 98 km (great-circle, vs ~130 km by road)', () => {
    const km = straightLineMeters({ latitude: 33.5672, longitude: 133.5436 }, { latitude: 34.3507, longitude: 134.0466 }) / 1000;
    expect(km).toBeGreaterThan(97);
    expect(km).toBeLessThan(100);
  });
  it('one degree of latitude ≈ 111.2 km', () => {
    expect(straightLineMeters({ latitude: 0, longitude: 0 }, { latitude: 1, longitude: 0 }) / 1000).toBeCloseTo(111.2, 0);
  });
});
