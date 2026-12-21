// DVLA registration lookup cache.
// Redis key dvla:v1:<REG> for 6 hours when REDIS_URL is up.
// If Redis is missing or a command fails, the same payload is kept in memory.

const VEHICLE_TTL_SEC = 21600;

function vehicleCacheKey(registration) {
  return "dvla:v1:" + String(registration || "").replace(/\s+/g, "").toUpperCase();
}

function createVehicleCache({ getRedis, now, ttlSec } = {}) {
  const mem = new Map();
  const ttl = Number.isFinite(ttlSec) && ttlSec > 0 ? ttlSec : VEHICLE_TTL_SEC;
  const clock = typeof now === "function" ? now : () => Date.now();

  function remember(key, value) {
    mem.set(key, { exp: clock() + ttl * 1000, value });
    if (mem.size <= 2000) return;
    const t = clock();
    for (const [k, hit] of mem) {
      if (hit.exp <= t) mem.delete(k);
    }
  }

  function recall(key) {
    const hit = mem.get(key);
    if (!hit) return null;
    if (hit.exp <= clock()) {
      mem.delete(key);
      return null;
    }
    return hit.value;
  }

  return {
    ttlSec: ttl,
    key: vehicleCacheKey,
    async get(registration) {
      const key = vehicleCacheKey(registration);
      const redis = getRedis && getRedis();
      if (redis) {
        try {
          const raw = await redis.get(key);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === "object") return parsed;
          }
          return null;
        } catch (err) {
          console.error("Vehicle cache read failed", err.message);
        }
      }
      return recall(key);
    },
    async set(registration, value) {
      const key = vehicleCacheKey(registration);
      const redis = getRedis && getRedis();
      if (redis) {
        try {
          await redis.set(key, JSON.stringify(value), { EX: ttl });
          return;
        } catch (err) {
          console.error("Vehicle cache write failed", err.message);
        }
      }
      remember(key, value);
    },
  };
}

module.exports = { createVehicleCache, vehicleCacheKey, VEHICLE_TTL_SEC };
