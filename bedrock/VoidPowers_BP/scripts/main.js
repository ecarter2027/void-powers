// Void Powers — Bedrock add-on (Script API @minecraft/server 2.0.0, @minecraft/server-ui 2.0.0)
// Void Codex: tap = choose your character.
// Void Core: tap = cast selected move, sneak + tap = switch move.
// Void Heart: sneak + tap when the Awakening meter is full = Ascend. Also saves you from the void.
// Rift Scythe / Phoenix Longsword: weapons with tap specials.
// Dash: sneak + jump while holding the Core or a weapon.
import { world, system, GameMode, EntityDamageCause } from "@minecraft/server";
import { ActionFormData } from "@minecraft/server-ui";

// ---------- characters ----------
const CHARS = {
  void_walker: {
    name: "Void Walker", level: 0, color: "§5",
    moves: [
      { id: "blink", name: "Blink", level: 0, cd: 30 },
      { id: "beam", name: "Void Beam", level: 5, cd: 120 },
      { id: "grip", name: "Gravity Grip", level: 10, cd: 140 },
      { id: "singularity", name: "Singularity", level: 15, cd: 220 },
      { id: "rush", name: "Phantom Rush", level: 20, cd: 160 },
      { id: "horizon", name: "Event Horizon", level: 30, cd: 600 },
    ],
  },
  phoenix9: {
    name: "Phoenix9", level: 60, color: "§c",
    moves: [
      { id: "flame_dance", name: "Flame Dance", cd: 80 },
      { id: "erasure", name: "Erasure", cd: 140 },
      { id: "lightning_cloak", name: "Lightning Cloak", cd: 400 },
      { id: "time_stop", name: "Time Stop", cd: 600 },
      { id: "flame_switch", name: "Flame Switch", cd: 10 },
      { id: "amaterasu", name: "Amaterasu Storm", cd: 900 },
    ],
  },
};
const CHAR_IDS = Object.keys(CHARS);

const SKIP_TYPES = new Set(["minecraft:item", "minecraft:xp_orb", "minecraft:arrow", "minecraft:armor_stand",
  "minecraft:painting", "minecraft:leash_knot", "minecraft:fishing_hook", "minecraft:ender_pearl",
  "minecraft:snowball", "minecraft:egg", "minecraft:thrown_trident", "minecraft:area_effect_cloud"]);
const ASCEND_TICKS = 20 * 60;
const cooldowns = new Map();   // `${playerId}:${key}` -> tick when ready
const timeStops = new Map();   // casterId -> { caster, until, frozen: [{ e, loc }] }
const cloaks = new Map();      // casterId -> until tick

// ---------- helpers ----------
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const mul = (a, s) => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const len = (a) => Math.hypot(a.x, a.y, a.z);
const norm = (a) => { const l = len(a) || 1; return mul(a, 1 / l); };
const jitter = (loc, r = 0.5, h = 2) => add(loc, { x: (Math.random() - 0.5) * r * 2, y: Math.random() * h, z: (Math.random() - 0.5) * r * 2 });

function particle(dim, id, loc) { try { dim.spawnParticle(id, loc); } catch {} }
function line(dim, id, a, b, step = 0.6) {
  const d = sub(b, a), l = len(d), n = norm(d);
  for (let s = 0; s <= l; s += step) particle(dim, id, add(a, mul(n, s)));
}
function sound(dim, id, loc, pitch = 1, volume = 1) { try { dim.playSound(id, loc, { pitch, volume }); } catch {} }
function bar(player, text) { try { player.onScreenDisplay.setActionBar(text); } catch {} }
function isCreative(p) { try { return p.getGameMode() === GameMode.Creative; } catch { return false; } }
function effect(e, id, ticks, amp = 0) { try { e.addEffect(id, ticks, { amplifier: amp, showParticles: false }); } catch {} }

function getNum(p, key, def = 0) { const v = p.getDynamicProperty(key); return typeof v === "number" ? v : def; }
function setNum(p, key, v) { p.setDynamicProperty(key, v); }
function charOf(p) { const c = p.getDynamicProperty("void:char"); return typeof c === "string" && CHARS[c] ? c : "void_walker"; }

function ascended(p) { return getNum(p, "void:ascend_until") > system.currentTick; }
function power(p) { return ascended(p) ? 2 : 1; }

function ready(p, key) { return (cooldowns.get(`${p.id}:${key}`) ?? 0) <= system.currentTick; }
function remaining(p, key) { return Math.max(0, (cooldowns.get(`${p.id}:${key}`) ?? 0) - system.currentTick); }
function startCd(p, key, ticks) {
  if (isCreative(p)) ticks = Math.min(ticks, 10);
  if (ascended(p)) ticks = Math.floor(ticks / 2);
  cooldowns.set(`${p.id}:${key}`, system.currentTick + ticks);
}

function validTarget(e, caster) {
  if (!e?.isValid || e.id === caster.id || SKIP_TYPES.has(e.typeId)) return false;
  if (e.typeId === "minecraft:player" && isCreative(e)) return false;
  return !!e.getComponent("minecraft:health");
}
function nearby(dim, loc, radius, caster) {
  return dim.getEntities({ location: loc, maxDistance: radius }).filter((e) => validTarget(e, caster));
}
function hurt(target, caster, amount, cause = EntityDamageCause.entityAttack) {
  try { target.applyDamage(amount * power(caster), { cause, damagingEntity: caster }); } catch {}
}
function push(e, v) {
  try {
    if (e.typeId === "minecraft:player") e.applyKnockback({ x: v.x, z: v.z }, Math.max(-2, Math.min(2, v.y)));
    else e.applyImpulse(v);
  } catch {}
}
function lookTarget(p, dist) {
  for (const h of p.getEntitiesFromViewDirection({ maxDistance: dist })) if (validTarget(h.entity, p)) return h.entity;
  return undefined;
}
function lookPoint(p, dist) {
  const head = p.getHeadLocation(), dir = p.getViewDirection();
  const hit = p.getBlockFromViewDirection({ maxDistance: dist });
  if (hit) {
    const pt = add(hit.block.location, hit.faceLocation);
    return { point: pt, block: hit.block, dist: len(sub(pt, head)) };
  }
  return { point: add(head, mul(dir, dist)), block: undefined, dist };
}
function passable(dim, loc) {
  try {
    const b = dim.getBlock(loc);
    return !b || b.isAir || b.isLiquid;
  } catch { return false; }
}
function repeat(times, every, fn, done) {
  let i = 0;
  const id = system.runInterval(() => {
    try { if (fn(i) === false) { system.clearRun(id); done?.(); return; } } catch { system.clearRun(id); return; }
    if (++i >= times) { system.clearRun(id); try { done?.(); } catch {} }
  }, every);
}
function mainhand(p) { try { return p.getComponent("minecraft:equippable")?.getEquipment("Mainhand")?.typeId; } catch { return undefined; } }
function hasItem(p, typeId) {
  const inv = p.getComponent("minecraft:inventory")?.container;
  if (!inv) return false;
  for (let i = 0; i < inv.size; i++) if (inv.getItem(i)?.typeId === typeId) return true;
  return false;
}

// ---------- progression ----------
function unlockedLevel(p) {
  const best = Math.max(getNum(p, "void:best_level"), p.level);
  if (best > getNum(p, "void:best_level")) setNum(p, "void:best_level", best);
  return isCreative(p) ? 999 : best;
}
function isUnlocked(p, thing) { return unlockedLevel(p) >= (thing.level ?? 0); }
function addMeter(p, amount) {
  if (ascended(p)) return;
  const before = getNum(p, "void:meter");
  const after = Math.min(100, before + amount);
  setNum(p, "void:meter", after);
  if (before < 100 && after >= 100) {
    p.sendMessage("§5§lThe void stirs within you... §r§dSneak + use the Void Heart to Ascend.");
    sound(p.dimension, "mob.wither.ambient", p.location, 0.6, 0.6);
  }
}

// =====================================================================
// VOID WALKER
// =====================================================================
function blink(p) {
  const { point, block } = lookPoint(p, 30 * power(p));
  let dest = point;
  if (block) {
    const above = block.above(1), above2 = block.above(2);
    dest = above?.isAir && above2?.isAir ? { x: block.location.x + 0.5, y: block.location.y + 1, z: block.location.z + 0.5 }
                                         : sub(point, mul(p.getViewDirection(), 1));
  }
  const dim = p.dimension;
  for (let i = 0; i < 6; i++) particle(dim, "void:purple_spark", jitter(p.location));
  sound(dim, "mob.endermen.portal", p.location);
  p.teleport(dest, { keepVelocity: false });
  particle(dim, "minecraft:dragon_breath_trail", add(dest, { x: 0, y: 1, z: 0 }));
  sound(dim, "mob.endermen.portal", dest, 1.4);
  effect(p, "slow_falling", 20);
  return true;
}

function beam(p) {
  const dim = p.dimension;
  sound(dim, "mob.enderdragon.growl", p.location, 1.6, 0.6);
  repeat(25, 2, (i) => {
    if (!p.isValid) return false;
    const head = p.getHeadLocation(), dir = p.getViewDirection();
    const range = Math.min(40, lookPoint(p, 40).dist);
    for (let d = 1; d < range; d += 0.8) {
      const pt = add(head, mul(dir, d));
      particle(dim, "minecraft:dragon_breath_trail", pt);
      if (i % 3 === 0 && d % 4 < 0.8) particle(dim, "void:purple_spark", pt);
    }
    particle(dim, "minecraft:sonic_explosion", add(head, mul(dir, range)));
    if (i % 2 === 0) {
      for (const h of p.getEntitiesFromViewDirection({ maxDistance: range })) {
        if (!validTarget(h.entity, p)) continue;
        hurt(h.entity, p, 3);
        push(h.entity, mul(dir, 0.4));
      }
    }
    if (i % 5 === 0) sound(dim, "beacon.ambient", p.location, 2, 1);
  });
  return true;
}

function grip(p) {
  const t = lookTarget(p, 30);
  if (!t) { bar(p, "§cNo target in sight"); return false; }
  const dim = p.dimension;
  sound(dim, "mob.evocation_illager.prepare_attack", t.location, 0.5);
  effect(t, "levitation", 30, 6);
  repeat(30, 1, () => {
    if (!t.isValid) return false;
    particle(dim, "void:purple_spark", jitter(t.location));
  }, () => {
    if (!t.isValid) return;
    try { t.removeEffect("levitation"); } catch {}
    push(t, { x: 0, y: -4, z: 0 });
    system.runTimeout(() => {
      if (!t.isValid) return;
      hurt(t, p, 12);
      particle(dim, "minecraft:huge_explosion_emitter", t.location);
      sound(dim, "random.explode", t.location, 0.7);
      for (const e of nearby(dim, t.location, 4, p)) if (e.id !== t.id) { hurt(e, p, 5); push(e, { x: 0, y: 0.6, z: 0 }); }
    }, 8);
  });
  return true;
}

function singularity(p) {
  const dim = p.dimension;
  const center = add(lookPoint(p, 20).point, { x: 0, y: 1.5, z: 0 });
  const radius = 10 * power(p);
  sound(dim, "mob.wither.spawn", center, 1.8, 0.7);
  repeat(40, 2, (i) => {
    for (let k = 0; k < 10; k++) {
      const a = (k / 10) * Math.PI * 2 + i * 0.4, r = 2.5 - (i % 10) * 0.2;
      particle(dim, "minecraft:dragon_breath_trail", add(center, { x: Math.cos(a) * r, y: Math.sin(a * 2) * 0.4, z: Math.sin(a) * r }));
    }
    particle(dim, "void:black_flame", center);
    for (const e of nearby(dim, center, radius, p)) {
      const toC = sub(center, e.location);
      push(e, mul(norm(toC), Math.min(0.6, 0.15 + 2 / (len(toC) + 1))));
      if (i % 5 === 0 && len(toC) < 3) hurt(e, p, 3);
    }
    if (i % 10 === 0) sound(dim, "portal.portal", center, 0.5, 0.8);
  }, () => {
    particle(dim, "minecraft:huge_explosion_emitter", center);
    sound(dim, "random.explode", center, 0.5, 1.2);
    for (const e of nearby(dim, center, radius * 0.7, p)) {
      hurt(e, p, 14);
      push(e, add(mul(norm(sub(e.location, center)), 2), { x: 0, y: 0.8, z: 0 }));
    }
  });
  return true;
}

function rush(p) {
  const t = lookTarget(p, 25);
  if (!t) { bar(p, "§cNo target in sight"); return false; }
  const dim = p.dimension;
  repeat(6, 4, (i) => {
    if (!t.isValid || !p.isValid) return false;
    const a = Math.random() * Math.PI * 2;
    const spot = add(t.location, { x: Math.cos(a) * 1.8, y: 0.2, z: Math.sin(a) * 1.8 });
    particle(dim, "void:purple_spark", p.location);
    p.teleport(spot, { facingLocation: add(t.location, { x: 0, y: 1, z: 0 }) });
    hurt(t, p, i === 5 ? 8 : 4);
    if (i === 5) push(t, { x: 0, y: 1.2, z: 0 });
    particle(dim, "minecraft:sonic_explosion", add(t.location, { x: 0, y: 1, z: 0 }));
    sound(dim, "mob.endermen.portal", spot, 1.2 + i * 0.1);
  });
  return true;
}

function horizon(p) {
  const dim = p.dimension, center = add(p.location, { x: 0, y: 1, z: 0 });
  const radius = 16 * power(p);
  effect(p, "resistance", 80, 4);
  sound(dim, "mob.enderdragon.growl", center, 0.5, 2);
  repeat(30, 2, (i) => {
    const r = radius * (1 - i / 30);
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      particle(dim, "minecraft:dragon_breath_trail", add(p.location, { x: Math.cos(a) * r, y: 0.5, z: Math.sin(a) * r }));
    }
    for (const e of nearby(dim, p.location, radius, p)) push(e, mul(norm(sub(p.location, e.location)), 0.35));
  }, () => {
    for (let k = 0; k < 4; k++) particle(dim, "minecraft:huge_explosion_emitter", add(p.location, { x: (k % 2) * 4 - 2, y: 1, z: Math.floor(k / 2) * 4 - 2 }));
    sound(dim, "random.explode", p.location, 0.4, 2);
    for (const e of nearby(dim, p.location, radius, p)) {
      hurt(e, p, 24);
      push(e, add(mul(norm(sub(e.location, p.location)), 3), { x: 0, y: 1.5, z: 0 }));
    }
  });
  return true;
}

function crescent(p) {
  const dim = p.dimension, dir = p.getViewDirection();
  const side = norm({ x: -dir.z, y: 0, z: dir.x });
  let pos = add(p.getHeadLocation(), mul(dir, 1));
  const hit = new Set();
  sound(dim, "item.trident.throw", p.location, 0.6);
  repeat(14, 1, () => {
    pos = add(pos, mul(dir, 1.6));
    for (let s = -1.5; s <= 1.5; s += 0.5) particle(dim, "minecraft:dragon_breath_trail", add(pos, mul(side, s)));
    for (const e of nearby(dim, pos, 2.2, p)) {
      if (hit.has(e.id)) continue;
      hit.add(e.id); hurt(e, p, 8); push(e, add(mul(dir, 0.8), { x: 0, y: 0.3, z: 0 }));
      effect(e, "wither", 60, 0);
    }
    if (!passable(dim, pos)) return false;
  });
}

// =====================================================================
// PHOENIX9 — black / red flames, purple lightning, time stop
// =====================================================================
function blackFlame(p) { return p.getDynamicProperty("void:flame") !== "red"; }
function flameId(p) { return blackFlame(p) ? "void:black_flame" : "void:red_flame"; }
function flameDmg(p, base) { return blackFlame(p) ? base * 1.25 : base; }
function burn(p, t, secs) {
  try { t.setOnFire(secs, true); } catch {}
  if (blackFlame(p)) effect(t, "wither", secs * 20, 1);   // black flames keep eating at you
}
function flameBurst(dim, id, loc, n = 6, r = 0.6, h = 1.5) { for (let i = 0; i < n; i++) particle(dim, id, jitter(loc, r, h)); }

function flameDance(p) {
  const dim = p.dimension, d = p.getViewDirection(), dir = norm({ x: d.x, y: 0, z: d.z });
  const hit = new Set();
  sound(dim, "mob.blaze.shoot", p.location, 0.7);
  repeat(10, 1, (i) => {
    const next = add(p.location, mul(dir, 1));
    if (!passable(dim, add(next, { x: 0, y: 0.5, z: 0 })) || !passable(dim, add(next, { x: 0, y: 1.5, z: 0 }))) return false;
    p.teleport(next, { keepVelocity: false });
    const a = i * 1.2;
    for (let k = 0; k < 6; k++) {
      const ang = a + (k / 6) * Math.PI * 2;
      particle(dim, flameId(p), add(p.location, { x: Math.cos(ang) * 2, y: 1 + Math.sin(ang * 2) * 0.5, z: Math.sin(ang) * 2 }));
    }
    for (const e of nearby(dim, p.location, 3, p)) {
      if (hit.has(e.id)) continue;
      hit.add(e.id); hurt(e, p, flameDmg(p, 7)); burn(p, e, 5);
      push(e, add(mul(dir, 0.6), { x: 0, y: 0.4, z: 0 }));
    }
    if (i % 3 === 0) sound(dim, "item.trident.riptide_1", p.location, 1.4, 0.6);
  });
  return true;
}

function erasure(p) {
  const dim = p.dimension, dir = p.getViewDirection();
  let pos = add(p.getHeadLocation(), mul(dir, 1.2));
  sound(dim, "mob.warden.sonic_charge", p.location, 1.5, 0.8);
  const implode = (center) => {
    sound(dim, "mob.wither.break_block", center, 0.5, 1);
    repeat(12, 1, (i) => {
      const r = 4 * (1 - i / 12);
      for (let k = 0; k < 10; k++) {
        const ang = (k / 10) * Math.PI * 2 + i * 0.5;
        particle(dim, "void:purple_spark", add(center, { x: Math.cos(ang) * r, y: Math.sin(ang) * r * 0.5, z: Math.sin(ang) * r }));
      }
      for (const e of nearby(dim, center, 6, p)) push(e, mul(norm(sub(center, e.location)), 0.4));
    }, () => {
      particle(dim, "minecraft:sonic_explosion", center);
      flameBurst(dim, "void:black_flame", center, 12, 1.5, 1.5);
      sound(dim, "mob.warden.sonic_boom", center, 1.2, 1);
      for (const e of nearby(dim, center, 4.5, p)) hurt(e, p, 18, EntityDamageCause.magic); // erasure ignores armor
    });
  };
  repeat(40, 1, () => {
    pos = add(pos, mul(dir, 1.3));
    particle(dim, "void:purple_spark", pos);
    particle(dim, "void:black_flame", pos);
    if (nearby(dim, pos, 1.6, p).length || !passable(dim, pos)) { implode(pos); return false; }
  }, () => {});
  return true;
}

function lightningCloak(p) {
  const dur = 20 * 15 * power(p);
  cloaks.set(p.id, system.currentTick + dur);
  effect(p, "speed", dur, 1); effect(p, "strength", dur, 0); effect(p, "jump_boost", dur, 1);
  sound(p.dimension, "ambient.weather.thunder", p.location, 1.6, 0.6);
  flameBurst(p.dimension, "void:purple_spark", p.location, 20, 1, 2);
  bar(p, "§dLightning Cloak!");
  return true;
}
function cloakTick(p) {
  const until = cloaks.get(p.id);
  if (!until) return;
  if (until < system.currentTick || !p.isValid) { cloaks.delete(p.id); return; }
  const dim = p.dimension;
  if (system.currentTick % 2 === 0) {
    const a = jitter(p.location, 0.5, 2), b = jitter(p.location, 0.5, 2);
    line(dim, "void:purple_spark", a, b, 0.25);
  }
  if (system.currentTick % 10 === 0) {
    const foes = nearby(dim, p.location, 8, p).sort((x, y) => len(sub(x.location, p.location)) - len(sub(y.location, p.location)));
    const t = foes[0];
    if (t) {
      line(dim, "void:purple_spark", add(p.location, { x: 0, y: 1.2, z: 0 }), add(t.location, { x: 0, y: 1, z: 0 }), 0.3);
      hurt(t, p, 4); effect(t, "slowness", 30, 2);
      sound(dim, "mob.guardian.attack_loop", t.location, 2, 0.3);
    }
  }
}

function timeStop(p) {
  if (timeStops.has(p.id)) { releaseTimeStop(p.id); return false; }
  const dim = p.dimension, radius = 40 * power(p);
  const frozen = [];
  for (const e of dim.getEntities({ location: p.location, maxDistance: radius })) {
    if (e.id === p.id || e.typeId === "minecraft:item" || e.typeId === "minecraft:xp_orb") continue;
    if (e.typeId === "minecraft:player" && isCreative(e)) continue;
    frozen.push({ e, loc: e.location });
    if (e.getComponent("minecraft:health")) {
      effect(e, "slowness", 420, 255); effect(e, "weakness", 420, 255); effect(e, "mining_fatigue", 420, 255);
    }
  }
  timeStops.set(p.id, { caster: p, until: system.currentTick + 200 * power(p), frozen });
  sound(dim, "beacon.deactivate", p.location, 0.5, 2);
  sound(dim, "block.bell.hit", p.location, 0.5, 2);
  try { p.camera.fade({ fadeColor: { red: 0.55, green: 0.55, blue: 0.6 }, fadeTime: { fadeInTime: 0.15, holdTime: 0.1, fadeOutTime: 0.6 } }); } catch {}
  for (let k = 0; k < 24; k++) {
    const a = (k / 24) * Math.PI * 2;
    particle(dim, "void:purple_spark", add(p.location, { x: Math.cos(a) * 3, y: 1, z: Math.sin(a) * 3 }));
  }
  p.sendMessage("§d§lTime Stop. §r§7Use it again to let time flow.");
  return false; // cooldown starts on release
}
function releaseTimeStop(id) {
  const ts = timeStops.get(id);
  if (!ts) return;
  timeStops.delete(id);
  for (const { e } of ts.frozen) {
    if (!e.isValid) continue;
    for (const fx of ["slowness", "weakness", "mining_fatigue"]) try { e.removeEffect(fx); } catch {}
  }
  if (ts.caster.isValid) {
    sound(ts.caster.dimension, "beacon.activate", ts.caster.location, 1.5, 2);
    startCd(ts.caster, "time_stop", 600);
    bar(ts.caster, "§dTime flows again.");
  }
}
function timeStopTick() {
  for (const [id, ts] of timeStops) {
    if (!ts.caster.isValid || system.currentTick > ts.until) { releaseTimeStop(id); continue; }
    for (const f of ts.frozen) {
      if (!f.e.isValid) continue;
      try { f.e.teleport(f.loc, { keepVelocity: false }); } catch {}
      try { f.e.clearVelocity(); } catch {}
    }
    if (system.currentTick % 20 === 0) bar(ts.caster, `§d§lTIME STOP §r§7${Math.ceil((ts.until - system.currentTick) / 20)}s`);
  }
}

function flameSwitch(p) {
  const black = !blackFlame(p);
  p.setDynamicProperty("void:flame", black ? "black" : "red");
  flameBurst(p.dimension, flameId(p), p.location, 16, 0.8, 2);
  sound(p.dimension, "mob.blaze.breathe", p.location, black ? 0.5 : 1.3);
  bar(p, black ? "§8§lBlack Flame §r§7— withering, harder hitting" : "§c§lRed Flame §r§7— burning, wider");
  return true;
}

function amaterasu(p) {
  const dim = p.dimension, black = blackFlame(p), id = flameId(p);
  const radius = (black ? 14 : 18) * power(p);
  try {
    p.camera.fade({ fadeColor: black ? { red: 0.05, green: 0, blue: 0.05 } : { red: 0.6, green: 0.05, blue: 0.05 },
                    fadeTime: { fadeInTime: 0.3, holdTime: 0.5, fadeOutTime: 1 } });
  } catch {}
  effect(p, "resistance", 120, 4);
  sound(dim, "mob.enderdragon.growl", p.location, 0.6, 2);
  sound(dim, "ambient.weather.thunder", p.location, 0.6, 2);
  repeat(25, 4, (i) => {
    if (!p.isValid) return false;
    const foes = nearby(dim, p.location, radius, p);
    const spots = foes.sort(() => Math.random() - 0.5).slice(0, 3).map((e) => e.location);
    for (let k = 0; k < 2; k++) {
      const a = Math.random() * Math.PI * 2, r = Math.random() * radius;
      spots.push(add(p.location, { x: Math.cos(a) * r, y: 0, z: Math.sin(a) * r }));
    }
    for (const s of spots) {
      for (let y = 0; y < 8; y += 0.5) particle(dim, id, add(s, { x: (Math.random() - 0.5) * 0.8, y, z: (Math.random() - 0.5) * 0.8 }));
      for (const e of nearby(dim, s, 2.2, p)) { hurt(e, p, flameDmg(p, 5)); burn(p, e, 8); }
    }
    if (i % 4 === 0) sound(dim, "mob.blaze.shoot", p.location, 0.5, 1.5);
  }, () => {
    flameBurst(dim, id, p.location, 30, 4, 3);
    for (const e of nearby(dim, p.location, radius, p)) { hurt(e, p, flameDmg(p, 10)); burn(p, e, 10); push(e, { x: 0, y: 1, z: 0 }); }
    sound(dim, "random.explode", p.location, 0.6, 2);
  });
  return true;
}

// Phoenix Longsword specials
function iaido(p) {
  const dim = p.dimension, d = p.getViewDirection(), dir = norm({ x: d.x, y: 0, z: d.z });
  const start = p.location;
  let end = start;
  for (let s = 1; s <= 8; s++) {
    const nx = add(start, mul(dir, s));
    if (!passable(dim, add(nx, { x: 0, y: 0.5, z: 0 })) || !passable(dim, add(nx, { x: 0, y: 1.5, z: 0 }))) break;
    end = nx;
  }
  const victims = new Map();
  for (let s = 0; s <= len(sub(end, start)); s += 1) {
    for (const e of nearby(dim, add(start, mul(dir, s)), 2.2, p)) victims.set(e.id, e);
  }
  p.teleport(end, { keepVelocity: false });
  sound(dim, "item.trident.return", end, 1.8, 1);
  line(dim, flameId(p), add(start, { x: 0, y: 1, z: 0 }), add(end, { x: 0, y: 1, z: 0 }), 0.4);
  system.runTimeout(() => {   // the cut lands a moment after the draw
    for (const e of victims.values()) {
      if (!e.isValid) continue;
      const side = norm({ x: -dir.z, y: 0, z: dir.x });
      line(dim, "void:purple_spark", add(e.location, add(mul(side, -1.5), { x: 0, y: 2, z: 0 })), add(e.location, mul(side, 1.5)), 0.2);
      hurt(e, p, flameDmg(p, 12)); burn(p, e, 4);
    }
    if (victims.size) sound(dim, "random.anvil_land", end, 2, 0.4);
  }, 8);
}
function flameWheel(p) {
  const dim = p.dimension;
  push(p, { x: 0, y: -2, z: 0 });
  sound(dim, "mob.blaze.shoot", p.location, 0.5);
  repeat(30, 1, (i) => {
    if (!p.isValid) return false;
    for (let k = 0; k < 3; k++) {
      const a = i * 0.9 + (k / 3) * Math.PI * 2;
      particle(dim, flameId(p), add(p.location, { x: Math.cos(a) * 1.5, y: 1 + Math.sin(a) * 1.5, z: Math.sin(a) * 1.5 }));
    }
    if (p.isOnGround) return false;
  }, () => {
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2;
      particle(dim, flameId(p), add(p.location, { x: Math.cos(a) * 5, y: 0.3, z: Math.sin(a) * 5 }));
    }
    sound(dim, "random.explode", p.location, 1.2, 0.8);
    for (const e of nearby(dim, p.location, 5.5, p)) {
      hurt(e, p, flameDmg(p, 10)); burn(p, e, 5);
      push(e, add(mul(norm(sub(e.location, p.location)), 1.2), { x: 0, y: 0.6, z: 0 }));
    }
  });
}
function judgement(p) {
  const dim = p.dimension, d = p.getViewDirection(), dir = norm({ x: d.x, y: 0, z: d.z });
  const origin = p.location;
  effect(p, "slowness", 15, 3);
  sound(dim, "mob.ravager.roar", origin, 0.6, 1);
  repeat(8, 2, (i) => {
    const at = add(origin, mul(dir, 2 + i * 2));
    particle(dim, "minecraft:huge_explosion_emitter", at);
    flameBurst(dim, flameId(p), at, 10, 1, 3);
    sound(dim, "random.explode", at, 1.4, 0.7);
    for (const e of nearby(dim, at, 2.5, p)) { hurt(e, p, flameDmg(p, 14)); burn(p, e, 5); push(e, { x: 0, y: 1.3, z: 0 }); }
  });
}

const MOVE_FN = {
  blink, beam, grip, singularity, rush, horizon,
  flame_dance: flameDance, erasure, lightning_cloak: lightningCloak, time_stop: timeStop, flame_switch: flameSwitch, amaterasu,
};

// ---------- ascension ----------
function ascend(p) {
  if (ascended(p)) { bar(p, `§dAscended: ${Math.ceil((getNum(p, "void:ascend_until") - system.currentTick) / 20)}s left`); return; }
  if (getNum(p, "void:meter") < 100 && !isCreative(p)) { bar(p, `§7Awakening: ${Math.floor(getNum(p, "void:meter"))}%  — fight to fill it`); return; }
  setNum(p, "void:meter", 0);
  setNum(p, "void:ascend_until", system.currentTick + ASCEND_TICKS);
  const fx = { strength: 1, resistance: 2, regeneration: 1, speed: 1, jump_boost: 1, fire_resistance: 0 };
  for (const id in fx) effect(p, id, ASCEND_TICKS, fx[id]);
  const dim = p.dimension;
  particle(dim, "minecraft:huge_explosion_emitter", p.location);
  flameBurst(dim, charOf(p) === "phoenix9" ? flameId(p) : "void:purple_spark", p.location, 30, 1.5, 2.5);
  sound(dim, "mob.wither.spawn", p.location, 0.8, 1);
  for (const e of nearby(dim, p.location, 8, p)) push(e, add(mul(norm(sub(e.location, p.location)), 2), { x: 0, y: 0.8, z: 0 }));
  p.sendMessage("§5§lASCENDED §r§d— powers doubled, cooldowns halved for 60s.");
}

// ---------- character select ----------
function openCodex(p) {
  const form = new ActionFormData().title("§5Void Codex").body(`Current: ${CHARS[charOf(p)].color}${CHARS[charOf(p)].name}\n§7Best level reached: ${unlockedLevel(p) >= 999 ? "∞ (creative)" : unlockedLevel(p)}`);
  for (const id of CHAR_IDS) {
    const c = CHARS[id];
    form.button(isUnlocked(p, c) ? `${c.color}${c.name}` : `§8${c.name}\n§7Unlocks at level ${c.level}`);
  }
  form.show(p).then((res) => {
    if (res.canceled || res.selection === undefined) return;
    const id = CHAR_IDS[res.selection], c = CHARS[id];
    if (!isUnlocked(p, c)) { p.sendMessage(`§c${c.name} unlocks at level ${c.level}.`); return; }
    if (timeStops.has(p.id)) releaseTimeStop(p.id);
    cloaks.delete(p.id);
    p.setDynamicProperty("void:char", id);
    p.sendMessage(`§7You are now ${c.color}§l${c.name}§r§7. Moves: ${c.moves.map((m) => m.name).join(", ")}`);
    flameBurst(p.dimension, id === "phoenix9" ? flameId(p) : "void:purple_spark", p.location, 20, 1, 2);
    sound(p.dimension, "random.levelup", p.location, 0.8, 0.6);
  }).catch(() => {});
}

// ---------- events ----------
world.afterEvents.itemUse.subscribe(({ source: p, itemStack }) => {
  if (p?.typeId !== "minecraft:player") return;
  const type = itemStack.typeId;
  const cid = charOf(p), ch = CHARS[cid];

  if (type === "void:void_codex") {
    openCodex(p);
  } else if (type === "void:void_core") {
    const key = `void:move_${cid}`;
    let idx = getNum(p, key);
    if (p.isSneaking) {
      for (let n = 0; n < ch.moves.length; n++) {
        idx = (idx + 1) % ch.moves.length;
        if (isUnlocked(p, ch.moves[idx])) break;
      }
      setNum(p, key, idx);
      bar(p, `${ch.color}${ch.name} §8» §d${ch.moves[idx].name}`);
      sound(p.dimension, "random.click", p.location, 1.5, 0.5);
      return;
    }
    const move = ch.moves[idx] ?? ch.moves[0];
    if (!isUnlocked(p, move)) { bar(p, `§c${move.name} unlocks at level ${move.level}`); return; }
    const isRelease = move.id === "time_stop" && timeStops.has(p.id);
    if (!isRelease && !ready(p, move.id)) { bar(p, `§7${move.name}: ${(remaining(p, move.id) / 20).toFixed(1)}s`); return; }
    if (MOVE_FN[move.id](p)) startCd(p, move.id, move.cd);
  } else if (type === "void:rift_blade") {
    if (!ready(p, "crescent")) return;
    crescent(p); startCd(p, "crescent", 30);
  } else if (type === "void:phoenix_longsword") {
    if (cid !== "phoenix9") { bar(p, "§7Only §cPhoenix9§7 can unleash this blade."); return; }
    if (p.isSneaking) {
      if (!ready(p, "judgement")) { bar(p, `§7Judgement: ${(remaining(p, "judgement") / 20).toFixed(1)}s`); return; }
      judgement(p); startCd(p, "judgement", 120);
    } else if (!p.isOnGround) {
      if (!ready(p, "flame_wheel")) return;
      flameWheel(p); startCd(p, "flame_wheel", 60);
    } else {
      if (!ready(p, "iaido")) return;
      iaido(p); startCd(p, "iaido", 40);
    }
  } else if (type === "void:void_heart") {
    if (p.isSneaking) ascend(p);
    else bar(p, `§5Awakening: §d${Math.floor(getNum(p, "void:meter"))}%${ascended(p) ? " §l(ASCENDED)" : ""}`);
  }
});

world.afterEvents.entityHitEntity.subscribe(({ damagingEntity: p, hitEntity: t }) => {
  if (p?.typeId !== "minecraft:player" || !validTarget(t, p)) return;
  const held = mainhand(p);
  if (held === "void:rift_blade") {
    effect(t, "wither", 60, ascended(p) ? 2 : 0);
    particle(p.dimension, "minecraft:dragon_breath_trail", add(t.location, { x: 0, y: 1, z: 0 }));
  } else if (held === "void:phoenix_longsword") {
    burn(p, t, 3);
    flameBurst(p.dimension, flameId(p), t.location, 5, 0.4, 1.8);
  }
});

world.afterEvents.entityHurt.subscribe(({ hurtEntity, damage, damageSource }) => {
  const attacker = damageSource.damagingEntity;
  if (attacker?.typeId === "minecraft:player" && attacker.id !== hurtEntity.id) addMeter(attacker, damage * 1.5);
  if (hurtEntity.typeId === "minecraft:player") addMeter(hurtEntity, damage * 3);
});

world.afterEvents.playerLeave.subscribe(({ playerId }) => {
  if (timeStops.has(playerId)) releaseTimeStop(playerId);
  cloaks.delete(playerId);
});

// ---------- tick loop ----------
const lastJump = new Map();
const DASH_ITEMS = new Set(["void:void_core", "void:rift_blade", "void:phoenix_longsword"]);
system.runInterval(() => {
  timeStopTick();
  for (const p of world.getAllPlayers()) {
    try {
      const held = mainhand(p), cid = charOf(p), ch = CHARS[cid];

      // Dash: sneak + jump
      let jumping = false;
      try { jumping = p.isJumping; } catch {}
      if (DASH_ITEMS.has(held) && p.isSneaking && jumping && !lastJump.get(p.id) && ready(p, "dash")) {
        const d = p.getViewDirection(), h = norm({ x: d.x, y: 0, z: d.z });
        p.applyKnockback({ x: h.x * 3.2, z: h.z * 3.2 }, 0.25);
        effect(p, "resistance", 8, 255);
        flameBurst(p.dimension, cid === "phoenix9" ? flameId(p) : "void:purple_spark", p.location, 8, 0.5, 1.8);
        sound(p.dimension, "mob.endermen.portal", p.location, 1.8, 0.6);
        startCd(p, "dash", 20);
      }
      lastJump.set(p.id, jumping);

      // Phoenix9 passive: Resistance IV at all times
      if (cid === "phoenix9" && system.currentTick % 40 === 0) effect(p, "resistance", 60, 3);
      cloakTick(p);

      if (held === "void:void_core" && system.currentTick % 5 === 0 && !timeStops.has(p.id)) {
        const m = ch.moves[getNum(p, `void:move_${cid}`)] ?? ch.moves[0];
        const cd = remaining(p, m.id);
        const meter = ascended(p) ? "§l§dASCENDED" : `§5Awakening ${Math.floor(getNum(p, "void:meter"))}%`;
        const flame = cid === "phoenix9" ? (blackFlame(p) ? " §8[Black]" : " §c[Red]") : "";
        bar(p, `${ch.color}${ch.name}${flame} §8» §d${m.name} ${cd ? `§7(${(cd / 20).toFixed(1)}s)` : "§aREADY"}  §8|  ${meter}`);
      }

      if (ascended(p) && system.currentTick % 4 === 0) {
        particle(p.dimension, cid === "phoenix9" ? flameId(p) : "void:purple_spark", jitter(p.location));
      }

      // Void Heart rescue
      if (system.currentTick % 5 === 0 && p.location.y < p.dimension.heightRange.min - 4 && hasItem(p, "void:void_heart")) {
        const sp = p.getSpawnPoint();
        if (sp) p.teleport({ x: sp.x + 0.5, y: sp.y, z: sp.z + 0.5 }, { dimension: sp.dimension });
        else {
          const ws = world.getDefaultSpawnLocation();
          p.teleport({ x: ws.x + 0.5, y: Math.min(ws.y, 320), z: ws.z + 0.5 }, { dimension: world.getDimension("overworld") });
        }
        effect(p, "slow_falling", 200); effect(p, "resistance", 100, 4);
        p.sendMessage("§5The void refuses to take you.");
      }
    } catch {}
  }
}, 1);
