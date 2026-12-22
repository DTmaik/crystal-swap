"use strict";
// Crystal Swap: changes your crystals automatically in Sky Cruiser Endeavor.
// Weapon: Backbiting for the trash and Putrion, your normal crystals for Perimos and Darkan.
// Chest armor (Hard, optional): Hardy first, Poised for Perimos and Darkan.

const NAMES = require("./crystals.json");
const WEAPON = 1, BODY = 3;                        // equipment slots: weapon, chest armor
const ZONES = [9716, 9916, 9917];
const HARD_ZONE = 9916;
const HUNTING_ZONES = [716, 916, 917];             // huntingZoneId of the NPCs
const HARD = 916;
const BOSSES = {
	91650: { name: "Putrion", setup: "backbiting" },
	91606: { name: "Perimos", setup: "normal" },          // the real boss (2nd room)
	91660: { name: "Perimos clone", setup: "backbiting" }, // 1st room: shoots lasers, starts the mob phase (Hard), next to Putrion
	1000: { name: "Darkan", setup: "normal" },
	1001: { name: "Darkan", setup: "normal" }
};
const PUTRION = 91650, PERIMOS = 91606, CLONE = 91660;
const SALCATA = 91673;      // Elite Hulking Salcata (Hard)
const CHEST_CRYSTALS = 4; // crystal slots of the chest armor
const SALCATA_COUNT = 3;    // always 3 in the hallway between Putrion and Perimos
const SALCATA_MIN_Z = 2500; // hallway floor z ~2860-2970; the 1st room (mob phase, 4th Salcata) is at z ~1970
// crystal names: "<Fine|...ly> <Effect> <Gem>", e.g. "Fine Carving Niveot", "Relentlessly Bitter Niveot"
const GEMS = ["Rhomb", "Cabochon", "Hexage", "Pentant", "Concach", "Crux", "Niveot"]; // weak -> strong
const KEEP = ["Savage", "Bitter", "Focused", "Backbiting"]; // crit power: stays in the Backbiting setup
const BOSS_ONLY = ["Acrimonious", "Mutinous"];             // only works on bosses: swapped out first
const LABEL = { backbiting: "Backbiting setup", normal: "Normal setup", hardy: "Hardy armor", poised: "Poised armor" };
const STEP_WAIT = 2500;   // ms: wait for the inventory update after each crystal
const STEP_GAP = 250;     // ms between two crystals
const LOAD_DELAY = 2000;  // ms after the loading screen before switching
const KILL_DELAY = 4000;
const RETRY_DELAY = 3000; // ms before trying again when a swap did not go through
const RETRIES = 3;        // tries again this often, then gives up with a message
const RUN_MEMORY = 25 * 60 * 1000; // ms: back in the dungeon within this time after leaving = same run (if Putrion is not alive)
// tanks: no weapon crystal swap (Lancer always, Warrior / Berserker only with the tank stance)
const CLASSES = ["warrior", "lancer", "slayer", "berserker", "sorcerer", "archer", "priest", "elementalist", "soulless", "engineer", "fighter", "assassin", "glaiver"];
const STANCE_IDS = new Set([
	100200, 100201, 100202, 100203, 100298, 100299, 900100202, 900100203, // Warrior: Defensive Stance
	401400                                                                // Berserker: Intimidation
]);
const NO_CRYSTAL_MSG = ["SMT_BATTLE_CANNOT_CUSTOMIZING_ITEM_CANCEL", "SMT_BATTLE_CANNOT_CUSTOMIZING_ITEM_USE"];

// crystal name -> item ids (some names exist twice)
const BY_NAME = {};
for (const [id, name] of Object.entries(NAMES)) (BY_NAME[name] = BY_NAME[name] || []).push(Number(id));

exports.NetworkMod = function CrystalSwap(mod) {
	const cfg = mod.settings;
	const say = text => mod.command.message(`<font color="#FFFFFF">${text}</font>`);
	const dbg = text => { if (cfg.debug) say(`<font color="#AAAAAA">${text}</font>`); };
	const crystalName = id => NAMES[id] || `crystal ${id}`;
	const effect = id => { const w = (NAMES[id] || "").split(" "); return w.length >= 2 ? w[w.length - 2] : null; };
	const gemRank = id => GEMS.indexOf((NAMES[id] || "").split(" ").pop());
	const isBackbiting = id => effect(id) === "Backbiting";
	const isHardy = id => effect(id) === "Hardy";
	const isPoised = id => effect(id) === "Poised";
	// "4x Fine Poised Niveot, Fine Savage Niveot"
	const names = list => {
		const n = new Map();
		for (const id of list) n.set(id, (n.get(id) || 0) + 1);
		return [...n].map(([id, c]) => `${c > 1 ? `${c}x ` : ""}${crystalName(id)}`).join(", ") || "no crystals";
	};

	// ---------- inventory ----------
	let pages = [];
	let weapon = null;       // crystals in the weapon (item ids), null = not known yet
	let chest = null;        // crystals in the chest armor
	let bag = [];            // { id, slot, amount } of the items in the bag
	let bagKnown = false;
	let invWaiter = null;    // step waits for the next inventory update
	const gear = slot => (slot === WEAPON ? weapon : chest);
	const invKnown = () => weapon !== null && bagKnown;
	const crystalsOf = item => !item ? []
		: Array.isArray(item.crystals) ? item.crystals.filter(c => c)
		: [item.crystal1, item.crystal2, item.crystal3, item.crystal4, item.crystal5].filter(c => c);

	function inventoryChanged(wasUnknown) {
		learnNormal();
		learnHardy();
		if (invWaiter) { invWaiter(); return; }
		if (wasUnknown && invKnown() && (W.want || A.want) && !busy && !waitLoad) run(); // inventory known now (mod loaded in the dungeon)
	}

	mod.hook("S_INVEN", 18, e => {
		if (e.first) pages = [];
		pages.push(...e.items);
		if (e.more) return;
		const items = pages; pages = [];
		const wasUnknown = !invKnown();
		weapon = crystalsOf(items.find(i => i.slot === WEAPON));
		chest = crystalsOf(items.find(i => i.slot === BODY));
		bag = items.filter(i => i.slot >= 40).map(i => ({ id: i.id, slot: i.slot, amount: i.amount || 1 }));
		bagKnown = true;
		inventoryChanged(wasUnknown);
	});
	const inBag = id => bag.reduce((n, b) => n + (b.id === id ? b.amount : 0), 0);

	// Normal setup = your weapon whenever it has no Backbiting crystal
	// (not while the mod swaps, and not with fewer crystals than before: you are changing a crystal by hand)
	function learnNormal() {
		if (busy || !weapon || !weapon.length || weapon.some(isBackbiting)) return;
		if (weapon.length < cfg.normal.length || same(weapon, cfg.normal)) return;
		cfg.normal = weapon.slice();
		mod.saveSettings();
		dbg(`Normal setup learned: ${names(cfg.normal)}`);
	}

	// Hardy armor = your chest armor whenever it has no Poised crystal (same rules as above)
	function learnHardy() {
		if (busy || !chest || !chest.length || chest.some(isPoised)) return;
		if (chest.length < cfg.hardy.length || same(chest, cfg.hardy)) return;
		cfg.hardy = chest.slice();
		mod.saveSettings();
		dbg(`Hardy armor learned: ${names(cfg.hardy)}`);
	}

	// waits until an inventory update shows the change (check), a "can't change" message comes, or STEP_WAIT runs out
	// (other inventory updates, e.g. loot, are ignored)
	function waitInven(check, cb) {
		const done = ok => { if (invWaiter !== onInv) return; invWaiter = null; mod.clearTimeout(t); cb(ok); };
		const onInv = () => { if (failed || check()) done(true); };
		const t = mod.setTimeout(() => done(false), STEP_WAIT);
		invWaiter = onInv;
	}

	// ---------- state ----------
	// one channel per item: what it should have, why, retries, last error (said once)
	const W = { slot: WEAPON, want: null, reason: "", tries: 0, lastError: null, gaveUp: null, combatSaid: false, start: null };
	const A = { slot: BODY, want: null, reason: "", tries: 0, lastError: null, gaveUp: null, combatSaid: false, start: null };
	const CHANNELS = [W, A];
	let inDungeon = false;
	let inHard = false;
	let busy = false;
	let failed = null;         // system message that stopped the swap
	let pendingCombat = false;
	let waitLoad = false;      // loading screen: switch after it
	let putrionId = null;
	let retryTimer = null, killTimer = null;

	// multiset difference a - b
	function minus(a, b) {
		const rest = b.slice(), out = [];
		for (const x of a) { const i = rest.indexOf(x); if (i >= 0) rest.splice(i, 1); else out.push(x); }
		return out;
	}

	const same = (a, b) => a.length === b.length && !minus(a, b).length;

	// crystals the weapon should have, or { error }
	function weaponTarget(setup) {
		if (setup === "normal") {
			if (!cfg.normal.length) return { error: "not known yet - put your normal crystals into the weapon once (or cswap save normal)." };
			return { target: cfg.normal };
		}
		if (cfg.fixedBackbiting) return { target: cfg.fixedBackbiting };
		const base = cfg.normal.length ? cfg.normal : (weapon || []).filter(id => !isBackbiting(id));
		if (base.some(isBackbiting)) return { target: base };
		const others = base.map((id, i) => i).filter(i => !KEEP.includes(effect(base[i])));
		if (!others.length) return { error: `no crystal to swap out (${names(base)}). Use cswap save bb for a fixed setup.` };
		const out = others.find(i => BOSS_ONLY.includes(effect(base[i]))) ?? others[others.length - 1];
		const bb = (weapon || []).find(isBackbiting)
			?? bag.map(b => b.id).filter(isBackbiting).sort(bestFirst)[0];
		if (bb === undefined) return { error: "no Backbiting crystal in your inventory." };
		return { target: [...base.slice(0, out), ...base.slice(out + 1), bb] };
	}

	// best crystal first: gem (Niveot > Crux > ...), then quality (dyad > Fine > Pristine > plain)
	// e.g. Glisteningly Poised Niveot > Fine Poised Niveot > Poised Niveot > Fine Poised Crux
	function quality(id) {
		const w = crystalName(id).split(" ");
		if (w.length <= 2) return 0;
		return w[0].endsWith("ly") ? 3 : w[0] === "Fine" ? 2 : w[0] === "Pristine" ? 1 : 0;
	}
	const rank = id => gemRank(id) * 10 + quality(id);
	const bestFirst = (a, b) => rank(b) - rank(a) || b - a;

	// Hardy armor: learned, or your chest armor without Poised, or built from the Hardy crystals in your inventory
	// (each Poised in the chest and each free slot up to 4 -> your best Hardy crystal)
	function hardyBase() {
		if (cfg.hardy.length) return cfg.hardy;
		if (!chest) return null;
		if (chest.length && !chest.some(isPoised)) return chest;
		const pool = new Map();
		for (const b of bag) if (isHardy(b.id)) pool.set(b.id, (pool.get(b.id) || 0) + b.amount);
		const best = () => { const id = [...pool.keys()].filter(x => pool.get(x) > 0).sort(bestFirst)[0]; if (id !== undefined) pool.set(id, pool.get(id) - 1); return id; };
		const base = [];
		for (const id of chest) base.push(isPoised(id) ? best() ?? id : id);
		while (base.length < CHEST_CRYSTALS) { const id = best(); if (id === undefined) break; base.push(id); }
		return base.some(isHardy) ? base : null;
	}

	// crystals the chest armor should have, or { error }; note = Hardy crystals that stay (no Poised one for them)
	function armorTarget(setup) {
		const base = hardyBase();
		if (!base) return { error: "no Hardy crystals found - put your Hardy crystals into your chest armor or your inventory (or cswap save hardy)." };
		if (setup === "hardy") return { target: base };
		const pool = new Map(); // Poised crystals you have: chest + bag
		for (const id of chest || []) pool.set(id, (pool.get(id) || 0) + 1);
		for (const b of bag) pool.set(b.id, (pool.get(b.id) || 0) + b.amount);
		const target = [], kept = [];
		for (const id of base) {
			if (!isHardy(id)) { target.push(id); continue; }
			// always your best Poised crystal (Hardy Crux -> Fine Poised Niveot if you have one)
			const p = [...pool.keys()].filter(x => isPoised(x) && pool.get(x) > 0).sort(bestFirst)[0];
			if (p === undefined) { target.push(id); kept.push(id); continue; }
			pool.set(p, pool.get(p) - 1);
			target.push(p);
		}
		if (kept.length && kept.length === base.filter(isHardy).length)
			return { error: `no Poised crystals in your inventory (for ${names(kept)}).` };
		return { target, note: kept.length ? `not enough Poised crystals - ${names(kept)} stay${kept.length === 1 ? "s" : ""} in.` : null };
	}

	function setWant(ch, setup, why) {
		if (!cfg.enabled) return;
		if (ch.want !== setup) {
			ch.want = setup; ch.reason = why; ch.combatSaid = false; ch.tries = 0; ch.gaveUp = null; ch.lastError = null; ch.start = null;
			if (ch === W) tankSaid = null;
			cancelRetry();
			dbg(`want ${LABEL[setup]} (${why})`);
		}
		if (!busy && !waitLoad) run();
	}
	const setArmor = (setup, why) => { if (cfg.armor) setWant(A, setup, why); };

	// ---------- tanks ----------
	let stance = false;   // Defensive Stance / Intimidation on you
	let tankSaid = null;  // tank message once per boss (reset when the wanted setup changes)
	function myClass() {
		const c = String(mod.game.me.class || "").toLowerCase();
		if (c) return c;
		const t = mod.game.me.templateId;
		return t ? CLASSES[(t % 100) - 1] || null : null;
	}
	function tankName() {
		const c = myClass();
		if (c === "lancer") return "Lancer";
		if (c === "warrior" && stance) return "Warrior in Defensive Stance";
		if (c === "berserker" && stance) return "Berserker in Intimidation";
		return null;
	}
	function onStance(e, on) {
		if (e.target !== mod.game.me.gameId || !STANCE_IDS.has(e.id) || stance === on) return;
		stance = on;
		dbg(`tank stance ${on ? "on" : "off"}`);
		if (!on) { if (W.want && !busy && !waitLoad) run(); return; } // stance off: you play DPS, swap as usual
		// stance on with Backbiting in the weapon: back to your Normal setup
		if (!cfg.enabled || !tankName() || !weapon || !weapon.some(isBackbiting) || !cfg.normal.length || cfg.normal.some(isBackbiting)) return;
		W.want = null;
		setWant(W, "normal", "tank stance");
	}
	mod.hook("S_ABNORMALITY_BEGIN", 3, e => onStance(e, true));
	mod.hook("S_ABNORMALITY_REFRESH", 1, e => onStance(e, true));
	mod.hook("S_ABNORMALITY_END", 1, e => onStance(e, false));
	const onEnterGame = () => { stance = false; tankSaid = null; };
	mod.game.on("enter_game", onEnterGame);

	// ---------- packets ----------
	function sendUnequip(slot, item) {
		mod.send("C_UNEQUIP_ITEM", 1, { cid: mod.game.me.gameId, slot, unk: 0, item });
	}
	function sendEquip(item) {
		mod.send("C_EQUIP_ITEM", 2, { gameId: mod.game.me.gameId, slot: item.slot, unk: 0 });
	}

	// ---------- swapping ----------
	// what to do for one channel: null = nothing (done, error, tank), "combat" = wait for the fight to end, or a job
	function plan(ch) {
		if (!ch.want || ch.gaveUp === ch.want) return null;
		const t = ch === W ? weaponTarget(ch.want) : armorTarget(ch.want);
		const once = text => { if (ch.lastError !== ch.want + text) say(`${LABEL[ch.want]}: ${text}`); ch.lastError = ch.want + text; };
		const tankSkip = ch === W && tankName() && ch.reason !== "command" && ch.reason !== "tank stance";
		if (t.error) { if (!tankSkip) once(t.error); return null; } // tanks don't swap the weapon: no message about it
		const target = t.target, cur = gear(ch.slot);
		const remove = minus(cur, target), add = minus(target, cur);
		if (!remove.length && !add.length) { ch.combatSaid = false; return null; }
		if (ch === W) {
			const tank = tankName();
			if (tank && ch.reason !== "command" && ch.reason !== "tank stance") {
				// Lancer: silent. Warrior / Berserker: once per boss, so you notice if the stance is on by mistake
				if (tank !== "Lancer" && tankSaid !== ch.want) say("Tank Stance Detected - No Crystals will be swapped.");
				tankSaid = ch.want;
				return null;
			}
		}
		if (mod.game.me.inCombat) {
			if (!ch.combatSaid) say(`${LABEL[ch.want]} (${ch.reason}): in combat - switching when the fight ends.`);
			ch.combatSaid = true;
			return "combat";
		}
		const need = new Map();
		for (const id of add) need.set(id, (need.get(id) || 0) + 1);
		const missing = [...need].filter(([id, n]) => inBag(id) < n).flatMap(([id, n]) => Array(n - inBag(id)).fill(id));
		if (missing.length) { once(`not in your inventory: ${names(missing)}`); return null; }
		if (t.note) once(t.note);
		else ch.lastError = null;
		return { remove, add, target, setup: ch.want };
	}

	function run() {
		if (busy || waitLoad) return;
		if (!invKnown()) { if (W.want || A.want) dbg("inventory not known yet - waiting for it"); return; }
		for (const ch of CHANNELS) {
			const job = plan(ch);
			if (job === "combat") { pendingCombat = true; return; }
			if (!job) continue;
			busy = true; failed = null;
			// crystals before the first try: the chat line counts everything a retry finished
			if (!ch.start || ch.start.setup !== job.setup) ch.start = { setup: job.setup, list: gear(ch.slot).slice() };
			const steps = [...job.remove.map(id => ({ out: id })), ...job.add.map(id => ({ in: id }))];
			dbg(`${LABEL[job.setup]} - out: ${job.remove.length ? names(job.remove) : "-"} / in: ${job.add.length ? names(job.add) : "-"}`);
			return step(ch, steps, 0, job.setup, job.target);
		}
		pendingCombat = false;
	}

	function stop(text) {
		busy = false;
		if (text) say(text);
	}

	// swap did not go through (server busy right after a kill, loot updates ...): try again a few times
	function retry(ch, setup, text) {
		busy = false;
		if (ch.want !== setup) return run(); // a new boss was found in the meantime
		if (ch.tries >= RETRIES) {
			ch.tries = 0; ch.gaveUp = setup; ch.start = null;
			say(`${text}${RETRIES ? ` (tried ${RETRIES + 1}x)` : ""}.`);
			return run(); // the other item may still need a swap
		}
		ch.tries++;
		dbg(`${text} - trying again in ${RETRY_DELAY / 1000} s (${ch.tries}/${RETRIES})`);
		cancelRetry();
		retryTimer = mod.setTimeout(() => { retryTimer = null; if (!busy && !waitLoad) run(); }, RETRY_DELAY);
	}
	function cancelRetry() { if (retryTimer) { mod.clearTimeout(retryTimer); retryTimer = null; } }
	const count = (list, id) => (list || []).filter(x => x === id).length;

	function step(ch, steps, i, setup, target) {
		if (i >= steps.length) return finish(ch, setup, target, steps);
		const label = LABEL[setup];
		if (mod.game.me.inCombat) { pendingCombat = true; return stop(`${label}: fight started - switching when it ends.`); }
		const s = steps[i];
		const id = s.out !== undefined ? s.out : s.in, before = count(gear(ch.slot), id);
		if (s.out !== undefined) {
			sendUnequip(ch.slot, s.out);
		} else {
			const b = bag.find(x => x.id === s.in);
			if (!b) return stop(`${label}: ${crystalName(s.in)} is not in your inventory.`);
			sendEquip(b);
		}
		const changed = () => (s.out !== undefined ? count(gear(ch.slot), id) < before : count(gear(ch.slot), id) > before);
		waitInven(changed, ok => {
			if (failed) {
				if (mod.game.me.inCombat) { pendingCombat = true; return stop(`${label}: the game says you can't change crystals right now - trying again when the fight ends.`); }
				return retry(ch, setup, `${label}: the game says you can't change crystals right now`);
			}
			if (!ok) return retry(ch, setup, `${label}: the server did not change the item (${s.out !== undefined ? "take out" : "put in"} ${crystalName(id)})`);
			mod.setTimeout(() => step(ch, steps, i + 1, setup, target), STEP_GAP);
		});
	}

	function finish(ch, setup, target, steps) {
		busy = false;
		const now = gear(ch.slot);
		if (!now || !same(now, target)) return retry(ch, setup, `${LABEL[setup]}: the item did not change as expected (now: ${names(now || [])})`);
		const from = ch.start && ch.start.setup === setup ? ch.start.list : minus(now, steps.filter(x => x.in !== undefined).map(x => x.in)).concat(steps.filter(x => x.out !== undefined).map(x => x.out));
		const ins = minus(now, from), outs = minus(from, now);
		ch.start = null;
		say(`Switched to ${LABEL[setup]}${ch.reason ? ` (${ch.reason})` : ""}: ${ins.length ? names(ins) : "-"} in${outs.length ? `, ${names(outs)} out` : ""}.`);
		ch.tries = 0;
		learnNormal();
		learnHardy();
		run(); // a new boss was found during the swap, or the other item needs a swap
	}

	mod.hook("S_SYSTEM_MESSAGE", 1, e => {
		if (!busy) return;
		let id = null;
		try { id = mod.parseSystemMessage(e.message).id; } catch (err) { return; }
		if (NO_CRYSTAL_MSG.includes(id)) { failed = id; if (invWaiter) invWaiter(); }
	});

	const onLeaveCombat = () => {
		if (!pendingCombat) return;
		pendingCombat = false;
		mod.setTimeout(() => { if (!busy && !waitLoad) run(); }, 1000);
	};
	mod.game.me.on("leave_combat", onLeaveCombat);

	// ---------- Hard: Elite Hulking Salcata ----------
	let salcata = new Map();      // gameId -> true if it stands in the hallway (not the 1st room)
	let salcataDead = new Set();  // hallway Salcata that died
	let putrionSeen = false;      // Putrion seen alive in this visit (false = mod loaded / came back after Putrion)
	let putrionKilled = false;    // Salcata only count after Putrion died (the mob waves in his room spawn Salcata too)
	let perimosSeen = false;
	let salcataTimer = null;
	function resetHard() {
		salcata = new Map(); salcataDead = new Set(); putrionSeen = false; putrionKilled = false; perimosSeen = false;
		if (salcataTimer) { mod.clearTimeout(salcataTimer); salcataTimer = null; }
	}
	const salcataAlive = () => [...salcata].filter(([id, hallway]) => hallway && !salcataDead.has(id)).length;
	// all 3 dead; came back / mod loaded after Putrion: no living Salcata seen and Perimos is in sight
	const salcataClear = () => salcataDead.size >= SALCATA_COUNT || (!putrionSeen && perimosSeen && !salcataAlive());

	function salcataDied(gameId) {
		if (!salcata.get(gameId) || salcataDead.has(gameId)) return;
		if (putrionSeen && !putrionKilled) return dbg("Elite Hulking Salcata dead before Putrion - not counted");
		salcataDead.add(gameId);
		dbg(`Elite Hulking Salcata dead: ${salcataDead.size}/${SALCATA_COUNT}`);
		if (!salcataClear() || salcataTimer || A.want === "poised") return;
		const why = salcataDead.size >= SALCATA_COUNT ? `${SALCATA_COUNT} Elite Hulking Salcata dead` : "Elite Hulking Salcata dead";
		salcataTimer = mod.setTimeout(() => { salcataTimer = null; if (inHard || salcata.size) setArmor("poised", why); }, KILL_DELAY);
	}

	function hardNpc(templateId, gameId, loc, dead, how) {
		// counts the Salcata even with the Poised swap off (cswap poised can turn it on mid-run); setArmor checks the setting
		if (!cfg.enabled) return;
		if (templateId === SALCATA) {
			if (!salcata.has(gameId)) salcata.set(gameId, !!loc && loc.z > SALCATA_MIN_Z);
			if (dead) salcataDied(gameId);
			return;
		}
		if (dead) return;
		if (templateId === PUTRION || templateId === CLONE) {
			if (templateId === PUTRION) putrionSeen = true;
			return setArmor("hardy", `${BOSSES[templateId].name} ${how}`);
		}
		if (templateId === PERIMOS) {
			perimosSeen = true;
			if (salcataClear()) return setArmor("poised", `Perimos ${how}`);
			if (A.want !== "hardy") setArmor("hardy", `Perimos ${how}, Elite Hulking Salcata alive`);
			if (cfg.armor) dbg(`Perimos ${how} - Poised after the Elite Hulking Salcata (${salcataDead.size}/${SALCATA_COUNT} dead)`);
		}
		if (templateId === 1000 || templateId === 1001) setArmor("poised", `Darkan ${how}`);
	}

	// ---------- dungeon and bosses ----------
	// You leave after Putrion died (wipe, run out and back in): the run is remembered for RUN_MEMORY.
	// Back in the same dungeon -> Normal setup instead of Backbiting, the Salcata count goes on.
	// Putrion alive again = new instance -> everything starts over.
	let zone = null;
	let putrionDown = false;   // this run: Putrion is dead
	let lastRun = null;        // { zone, at, salcata, salcataDead } of the run you left after Putrion died
	mod.hook("S_LOAD_TOPO", 3, e => onLoadTopo(e));
	function onLoadTopo(e) {
		const was = inDungeon, wasHard = inHard, wasZone = zone;
		zone = e.zone;
		inDungeon = ZONES.includes(e.zone);
		inHard = e.zone === HARD_ZONE;
		const leaving = was && (!inDungeon || zone !== wasZone), entering = inDungeon && (!was || zone !== wasZone);
		if (leaving) lastRun = putrionDown ? { zone: wasZone, at: Date.now(), salcata: new Map(salcata), salcataDead: new Set(salcataDead) } : null;
		const resumed = entering && !!lastRun && lastRun.zone === zone && Date.now() - lastRun.at < RUN_MEMORY ? lastRun : null;
		if (entering) { putrionDown = !!resumed; lastRun = null; }
		putrionId = null;
		pendingCombat = false; cancelRetry();
		for (const ch of CHANNELS) { ch.tries = 0; ch.combatSaid = false; }
		if (killTimer) { mod.clearTimeout(killTimer); killTimer = null; }
		waitLoad = true; loadQueue = []; // no crystal packets during the loading screen
		if (inHard !== wasHard) {        // armor: Hard only (teleports inside keep the Salcata count)
			A.want = null; A.gaveUp = null;
			resetHard();
			if (resumed && inHard) { salcata = resumed.salcata; salcataDead = resumed.salcataDead; putrionKilled = true; } // putrionSeen stays false: Salcata may have died while you were out
			if (cfg.armor) {
				if (inHard) loadQueue.push(resumed && salcataDead.size >= SALCATA_COUNT
					? [A, "poised", `back in Sky Cruiser Endeavor, ${SALCATA_COUNT} Elite Hulking Salcata already dead`]
					: [A, "hardy", "Sky Cruiser Endeavor (Hard)"]);
				else if (cfg.restoreOnLeave) loadQueue.push([A, "hardy", "left the dungeon"]);
			}
		}
		if (inDungeon === was) return; // teleport inside the dungeon (or outside): keep the setup
		W.want = null; W.gaveUp = null; // bosses spotted during the loading screen set it again
		tankSaid = null;
		if (inDungeon) loadQueue.push(resumed ? [W, "normal", "back in Sky Cruiser Endeavor, Putrion already dead"] : [W, "backbiting", "Sky Cruiser Endeavor"]);
		else if (cfg.restoreOnLeave) loadQueue.push([W, "normal", "left the dungeon"]);
	}

	let loadQueue = []; // [channel, setup, why] to set after the loading screen
	mod.hook("C_LOAD_TOPO_FIN", "raw", () => { onLoadFin(); });
	function onLoadFin() {
		if (!waitLoad) return;
		mod.setTimeout(() => {
			waitLoad = false;
			const q = loadQueue; loadQueue = [];
			for (const [ch, setup, why] of q) if (!ch.want && cfg.enabled) { ch.want = setup; ch.reason = why; ch.tries = 0; ch.lastError = null; dbg(`want ${LABEL[setup]} (${why})`); }
			run(); // bosses spotted during the loading screen already set their setup
		}, LOAD_DELAY);
	}

	function boss(huntingZoneId, templateId, gameId, how) {
		if (!HUNTING_ZONES.includes(huntingZoneId)) return null;
		const b = BOSSES[templateId];
		if (!b) return null;
		if (templateId === PUTRION) putrionId = gameId;
		setWant(W, b.setup, `${b.name} ${how}`);
		return b;
	}

	function putrionDead() {
		putrionKilled = true;
		putrionDown = true;
		if (killTimer || W.want === "normal") return;
		dbg(`Putrion dead - switching in ${KILL_DELAY / 1000} s`);
		killTimer = mod.setTimeout(() => { killTimer = null; if (inDungeon) setWant(W, "normal", "Putrion dead"); }, KILL_DELAY);
	}

	mod.hook("S_SPAWN_NPC", 11, e => onSpawn(e));
	function onSpawn(e) {
		if (e.templateId === PUTRION && e.status !== 4 && putrionDown && HUNTING_ZONES.includes(e.huntingZoneId)) {
			putrionDown = false; // Putrion alive: a new instance, not the run you left
			if (e.huntingZoneId === HARD) resetHard();
			dbg("Putrion alive - new run");
		}
		if (e.status !== 4) boss(e.huntingZoneId, e.templateId, e.gameId, "spotted");
		if (e.huntingZoneId === HARD) hardNpc(e.templateId, e.gameId, e.loc, e.status === 4, "spotted");
	}

	mod.hook("S_BOSS_GAGE_INFO", 2, e => {
		if (!HUNTING_ZONES.includes(e.huntingZoneId) || !BOSSES[e.templateId]) return;
		if (e.templateId === PUTRION && Number(e.curHp) <= 0) return putrionDead();
		if (W.want !== BOSSES[e.templateId].setup) boss(e.huntingZoneId, e.templateId, e.id, "HP bar");
		if (e.huntingZoneId === HARD && Number(e.curHp) > 0) hardNpc(e.templateId, e.id, null, false, "HP bar");
	});

	mod.hook("S_DESPAWN_NPC", 3, e => onDespawn(e));
	function onDespawn(e) {
		if (e.type === 5 && salcata.has(e.gameId)) salcataDied(e.gameId);
		if (putrionId === null || e.gameId !== putrionId) return;
		putrionId = null;
		if (e.type === 5) putrionDead();
	}

	// ---------- command ----------
	const onOff = v => (v ? "ON" : "OFF");
	const show = setup => { const t = setup === "hardy" || setup === "poised" ? armorTarget(setup) : weaponTarget(setup); return t.error ? t.error : names(t.target); };
	const SETUPS = { bb: "backbiting", backbiting: "backbiting", normal: "normal", n: "normal", hardy: "hardy" };
	mod.command.add("cswap", (sub, arg) => {
		sub = (sub || "").toLowerCase();
		arg = (arg || "").toLowerCase();
		if (sub === "" || sub === "on" || sub === "off") {
			cfg.enabled = sub === "on" ? true : sub === "off" ? false : !cfg.enabled;
			mod.saveSettings();
			if (!cfg.enabled) { W.want = null; A.want = null; pendingCombat = false; cancelRetry(); }
			return say(`Crystal swap in Sky Cruiser Endeavor: ${onOff(cfg.enabled)}`);
		}
		if (sub === "poised" && arg !== "now") {
			// Poised swap in Hard on/off (some players keep Hardy all the way)
			cfg.armor = arg === "on" ? true : arg === "off" ? false : !cfg.armor;
			mod.saveSettings();
			say(`Poised armor swap in Sky Cruiser Endeavor (Hard): ${onOff(cfg.armor)}${cfg.armor ? "" : " - your chest armor keeps Hardy"}`);
			if (!cfg.armor) {
				A.want = null;
				if (cfg.enabled && chest && chest.some(isPoised) && cfg.hardy.length) setWant(A, "hardy", "Poised swap off"); // Poised in: Hardy back
			} else if (inHard && (salcataDead.size >= SALCATA_COUNT || (perimosSeen && salcataClear()))) setArmor("poised", "Poised swap on");
			return;
		}
		if (SETUPS[sub] || sub === "poised") {
			const s = SETUPS[sub] || "poised", ch = s === "hardy" || s === "poised" ? A : W;
			ch.want = null; ch.lastError = null; ch.tries = 0; cancelRetry();
			const was = cfg.enabled; cfg.enabled = true; setWant(ch, s, "command"); cfg.enabled = was;
			const t = ch === A ? armorTarget(s) : weaponTarget(s), now = gear(ch.slot);
			if (now && t.target && same(now, t.target)) say(`${LABEL[s]} is already on.`);
			return;
		}
		if (sub === "save") {
			const s = SETUPS[arg];
			if (!s || s === "poised") return say("cswap save bb | normal | hardy");
			const now = s === "hardy" ? chest : weapon;
			if (!now || !now.length) return say(`Your ${s === "hardy" ? "chest armor" : "weapon"} crystals are not known yet (open your inventory once).`);
			if (s === "normal") cfg.normal = now.slice(); else if (s === "hardy") cfg.hardy = now.slice(); else cfg.fixedBackbiting = now.slice();
			mod.saveSettings();
			return say(`${LABEL[s]} saved${s === "backbiting" ? " (fixed, cswap auto to undo)" : ""}: ${show(s)}`);
		}
		if (sub === "auto") {
			cfg.fixedBackbiting = null;
			mod.saveSettings();
			return say(`Backbiting setup: automatic again (${show("backbiting")})`);
		}
		if (sub === "restore") {
			cfg.restoreOnLeave = !cfg.restoreOnLeave;
			mod.saveSettings();
			return say(`Normal setup / Hardy armor when you leave the dungeon: ${onOff(cfg.restoreOnLeave)}`);
		}
		if (sub === "debug") { cfg.debug = !cfg.debug; mod.saveSettings(); return say(`Debug ${onOff(cfg.debug)}`); }
		if (sub === "info" || sub === "status") {
			say(`Class: ${myClass() || "?"}${tankName() ? ` - ${tankName()}: no automatic weapon swap` : ""}`);
			say(`On: ${onOff(cfg.enabled)}, in Sky Cruiser Endeavor: ${inDungeon ? (inHard ? "yes (Hard)" : "yes") : "no"}, Normal setup when you leave: ${onOff(cfg.restoreOnLeave)}`);
			say(`Normal (${cfg.normal.length ? "learned from your weapon" : "not known yet"}): ${cfg.normal.length ? names(cfg.normal) : "-"}`);
			say(`Backbiting (${cfg.fixedBackbiting ? "fixed" : "automatic"}): ${show("backbiting")}`);
			say(`Weapon now: ${weapon ? names(weapon) : "not known yet"}`);
			say(`Poised armor swap in Hard: ${onOff(cfg.armor)}${inHard ? ` - Elite Hulking Salcata dead: ${salcataDead.size}/${SALCATA_COUNT}` : ""}`);
			say(`Hardy armor (${cfg.hardy.length ? "learned from your chest armor" : "not known yet"}): ${cfg.hardy.length ? names(cfg.hardy) : "-"}`);
			say(`Poised armor: ${show("poised")}`);
			return say(`Chest armor now: ${chest ? names(chest) : "not known yet"}`);
		}
		[
			"cswap - on/off",
			"cswap bb / cswap normal - switch the weapon now (works everywhere)",
			"cswap poised - Poised armor swap in Hard on/off (off = Hardy all the way)",
			"cswap hardy / cswap poised now - switch the chest armor now (works everywhere)",
			"cswap save bb | normal | hardy - take the crystals in your weapon / chest armor as that setup (Normal and Hardy are learned automatically)",
			"cswap auto - Backbiting setup automatic again (after cswap save bb)",
			"cswap restore - Normal setup / Hardy armor when you leave the dungeon on/off",
			"cswap info - show setups and the crystals in your weapon and chest armor"
		].forEach(say);
	});

	this.destructor = () => {
		if (salcataTimer) mod.clearTimeout(salcataTimer);
		mod.game.me.off("leave_combat", onLeaveCombat);
		mod.game.off("enter_game", onEnterGame);
		mod.command.remove("cswap");
	};
};
