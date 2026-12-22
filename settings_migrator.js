"use strict";

const DefaultSettings = {
	enabled: true,
	restoreOnLeave: true,  // Normal setup (and Hardy armor after Hard) when you leave Sky Cruiser Endeavor
	debug: false,
	armor: false,          // cswap poised (off by default): Sky Cruiser Endeavor Hard: Hardy armor until the 3 Elite Hulking Salcata are dead, Poised for Perimos and Darkan
	normal: [],            // Normal setup: learned from your weapon (any crystals without Backbiting)
	fixedBackbiting: null, // null = automatic (Normal setup, one crystal swapped for Backbiting); or a list (cswap save bb)
	hardy: []              // Hardy armor: learned from your chest armor (any crystals without Poised)
};

const isList = v => Array.isArray(v) && v.length > 0 && v.every(x => Number.isInteger(x));

// keeps saved values of known options, adds new ones, drops unknown ones
module.exports = function MigrateSettings(from_ver, to_ver, settings) {
	settings = settings || {};
	const out = {};
	for (const [key, def] of Object.entries(DefaultSettings)) {
		const saved = settings[key];
		if (key === "normal" || key === "hardy") out[key] = isList(saved) ? saved : [];
		else if (key === "fixedBackbiting") out.fixedBackbiting = isList(saved) ? saved : null;
		else out[key] = saved !== undefined && typeof saved === typeof def ? saved : def;
	}
	if (from_ver < 4) out.armor = false;
	if (!out.normal.length && settings.setups && isList(settings.setups.normal)) out.normal = settings.setups.normal;
	return out;
};
