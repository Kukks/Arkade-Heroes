package vm

import (
	"crypto/sha256"
	"encoding/binary"
	"maps"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/arkade-os/arkd/pkg/ark-lib/asset"
)

func (w *world) heroOutput(t *testing.T, serial, value int64) vmtest.Output {
	return vmtest.Output{Script: w.heroTree(t, serial).PkScript, Value: value, Assets: w.heroCoin(serial)}
}

func (p sessionTerms) witness(t *testing.T, at int64) map[string][]byte {
	return map[string][]byte{
		"slot": {}, "t": vmtest.ScriptInt(t, at), "module": unhex(t, p.Module),
		"stake": vmtest.ScriptInt(t, p.Stake), "death": vmtest.ScriptInt(t, p.Death),
		"energy": vmtest.ScriptInt(t, p.Energy), "length": vmtest.ScriptInt(t, p.Length), "terms": unhex(t, p.Terms),
	}
}

func (p sessionTerms) body(t *testing.T) []byte {
	return cat(unhex(t, p.Module), le(p.Stake, 8), le(p.Death, 1), le(p.Energy, 2), le(p.Length, 4), unhex(t, p.Terms))
}

func setInt(t *testing.T, c *heroCase, field string, value int64) {
	c.witness[field] = vmtest.ScriptInt(t, value)
}

func flip(record []byte, at int) []byte { return patch(record, at, record[at]^1) }

func TestHeroEnter(t *testing.T) {
	w := load(t)
	s := w.f.Sessions
	serial := num(t, w.f.Hero.Serial)
	start := func() heroCase {
		witness := s.Terms.witness(t, s.T)
		witness["notAfter"], witness["sig"] = vmtest.ScriptInt(t, s.NotAfter), unhex(t, s.Entry.Sig)
		return heroCase{
			fn: "enter", serial: serial, tree: serial, assets: w.heroCoin(serial),
			sheets: [][]byte{unhex(t, s.Idle.Sheet)}, states: [][]byte{unhex(t, s.Idle.State)},
			witness: witness, clock: s.T, expiry: s.T + 86_016,
			outs:      []vmtest.Output{w.heroOutput(t, serial, heroValue)},
			outSheets: [][]byte{unhex(t, s.Idle.Sheet)}, outStates: [][]byte{unhex(t, s.Entry.State)},
			outRolls: [][]byte{unhex(t, s.Entry.Roll)},
		}
	}
	sign := func(c *heroCase, p sessionTerms, notAfter int64) {
		maps.Copy(c.witness, p.witness(t, s.T))
		setInt(t, c, "notAfter", notAfter)
		d := digest(0, w.worldID, []byte{0x10}, le(serial, 8), c.states[0][21:25], p.body(t), le(notAfter, 5))
		c.witness["sig"] = vmtest.SignBIP340(t, w.owner.priv, d)
	}
	energy := func(c *heroCase, available, requested int64) {
		ea := s.T - 360*100
		if available != 100 {
			ea = s.T - 360*available - 359
			c.states[0] = patch(c.states[0], 12, le(ea, 4)...)
		}
		p := s.Terms
		p.Energy = requested
		sign(c, p, s.NotAfter)
		xp := int64(binary.LittleEndian.Uint32(c.states[0][8:12]))
		c.outStates[0] = patch(c.outStates[0], 8, cat(le(xp+10*requested, 4), le(ea+360*requested, 4))...)
		c.outStates[0] = patch(c.outStates[0], 109, le(requested, 2)...)
	}
	stake := func(c *heroCase, amount int64) {
		p := s.Terms
		p.Stake = amount
		sign(c, p, s.NotAfter)
		c.outStates[0] = patch(c.outStates[0], 92, le(heroValue-amount, 8)...)
	}
	renewal := s.T + s.Terms.Length + maxSession + heroRenewWindow
	w.runHero(t, start, []heroRow{
		{"E1", "fixture's solo entry", nil, "", nil},
		{"E2", "bag asset stays on the hero", func(c *heroCase) {
			c.assets = w.heroCoin(serial, vmtest.Asset{ID: w.bag, Amount: 10})
			c.outs[0].Assets = c.assets
		}, "", nil},
		{"E3", "another key signed the digest", func(c *heroCase) {
			c.witness["sig"] = vmtest.SignBIP340(t, w.stranger.priv, unhex(t, s.Entry.Digest))
		}, "owner signed the entry", nil},
		{"E-proof", "intent proof", func(c *heroCase) { c.proof, c.message = true, register }, "not in a proof", nil},
		{"E-inputs", "a second input", func(c *heroCase) {
			c.extra = []vmtest.Input{{Script: otherScript, Value: 1000}}
		}, "enter: exactly one input", nil},
		{"E-future", "timestamp one second in the future", func(c *heroCase) { c.clock = s.T - 1 }, "t not in the future", nil},
		{"E4", "timestamp thirty seconds old", func(c *heroCase) {
			c.clock = s.T + 30
			sign(c, s.Terms, s.T+31)
		}, "t not stale", nil},
		{"E5", "timestamp twenty-nine seconds old", func(c *heroCase) {
			c.clock = s.T + 29
			sign(c, s.Terms, s.T+31)
		}, "", nil},
		{"E6", "clock at notAfter", func(c *heroCase) { c.clock = s.NotAfter }, "entry not expired", nil},
		{"E7", "clock past notAfter", func(c *heroCase) { c.clock = s.NotAfter + 1 }, "entry not expired", nil},
		{"E8", "egg cannot enter", func(c *heroCase) { c.states[0] = patch(c.states[0], 31, 1) }, "hero idle", nil},
		{"E9", "hero already in a session", func(c *heroCase) { c.states[0] = unhex(t, s.Entry.State) }, "hero idle", nil},
		{"E10", "stake one above the purse", func(c *heroCase) { stake(c, heroValue-carrier+1) }, "purse holds the stake", nil},
		{"E11", "stake exactly the purse", func(c *heroCase) { stake(c, heroValue-carrier) }, "", nil},
		{"E12", "energy one above the cap", func(c *heroCase) { energy(c, 100, 101) }, "enough energy", nil},
		{"E13", "spend exactly full energy", func(c *heroCase) { energy(c, 100, 100) }, "", nil},
		{"E14", "energy one above the mid-recharge balance", func(c *heroCase) { energy(c, 7, 8) }, "enough energy", nil},
		{"E15", "spend exactly the mid-recharge balance", func(c *heroCase) { energy(c, 7, 7) }, "", nil},
		{"E16", "length one above the cap", func(c *heroCase) { setInt(t, c, "length", maxSession+1) }, "session within the cap", nil},
		{"E17", "the coin lives exactly MAX_SESSION and the renewal window past the deadline", func(c *heroCase) { c.expiry = renewal }, "", nil},
		{"E18", "one second less", func(c *heroCase) { c.expiry = renewal - 1 }, "session ends before the renewal window", nil},
		{"E19", "sheet changed by one byte", func(c *heroCase) { c.outSheets[0] = flip(c.outSheets[0], 72) }, "sheet pinned", nil},
		{"E20", "state changed by one byte", func(c *heroCase) { c.outStates[0] = flip(c.outStates[0], 8) }, "state pinned", nil},
		{"E21", "roll changed by one byte", func(c *heroCase) { c.outRolls[0] = flip(c.outRolls[0], 10) }, "roll pinned", nil},
		{"E22", "mode round cleared", func(c *heroCase) { c.outStates[0] = patch(c.outStates[0], 32, le(0, 8)...) }, "state pinned", nil},
		{"E23", "asset issued on an extra output", func(c *heroCase) {
			c.outs = append(c.outs, vmtest.Output{Script: otherScript})
			c.groups = asset.Packet{issue(1, 5)}
		}, "nothing made or destroyed", nil},
		{"E24", "signed entry replayed after seq advanced", func(c *heroCase) {
			c.states[0] = patch(c.states[0], 21, c.states[0][21]+1)
		}, "owner signed the entry", nil},
		{"E25", "negative stake", func(c *heroCase) { setInt(t, c, "stake", -1) }, "terms in range", nil},
		{"E26", "short module", func(c *heroCase) { c.witness["module"] = c.witness["module"][:31] }, witnessWidth, nil},
		{"E27", "notAfter exceeds five bytes", func(c *heroCase) { setInt(t, c, "notAfter", 1<<40) }, "unsigned field fits", nil},
		{"E28", "XP would wrap", func(c *heroCase) { c.states[0] = patch(c.states[0], 8, le(1<<32-1, 4)...) }, "unsigned field fits", nil},
		{"E29", "next seq would wrap", func(c *heroCase) {
			c.states[0] = patch(c.states[0], 21, le(1<<32-1, 4)...)
			sign(c, s.Terms, s.NotAfter)
		}, "counter full", nil},
		{"E30", "next nonce would wrap", func(c *heroCase) {
			c.states[0] = patch(c.states[0], 27, le(1<<32-1, 4)...)
		}, "counter full", nil},
		{"E31", "entry loses one sat", func(c *heroCase) { c.outs[0].Value-- }, "hero continues", []string{"source value"}},
		{"E32", "pays a non-hero script", func(c *heroCase) { c.outs[0].Script = otherScript }, "hero continues", []string{"source script"}},
		{"E33", "coin has less than BASE HERO", func(c *heroCase) { c.assets = w.heroCoin(1) }, "a hero", nil},
		{"E34", "slot past sheets", func(c *heroCase) { setInt(t, c, "slot", 1) }, "slot in range", nil},
		{"E35", "sheet serial differs from HERO amount", func(c *heroCase) { c.sheets[0] = flip(c.sheets[0], 0) }, "slot holds my record", nil},
		{"E36", "slot past states", func(c *heroCase) { c.states[0] = c.states[0][:110] }, "slot in range", nil},
		{"E37", "state serial differs from HERO amount", func(c *heroCase) { c.states[0] = flip(c.states[0], 0) }, "slot holds my record", nil},
		{"E38", "seventeen asset groups", func(c *heroCase) {
			c.outs = append(c.outs, vmtest.Output{Script: otherScript})
			for range 16 {
				c.groups = append(c.groups, issue(1, 5))
			}
		}, "at most 16 asset groups", nil},
	})
}

func (w *world) engagement(t *testing.T) heroCase {
	s := w.f.Sessions
	a, b := num(t, w.f.Hero.Serial), num(t, s.Pair.Serial)
	witness := s.Terms.witness(t, s.T)
	maps.Copy(witness, map[string][]byte{
		"partnerSlot": {}, "nonce": vmtest.ScriptInt(t, s.Pair.Nonce), "expiry": vmtest.ScriptInt(t, s.Pair.Expiry),
		"orderSig": unhex(t, s.Pair.OrderSig), "acceptTerms": unhex(t, s.Pair.AcceptTerms),
		"acceptNotAfter": vmtest.ScriptInt(t, s.Pair.AcceptNotAfter), "acceptSig": unhex(t, s.Pair.AcceptSig),
	})
	sheets := [][]byte{unhex(t, s.Idle.Sheet), unhex(t, s.Pair.Idle.Sheet)}
	return heroCase{
		fn: "engage", serial: a, tree: a, assets: w.heroCoin(a),
		sheets: sheets[:1:1], states: [][]byte{unhex(t, s.Idle.State)}, witness: witness,
		clock: s.T, expiry: s.T + 86_016,
		extra: []vmtest.Input{{Instance: w.heroTree(t, b), Function: "follow", Value: heroValue, Assets: w.heroCoin(b),
			Packets: packets(sheets[1:], [][]byte{unhex(t, s.Pair.Idle.State)}, nil)}},
		outs:      []vmtest.Output{w.heroOutput(t, a, heroValue), w.heroOutput(t, b, heroValue)},
		outSheets: sheets, outStates: [][]byte{unhex(t, s.Pair.OrderState), unhex(t, s.Pair.AcceptState)},
		outRolls: [][]byte{unhex(t, s.Pair.OrderRoll), unhex(t, s.Pair.AcceptRoll)},
	}
}

func TestHeroEngage(t *testing.T) {
	w := load(t)
	s := w.f.Sessions
	a, b := num(t, w.f.Hero.Serial), num(t, s.Pair.Serial)
	start := func() heroCase { return w.engagement(t) }
	partner := func(c *heroCase, sh, st []byte) {
		c.extra[0].Packets = packets([][]byte{sh}, [][]byte{st}, nil)
	}
	partnerState := func(c *heroCase, offset int, value ...byte) {
		partner(c, unhex(t, s.Pair.Idle.Sheet), patch(unhex(t, s.Pair.Idle.State), offset, value...))
	}
	signAccept := func(c *heroCase, seq []byte) {
		h := sha256.Sum256(cat(c.sheets[0], c.states[0]))
		d := digest(0, w.worldID, []byte{0x12}, le(b, 8), seq,
			unhex(t, s.Pair.OrderDigest), unhex(t, s.Pair.AcceptTerms), h[:], le(s.Pair.AcceptNotAfter, 5))
		c.witness["acceptSig"] = vmtest.SignBIP340(t, w.receiver.priv, d)
	}
	w.runHero(t, start, []heroRow{
		{"G1", "fixture's orderer leads a pair", nil, "", nil},
		{"G-inputs", "no acceptor input", func(c *heroCase) { c.extra = nil }, "engage: two inputs, orderer leads", nil},
		{"G2", "order signed by another key", func(c *heroCase) {
			c.witness["orderSig"] = vmtest.SignBIP340(t, w.stranger.priv, unhex(t, s.Pair.OrderDigest))
		}, "orderer signed the order", nil},
		{"G3", "acceptance signed by another key", func(c *heroCase) {
			c.witness["acceptSig"] = vmtest.SignBIP340(t, w.stranger.priv, unhex(t, s.Pair.AcceptDigest))
		}, "acceptor signed the acceptance", nil},
		{"G4", "order nonce equals session nonce", func(c *heroCase) { setInt(t, c, "nonce", s.Pair.Nonce-1) }, "order nonce fresh", nil},
		{"G5", "order nonce below session nonce", func(c *heroCase) { setInt(t, c, "nonce", s.Pair.Nonce-2) }, "order nonce fresh", nil},
		{"G6", "orderer's epoch advanced", func(c *heroCase) {
			c.states[0] = patch(c.states[0], 25, c.states[0][25]+1)
		}, "orderer signed the order", nil},
		{"G7", "acceptor's seq advanced", func(c *heroCase) {
			state := unhex(t, s.Pair.Idle.State)
			partnerState(c, 21, state[21]+1)
		}, "acceptor signed the acceptance", nil},
		{"G8", "order expired", func(c *heroCase) { c.clock = s.Pair.Expiry + 1 }, "order not expired", nil},
		{"G9", "acceptance expired", func(c *heroCase) { setInt(t, c, "acceptNotAfter", s.T-1) }, "acceptance not expired", nil},
		{"G10", "acceptance bound to another sheet and state", func(c *heroCase) {
			c.sheets[0] = flip(c.sheets[0], 72)
			c.states[0] = flip(c.states[0], 32)
		}, "acceptor signed the acceptance", nil},
		{"G11", "same hero twice", func(c *heroCase) {
			c.extra[0].Instance, c.extra[0].Assets = w.heroTree(t, a), w.heroCoin(a)
			partner(c, c.sheets[0], c.states[0])
		}, "distinct heroes", nil},
		{"G12", "acceptor not idle", func(c *heroCase) { partnerState(c, 31, 2) }, "hero idle", nil},
		{"G13", "orderer purse one below the stake", func(c *heroCase) {
			c.inputValue, c.outs[0].Value = carrier+s.Terms.Stake-1, carrier+s.Terms.Stake-1
		}, "purse holds the stake", nil},
		{"G14", "acceptor purse one below the stake", func(c *heroCase) {
			c.extra[0].Value, c.outs[1].Value = carrier+s.Terms.Stake-1, carrier+s.Terms.Stake-1
		}, "purse holds the stake", nil},
		{"G15", "orderer has too little energy", func(c *heroCase) {
			c.states[0] = patch(c.states[0], 12, le(s.T-(s.Terms.Energy-1)*360, 4)...)
			signAccept(c, unhex(t, s.Pair.Idle.State)[21:25])
		}, "enough energy", nil},
		{"G16", "acceptor has too little energy", func(c *heroCase) {
			partnerState(c, 12, le(s.T-(s.Terms.Energy-1)*360, 4)...)
		}, "enough energy", nil},
		{"G17", "lead expires too soon", func(c *heroCase) {
			c.expiry = s.T + s.Terms.Length + maxSession + heroRenewWindow - 1
		}, "session ends before the renewal window", nil},
		{"G18", "lookalike register proof", func(c *heroCase) { c.proof, c.message = true, register }, "not in a proof", nil},
		{"G19", "orderer already in a session", func(c *heroCase) { c.states[0] = patch(c.states[0], 31, 2) }, "hero idle", nil},
		{"G20", "death flag out of range", func(c *heroCase) { setInt(t, c, "death", 2) }, "terms in range", nil},
		{"G21", "length negative", func(c *heroCase) { setInt(t, c, "length", -1) }, "session within the cap", nil},
		{"G22", "wrong terms width", func(c *heroCase) { c.witness["terms"] = c.witness["terms"][:31] }, witnessWidth, nil},
		{"G23", "wrong acceptance terms width", func(c *heroCase) { c.witness["acceptTerms"] = c.witness["acceptTerms"][:31] }, witnessWidth, nil},
		{"G24", "time in the future", func(c *heroCase) { c.clock = s.T - 1 }, "t not in the future", nil},
		{"G25", "timestamp thirty seconds old", func(c *heroCase) { c.clock = s.T + 30 }, "t not stale", nil},
		{"G26", "order nonce overflows", func(c *heroCase) { setInt(t, c, "nonce", 1<<32) }, "unsigned field fits", nil},
		{"G27", "order expiry overflows", func(c *heroCase) { setInt(t, c, "expiry", 1<<40) }, "unsigned field fits", nil},
		{"G28", "acceptance expiry overflows", func(c *heroCase) { setInt(t, c, "acceptNotAfter", 1<<40) }, "unsigned field fits", nil},
		{"G29", "lead value shaved", func(c *heroCase) { c.outs[0].Value-- }, "hero continues", []string{"source value"}},
		{"G30", "sheets changed", func(c *heroCase) { c.outSheets[1] = flip(c.outSheets[1], 72) }, "sheets pinned", nil},
		{"G31", "states changed", func(c *heroCase) { c.outStates[1] = flip(c.outStates[1], 8) }, "states pinned", nil},
		{"G32", "rolls changed", func(c *heroCase) { c.outRolls[1] = flip(c.outRolls[1], 10) }, "rolls pinned", nil},
		{"G33", "an unbalanced asset group", func(c *heroCase) {
			c.outs = append(c.outs, vmtest.Output{Script: otherScript})
			c.groups = asset.Packet{issue(2, 1)}
		}, "nothing made or destroyed", nil},
		{"G34", "the follower does not hold a hero", func(c *heroCase) { c.extra[0].Assets = w.heroCoin(1) }, "a hero", nil},
		{"G35", "the lead does not hold a hero", func(c *heroCase) { c.assets = w.heroCoin(1) }, "a hero", nil},
		{"G36", "next acceptor seq would wrap", func(c *heroCase) {
			seq := le(1<<32-1, 4)
			partnerState(c, 21, seq...)
			signAccept(c, seq)
		}, "counter full", nil},
		{"G37", "seventeen asset groups", func(c *heroCase) {
			c.outs = append(c.outs, vmtest.Output{Script: otherScript})
			for range 16 {
				c.groups = append(c.groups, issue(2, 1))
			}
		}, "at most 16 asset groups", nil},
		{"G38", "partner slot has my state and another hero's sheet", func(c *heroCase) {
			partner(c, unhex(t, s.Idle.Sheet), unhex(t, s.Pair.Idle.State))
		}, "slot holds my record", nil},
		{"G39", "partner slot past the records", func(c *heroCase) { setInt(t, c, "partnerSlot", 1) }, "slot in range", nil},
		{"G40", "the challenger's item byte changed after signing", func(c *heroCase) { c.witness["terms"] = flip(c.witness["terms"], 8) }, "orderer signed the order", nil},
		{"G41", "the acceptor's item byte changed after signing", func(c *heroCase) { c.witness["acceptTerms"] = flip(c.witness["acceptTerms"], 0) }, "acceptor signed the acceptance", nil},
	})
}

func TestHeroFollow(t *testing.T) {
	w := load(t)
	s := w.f.Sessions
	b := num(t, s.Pair.Serial)
	start := func() heroCase {
		c := w.engagement(t)
		c.lead = []vmtest.Input{{Instance: w.heroTree(t, c.serial), Function: c.fn,
			Witness: w.heroArt.Witness(t, c.fn, c.witness), Value: heroValue, Assets: c.assets,
			Packets: packets(c.sheets, c.states, nil)}}
		c.fn, c.serial, c.tree, c.assets, c.witness = "follow", b, b, c.extra[0].Assets, nil
		c.extra = nil
		c.sheets, c.states = [][]byte{unhex(t, s.Pair.Idle.Sheet)}, [][]byte{unhex(t, s.Pair.Idle.State)}
		return c
	}
	w.runHero(t, start, []heroRow{
		{"F1", "fixture's follower consents", nil, "", nil},
		{"F2", "acceptor expires too soon", func(c *heroCase) {
			c.expiry = s.T + s.Terms.Length + maxSession + heroRenewWindow - 1
		}, "session ends before the renewal window", nil},
		{"F3", "a different lead function", func(c *heroCase) {
			c.lead[0].Function, c.lead[0].Witness = "pending", nil
		}, "lead runs engage", nil},
		{"F4", "proof context with claimed engage and valid creating packet", func(c *heroCase) {
			c.message = register
		}, "not in a proof", nil},
		{"F5", "claimed engage on a lead without a creating packet", func(c *heroCase) {
			c.lead[0].Packets = nil
		}, "lead has a creating transaction", nil},
		{"F-input", "first input", func(c *heroCase) { c.lead, c.extra = nil, c.lead }, "follow: second of two inputs", nil},
		{"F6", "follower output has one sat less", func(c *heroCase) { c.outs[1].Value-- }, "hero continues", []string{"source value"}},
		{"F7", "follower state names another serial", func(c *heroCase) {
			c.outStates[1] = flip(c.outStates[1], 0)
		}, "records with my serial", nil},
		{"F8", "follower sheet names another serial", func(c *heroCase) {
			c.outSheets[1] = flip(c.outSheets[1], 0)
		}, "records with my serial", nil},
		{"F9", "extra state record", func(c *heroCase) { c.outStates = append(c.outStates, c.outStates[0]) }, "packet holds exactly n records", nil},
		{"F10", "extra sheet record", func(c *heroCase) { c.outSheets = append(c.outSheets, c.outSheets[0]) }, "packet holds exactly n records", nil},
		{"F11", "follower input below BASE HERO", func(c *heroCase) { c.assets = w.heroCoin(1) }, "a hero", nil},
		{"F12", "an unbalanced asset group", func(c *heroCase) {
			c.outs = append(c.outs, vmtest.Output{Script: otherScript})
			c.groups = asset.Packet{issue(2, 1)}
		}, "nothing made or destroyed", nil},
		{"F13", "seventeen asset groups", func(c *heroCase) {
			c.outs = append(c.outs, vmtest.Output{Script: otherScript})
			for range 16 {
				c.groups = append(c.groups, issue(2, 1))
			}
		}, "at most 16 asset groups", nil},
	})
}
