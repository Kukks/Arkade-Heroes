package vm

import (
	"encoding/binary"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/arkade-os/arkd/pkg/ark-lib/asset"
)

func TestBreedAccepts(t *testing.T) {
	w := load(t)
	for _, r := range []struct{ id, name, start string }{
		{"A1", "one owner's heroes, generations 0 and 0", "same-owner"},
		{"A2", "different owners with a stud offer", "stud"},
		{"A3", "different owners, a stud fee of 0 with an offer", "stud-free"},
		{"A4", "kin parents, each fertile at t with its last breed", "kin"},
		{"A5", "generations 4 and 5", "generations-4x5"},
		{"A6", "generations 10 and 11", "generations-10x11"},
		{"A7", "a parent at generation 65 534, the egg at the cap", "generation-65534"},
	} {
		w.runBreeding(t, func() breedCase { return w.breeding(t, r.start) }, []breedRow{{r.id, r.name, nil, "", "", ""}})
	}
	bag := vmtest.Asset{ID: w.bag, Amount: 10}
	w.runBreeding(t, func() breedCase { return w.breeding(t, "same-owner") }, []breedRow{
		{"A8", "a dam with a bag asset", func(c *breedCase) {
			c.in[0].Assets = w.heroCoin(c.dam, bag)
			c.outs[0].Assets = c.in[0].Assets
		}, "", "", ""},
		{"A8b", "the same bag, one unit burned", func(c *breedCase) {
			c.in[0].Assets = w.heroCoin(c.dam, bag)
			c.outs[0].Assets = w.heroCoin(c.dam, vmtest.Asset{ID: w.bag, Amount: 9})
		}, "dam continues|source assets", "nothing else made or destroyed", "nothing else made or destroyed"},
	})
	f, _ := w.breedingCase(t, "stud")
	seqNow := num(t, f.Lane.SeqNow)
	w.runBreeding(t, func() breedCase { return w.breeding(t, "stud") }, []breedRow{
		{"A9", "a lane with no GEN0", func(c *breedCase) {
			c.in[2].Assets = w.assets(w.ctrl, int64(1), w.seq, seqNow)
			c.outs[3].Assets = w.assets(w.ctrl, int64(1), w.seq, seqNow-1)
		}, "", "", ""},
		{"A10", "sixteen asset groups", func(c *breedCase) {
			c.in[0].Assets = w.heroCoin(c.dam, w.bags(12)...)
			c.outs[0].Assets = c.in[0].Assets
		}, "", "", ""},
		{"A10b", "seventeen asset groups", func(c *breedCase) {
			c.in[0].Assets = w.heroCoin(c.dam, w.bags(13)...)
			c.outs[0].Assets = c.in[0].Assets
		}, "at most 16 asset groups", "at most 16 asset groups", "at most 16 asset groups"},
	})
}

func TestBreed(t *testing.T) {
	w := load(t)
	_, j := w.breedingCase(t, "stud")
	start := func() breedCase { return w.breeding(t, "stud") }
	resign := func(change func(*breedTerms)) func(*breedCase) {
		return func(c *breedCase) {
			b := c.terms
			change(&b)
			w.signBreeding(t, c, w.owner, b)
		}
	}
	fees := func(c *breedCase, fee, studFee int64) {
		c.terms.fee, c.terms.studFee = fee, studFee
		c.witness[0]["fee"], c.witness[0]["studFee"] = vmtest.ScriptInt(t, fee), vmtest.ScriptInt(t, studFee)
		w.signBreeding(t, c, w.owner, c.terms)
		c.outs[0].Value, c.outs[4].Value = heroValue-fee-studFee-carrier, fee
	}
	parent := func(role, offset int, value ...byte) func(*breedCase) {
		return func(c *breedCase) { c.parents[role][1] = patch(c.parents[role][1], offset, value...) }
	}
	sheetAt := func(k, offset int) func(*breedCase) {
		return func(c *breedCase) { c.sheets[k] = flip(c.sheets[k], offset) }
	}
	stateAt := func(k, offset int) func(*breedCase) {
		return func(c *breedCase) { c.states[k] = flip(c.states[k], offset) }
	}
	rollAt := func(offset int) func(*breedCase) {
		return func(c *breedCase) { c.rolls[0] = flip(c.rolls[0], offset) }
	}
	notAfter := func(at int64) func(*breedCase) {
		return func(c *breedCase) {
			c.terms.notAfter = at
			c.witness[0]["notAfter"] = vmtest.ScriptInt(t, at)
			w.signBreeding(t, c, w.owner, c.terms)
		}
	}
	purse := func(value int64) func(*breedCase) {
		return func(c *breedCase) { c.in[0].Value, c.outs[0].Value = value, value-j.Fee-j.StudFee-carrier }
	}
	offer := func(signer party, bump, studFee, expiry int64) func(*breedCase) {
		return func(c *breedCase) { w.offerStud(t, c, signer, c.sireEpoch+bump, studFee, expiry) }
	}
	const signed, offered = "dam's owner signed the breeding", "sire's owner offered the stud"
	const sheets, states, rolls, made = "sheets pinned", "states pinned", "roll pinned", "nothing else made or destroyed"

	w.runBreeding(t, start, []breedRow{
		{"B1", "signed by another key", func(c *breedCase) { w.signBreeding(t, c, w.stranger, c.terms) }, signed, "", ""},
		{"B2", "signed for another seq", resign(func(b *breedTerms) { b.seq++ }), signed, "", ""},
		{"B3", "signed for another sire", resign(func(b *breedTerms) { b.sire++ }), signed, "", ""},
		{"B4", "signed for another sire sheet", resign(func(b *breedTerms) { b.sireSheet = flip(b.sireSheet, 72) }), signed, "", ""},
		{"B5", "signed for another round", resign(func(b *breedTerms) { b.round++ }), signed, "", ""},
		{"B6", "signed for another fee", resign(func(b *breedTerms) { b.fee++ }), signed, "", ""},
		{"B7", "signed for another stud fee", resign(func(b *breedTerms) { b.studFee++ }), signed, "", ""},
		{"B8", "notAfter at the clock, signed", notAfter(j.T), "breeding not expired", "", ""},
		{"B8h", "honest: notAfter one second after the clock, signed", notAfter(j.T + 1), "", "", ""},
		{"B9", "a different owner's sire without a stud offer", func(c *breedCase) { c.witness[0]["studSig"] = []byte{} }, offered, "", ""},
		{"B10", "stud offer signed by another key", offer(w.stranger, 0, j.StudFee, j.Expiry), offered, "", ""},
		{"B11", "stud offer for another epoch", offer(w.receiver, 1, j.StudFee, j.Expiry), offered, "", ""},
		{"B12", "stud offer expiring at the clock", offer(w.receiver, 0, j.StudFee, j.T), "stud offer not expired", "", ""},
		{"B12h", "honest: an offer expiring one second after the clock", offer(w.receiver, 0, j.StudFee, j.T+1), "", "", ""},
		{"B13", "stud offer for another stud fee", offer(w.receiver, 0, j.StudFee+1, j.Expiry), offered, "", ""},
		{"B15", "dam is an egg", parent(0, 31, 1), "hero idle", "", ""},
		{"B16", "dam in a session", parent(0, 31, 2), "hero idle", "", ""},
		{"B17", "sire is an egg", parent(1, 31, 1), "hero idle", "", ""},
		{"B18", "sire in a session", parent(1, 31, 2), "hero idle", "", ""},
		{"B19", "dam fertile one second after t", parent(0, 16, le(j.T+1, 4)...), "fertile", "", ""},
		{"B20", "sire fertile one second after t", parent(1, 16, le(j.T+1, 4)...), "fertile", "", ""},
		{"B21", "dam with no breeds left", parent(0, 20, 0), "breeds left", "", ""},
		{"B22", "sire with no breeds left", parent(1, 20, 0), "breeds left", "", ""},
		{"B23", "t one second ahead of the clock", func(c *breedCase) { c.clock = j.T - 1 }, "t not in the future", "", ""},
		{"B24", "t thirty seconds old", func(c *breedCase) { c.clock = j.T + 30 }, "t not stale", "", ""},
		{"B24h", "honest: t twenty-nine seconds old", func(c *breedCase) { c.clock = j.T + 29 }, "", "", ""},
		{"B25", "purse one sat short", purse(j.Fee + j.StudFee + 2*carrier - 1), "purse pays the breeding", "", ""},
		{"B25h", "honest: purse exactly enough", purse(j.Fee + j.StudFee + 2*carrier), "", "", ""},
		{"B26a", "dam's output one sat less", func(c *breedCase) { c.outs[0].Value-- }, "dam pays the breeding", "", ""},
		{"B26b", "dam's output one sat more", func(c *breedCase) { c.outs[0].Value++ }, "dam pays the breeding", "", ""},
		{"B26c", "dam's output at another script", func(c *breedCase) { c.outs[0].Script = otherScript }, "dam continues|source script", "", ""},
		{"B27a", "egg at 329 sats", func(c *breedCase) { c.outs[2].Value = carrier - 1 }, "", "", "the value its mint gives it"},
		{"B27b", "egg at 331 sats", func(c *breedCase) { c.outs[2].Value = carrier + 1 }, "", "", "the value its mint gives it"},
		{"B28", "a GEN0 unit from the lane on the egg", func(c *breedCase) {
			c.outs[2].Assets = w.heroCoin(c.egg, vmtest.Asset{ID: w.gen0, Amount: 1})
			c.outs[3].Assets = w.assets(w.ctrl, int64(1), w.seq, int64(989), w.gen0, int64(39))
		}, "", "", "its serial and nothing else"},
		{"B29", "egg holding c + 1 units", func(c *breedCase) { c.outs[2].Assets = w.heroCoin(c.egg + 1) },
			"egg holds its serial", "egg minted", "its serial and nothing else"},
		{"B30", "egg serial below BASE", func(c *breedCase) { c.witness[0]["c"] = vmtest.ScriptInt(t, base-1) }, "egg serial", "", ""},
		{"B31a", "breeding fee one sat less", func(c *breedCase) { c.outs[4].Value-- }, "breeding fee", "", "price to the treasury"},
		{"B31b", "breeding fee one sat more", func(c *breedCase) { c.outs[4].Value++ }, "breeding fee", "", "price to the treasury"},
		{"B32", "stud fee to another program", func(c *breedCase) { c.outs[5].Script = p2tr(w.stranger.program) }, "stud fee to the sire's owner", "", ""},
		{"B33a", "stud fee one sat less", func(c *breedCase) { c.outs[5].Value-- }, "stud fee to the sire's owner", "", ""},
		{"B33b", "stud fee one sat more", func(c *breedCase) { c.outs[5].Value++ }, "stud fee to the sire's owner", "", ""},
		{"B34", "stud fee output missing", func(c *breedCase) { c.outs = c.outs[:5] }, "stud fee to the sire's owner", "", ""},
		{"B35", "stud fee at witness version 0", func(c *breedCase) {
			c.outs[5].Script = append([]byte{0x00, 0x20}, c.outs[5].Script[2:]...)
		}, "stud fee to the sire's owner", "", ""},
		{"B36", "dam's sheet changed", sheetAt(0, 72), sheets, "", ""},
		{"B37", "sire's sheet changed", sheetAt(1, 72), sheets, "", ""},
		{"B38", "egg's owner key", sheetAt(2, 8), sheets, "", ""},
		{"B39", "egg's owner program", sheetAt(2, 40), sheets, "", ""},
		{"B40", "egg's genome not zero", sheetAt(2, 72), sheets, "", ""},
		{"B41", "egg's sire", sheetAt(2, 104), sheets, "", ""},
		{"B42", "egg's dam", sheetAt(2, 112), sheets, "", ""},
		{"B43", "egg's generation", sheetAt(2, 120), sheets, "", ""},
		{"B44", "dam's fertileAt", stateAt(0, 16), states, "", ""},
		{"B45", "dam's breedsLeft", stateAt(0, 20), states, "", ""},
		{"B46", "dam's seq not advanced", func(c *breedCase) { c.states[0] = patch(c.states[0], 21, le(c.terms.seq, 4)...) }, states, "", ""},
		{"B47", "dam's xp", stateAt(0, 8), states, "", ""},
		{"B48", "sire's fertileAt", stateAt(1, 16), states, "", ""},
		{"B49", "sire's breedsLeft", stateAt(1, 20), states, "", ""},
		{"B50", "sire's seq advanced", func(c *breedCase) {
			c.states[1] = patch(c.states[1], 21, le(int64(binary.LittleEndian.Uint32(c.parents[1][1][21:25]))+1, 4)...)
		}, states, "", ""},
		{"B51", "sire's epoch", stateAt(1, 25), states, "", ""},
		{"B52", "egg's mode idle", func(c *breedCase) { c.states[2] = patch(c.states[2], 31, 0) }, states, "", ""},
		{"B53", "egg's round", stateAt(2, 32), states, "", ""},
		{"B54", "egg's breedsLeft 7, as a summoned egg's", func(c *breedCase) { c.states[2] = patch(c.states[2], 20, 7) }, states, "", ""},
		{"B55", "roll's kin byte", rollAt(9), rolls, "", ""},
		{"B56", "roll's sire genome", rollAt(10), rolls, "", ""},
		{"B57", "roll's dam genome", rollAt(42), rolls, "", ""},
		{"B58", "roll at stage 1", func(c *breedCase) { c.rolls[0] = patch(c.rolls[0], 8, 1) }, rolls, "", ""},
		{"B59", "a second roll record", func(c *breedCase) { c.rolls = append(c.rolls, roll(c.dam, 0)) }, rolls, "", ""},
		{"B60", "an asset issued beside", func(c *breedCase) {
			c.outs = append(c.outs, vmtest.Output{Script: otherScript})
			c.groups = asset.Packet{issue(6, 5)}
		}, made, made, made},
		{"B61", "four inputs", func(c *breedCase) { c.extra = []vmtest.Input{{Script: otherScript, Value: 1000}} },
			"breed: three inputs, dam leads", "mate: second of three inputs", "lane follows two parents"},
		{"B62", "inside a register proof", func(c *breedCase) { c.proof, c.message = true, register },
			"not in a proof", "not in a proof", "lane follows two parents"},
		{"B63", "register message on an ordinary transaction", func(c *breedCase) { c.message = register },
			"not in a proof", "not in a proof", "not in a proof"},
		{"B64", "the dam as its own sire", func(c *breedCase) {
			c.in[1].Instance, c.in[1].Assets, c.parents[1] = c.in[0].Instance, c.in[0].Assets, c.parents[0]
			c.outs[1] = w.heroOutput(t, c.dam, heroValue)
		}, "distinct heroes", "records with my serial", ""},
		{"B65", "fee below a carrier, signed", func(c *breedCase) { fees(c, carrier-1, j.StudFee) }, "fee at least a carrier", "", "price to the treasury"},
		{"B66", "stud fee below a carrier, signed and offered", func(c *breedCase) {
			fees(c, j.Fee, carrier-1)
			c.outs[5].Value = carrier - 1
			w.offerStud(t, c, w.receiver, c.sireEpoch, carrier-1, j.Expiry)
		}, "stud fee nothing or at least a carrier", "", ""},
		{"B67", "dam's slot past the records", func(c *breedCase) { c.witness[0]["slot"] = vmtest.ScriptInt(t, 1) }, "slot in range", "", ""},
		{"B68", "sire's slot past the records", func(c *breedCase) { c.witness[0]["sireSlot"] = vmtest.ScriptInt(t, 1) }, "slot in range", "", ""},
		{"B69", "dam's coin holds 1 HERO", func(c *breedCase) { c.in[0].Assets, c.outs[0].Assets = w.heroCoin(1), w.heroCoin(1) }, "a hero", "", ""},
		{"B70", "sire's coin holds 1 HERO", func(c *breedCase) { c.in[1].Assets, c.outs[1].Assets = w.heroCoin(1), w.heroCoin(1) }, "a hero", "a hero", ""},
		{"B71", "notAfter past five bytes", func(c *breedCase) { c.witness[0]["notAfter"] = vmtest.ScriptInt(t, 1<<40) }, "unsigned field fits", "", ""},
		{"B72", "stud offer expiry past five bytes", func(c *breedCase) { c.witness[0]["expiry"] = vmtest.ScriptInt(t, 1<<40) }, "unsigned field fits", "", ""},
		{"B73", "dam's seq full, signed", func(c *breedCase) {
			c.parents[0][1] = patch(c.parents[0][1], 21, 0xff, 0xff, 0xff, 0xff)
			c.terms.seq = 1<<32 - 1
			w.signBreeding(t, c, w.owner, c.terms)
		}, "counter full", "", ""},
		{"B74", "SEQ not burned", func(c *breedCase) {
			c.outs[3].Assets = w.assets(w.ctrl, int64(1), w.seq, int64(990), w.gen0, int64(40))
		}, "one counter burned", "one counter burned", "one counter burned"},
		{"B75", "SEQ burned twice", func(c *breedCase) {
			c.outs[3].Assets = w.assets(w.ctrl, int64(1), w.seq, int64(988), w.gen0, int64(40))
		}, "one counter burned", "one counter burned", "one counter burned"},
		{"B76", "one more HERO unit minted, to the treasury", func(c *breedCase) { c.outs[4].Assets = w.heroCoin(1) },
			"egg minted", "egg minted", "minted by the serial"},
		{"B77", "dam's slot holds the sire's sheet", func(c *breedCase) { c.parents[0][0] = c.parents[1][0] }, "slot holds my record", "", ""},
		{"B78", "dam's slot holds the sire's state", func(c *breedCase) { c.parents[0][1] = c.parents[1][1] }, "slot holds my record", "", ""},
		{"B79", "dam's slot holds its state but is past its sheets", func(c *breedCase) {
			c.parents[0][1] = cat(c.parents[1][1], c.parents[0][1])
			c.witness[0]["slot"] = vmtest.ScriptInt(t, 1)
		}, "slot in range", "", ""},
		{"B80", "sire's slot holds the dam's sheet", func(c *breedCase) { c.parents[1][0] = c.parents[0][0] }, "slot holds my record", "", ""},
		{"B81", "sire's slot holds the dam's state", func(c *breedCase) { c.parents[1][1] = c.parents[0][1] }, "slot holds my record", "", ""},
		{"B82", "sire's slot holds its state but is past its sheets", func(c *breedCase) {
			c.parents[1][1] = cat(c.parents[0][1], c.parents[1][1])
			c.witness[0]["sireSlot"] = vmtest.ScriptInt(t, 1)
		}, "slot in range", "", ""},
		{"B83", "t at the last second four bytes hold: fertileAt would wrap, signed", func(c *breedCase) {
			c.clock = 1<<32 - 1
			c.witness[0]["t"] = vmtest.ScriptInt(t, c.clock)
			notAfter(1 << 33)(c)
			w.offerStud(t, c, w.receiver, c.sireEpoch, j.StudFee, 1<<33)
		}, "unsigned field fits", "", "round too near"},
		{"B84", "no sheet packet", func(c *breedCase) { c.sheets = nil }, sheets, "bytes sheets = tx.packet(72);", ""},
		{"B85", "no state packet", func(c *breedCase) { c.states = nil }, states, "records with my serial", "window(bytes2uint(substr(tx.packet(73)"},
	})

	w.runBreeding(t, func() breedCase { return w.breeding(t, "same-owner") }, []breedRow{
		{"B14", "one owner's heroes with a stud fee, signed", func(c *breedCase) {
			fees(c, j.Fee, j.StudFee)
			c.outs = append(c.outs, vmtest.Output{Script: p2tr(c.parents[1][0][40:72]), Value: j.StudFee})
		}, "no stud fee between one owner's heroes", "", ""},
	})

	w.runBreeding(t, func() breedCase { return w.breeding(t, "generations-4x5") }, []breedRow{
		{"B86", "t where only the sire's longer cooldown carries fertileAt past four bytes, signed", func(c *breedCase) {
			c.clock = 1<<32 - (int64(binary.LittleEndian.Uint32(c.states[1][16:])) - c.clock)
			c.witness[0]["t"] = vmtest.ScriptInt(t, c.clock)
			notAfter(1 << 33)(c)
			w.offerStud(t, c, w.receiver, c.sireEpoch, c.terms.studFee, 1<<33)
		}, "unsigned field fits", "", "round too near"},
	})
}

func TestMate(t *testing.T) {
	w := load(t)
	w.runBreeding(t, func() breedCase { return w.breeding(t, "stud") }, []breedRow{
		{"M1", "a lead running engage", func(c *breedCase) { c.fn[0], c.witness[0] = "engage", w.engagement(t).witness },
			"engage: two inputs, orderer leads", "lead runs breed", "lead runs breed"},
		{"M2", "mate at input 0", func(c *breedCase) { c.order = []int{1, 0, 2} },
			"breed: three inputs, dam leads", "mate: second of three inputs", "lead runs breed"},
		{"M3", "mate at input 2, the lane at 1", func(c *breedCase) { c.order = []int{0, 2, 1} },
			"int n = tx.inputs[i].assets.lookup(heroAsset);", "mate: second of three inputs", "lane follows two parents"},
		{"M4", "two inputs", func(c *breedCase) { c.order = []int{0, 1} },
			"breed: three inputs, dam leads", "mate: second of three inputs", skip},
		{"M5", "a lead without a creating transaction", func(c *breedCase) { c.parents[0] = [2][]byte{} },
			skip, "lead has a creating transaction", ""},
		{"M6", "packet 72's second record names another serial", func(c *breedCase) { c.sheets[1] = flip(c.sheets[1], 0) },
			"sheets pinned", "records with my serial", ""},
		{"M7", "packet 73's second record names another serial", func(c *breedCase) { c.states[1] = flip(c.states[1], 0) },
			"states pinned", "records with my serial", ""},
		{"M8", "sire's output one sat less", func(c *breedCase) { c.outs[1].Value-- }, "", "hero continues|source value", ""},
		{"M9", "sire's output at another script", func(c *breedCase) { c.outs[1].Script = otherScript }, "", "hero continues|source script", ""},
		{"M10", "sire's bag paid to the treasury", func(c *breedCase) {
			c.in[1].Assets = w.heroCoin(c.sire, vmtest.Asset{ID: w.bag, Amount: 10})
			c.outs[4].Assets = []vmtest.Asset{{ID: w.bag, Amount: 10}}
		}, "", "hero continues|source assets", ""},
		{"M11", "egg's sheet names c + 1", func(c *breedCase) { c.sheets[2] = patch(c.sheets[2], 0, le(c.egg+1, 8)...) },
			"sheets pinned", "egg minted", ""},
		{"M12", "a fourth state record", func(c *breedCase) { c.states = append(c.states, c.states[0]) },
			"states pinned", "packet holds exactly n records", ""},
		{"M13", "a fourth sheet record", func(c *breedCase) { c.sheets = append(c.sheets, c.sheets[0]) },
			"sheets pinned", "packet holds exactly n records", ""},
	})
}

func TestSpawn(t *testing.T) {
	w := load(t)
	_, j := w.breedingCase(t, "stud")
	round := func(r int64) func(*breedCase) {
		return func(c *breedCase) {
			c.terms.round = r
			c.witness[0]["round"] = vmtest.ScriptInt(t, r)
			c.states[2] = patch(c.states[2], 32, le(r, 8)...)
			w.signBreeding(t, c, w.owner, c.terms)
		}
	}
	laneOut := func(c *breedCase, pairs ...any) { c.outs[3].Assets = w.assets(pairs...) }
	ctrl, seq, gen0, one := w.ctrl, w.seq, w.gen0, int64(1)
	const made = "nothing else made or destroyed"
	w.runBreeding(t, func() breedCase { return w.breeding(t, "stud") }, []breedRow{
		{"S1", "the lane at input 0", func(c *breedCase) { c.order = []int{2, 0, 1} },
			"breed: three inputs, dam leads", "mate: second of three inputs", "lane follows two parents"},
		{"S2", "two inputs, dam and lane", func(c *breedCase) { c.order = []int{0, 2} }, "breed: three inputs, dam leads", skip, "lane follows two parents"},
		{"S3", "round too near, signed", round(j.Round - 13), "", "", "round too near"},
		{"S4", "round too far, signed", round(j.Round + 4), "", "", "round too far"},
		{"S5", "egg at the address of c + 1", func(c *breedCase) {
			tree := w.heroTree(t, c.egg+1)
			c.outs[2].Script, c.witness[2]["qPar"] = tree.PkScript, []byte{tree.Parity()}
		}, "", "", "the address of this serial"},
		{"S6", "the other parity byte", func(c *breedCase) { c.witness[2]["qPar"] = []byte{c.witness[2]["qPar"][0] ^ 1} }, "", "", "the address of this serial"},
		{"S7", "a two-byte parity hint", func(c *breedCase) { c.witness[2]["qPar"] = append(c.witness[2]["qPar"], 0) }, "", "", "parity hint is one byte"},
		{"S8", "egg at witness version 0", func(c *breedCase) {
			c.outs[2].Script = append([]byte{0x00, 0x20}, c.outs[2].Script[2:]...)
		}, "", "", "taproot"},
		{"S9", "one HERO unit fewer: a dam unit burned", func(c *breedCase) { c.outs[0].Assets = w.heroCoin(c.dam - 1) },
			"dam continues|source assets", "egg minted", "minted by the serial"},
		{"S10", "GEN0 burned", func(c *breedCase) { laneOut(c, ctrl, one, seq, int64(989), gen0, int64(39)) }, made, made, "first-generation supply kept"},
		{"S11", "lane output one sat less", func(c *breedCase) { c.outs[3].Value-- }, "", "", "lane continues"},
		{"S12", "lane output at another script", func(c *breedCase) { c.outs[3].Script = otherScript }, "", "", "lane continues"},
		{"S13", "treasury program wrong", func(c *breedCase) { c.outs[4].Script = otherScript }, "", "", "price to the treasury"},
		{"S14", "treasury at witness version 0", func(c *breedCase) {
			c.outs[4].Script = append([]byte{0x00, 0x20}, w.publisher.program...)
		}, "", "", "price to the treasury"},
		{"S15", "HERO_CTRL burned", func(c *breedCase) { laneOut(c, seq, int64(989), gen0, int64(40)) }, made, made, "control kept"},
		{"S16", "HERO_CTRL moved to the treasury", func(c *breedCase) {
			laneOut(c, seq, int64(989), gen0, int64(40))
			c.outs[4].Assets = w.assets(ctrl, one)
		}, "", "", "control stays"},
		{"S17", "remaining SEQ moved to the treasury", func(c *breedCase) {
			laneOut(c, ctrl, one, gen0, int64(40))
			c.outs[4].Assets = w.assets(seq, int64(989))
		}, "", "", "counter stays"},
		{"S18", "GEN0 moved to the treasury", func(c *breedCase) {
			laneOut(c, ctrl, one, seq, int64(989))
			c.outs[4].Assets = w.assets(gen0, int64(40))
		}, "", "", "first-generation supply stays"},
		{"S19", "lane holds more SEQ than its supply", func(c *breedCase) {
			c.in[2].Assets = w.assets(ctrl, one, seq, int64(1001), gen0, int64(40))
			laneOut(c, ctrl, one, seq, int64(1000), gen0, int64(40))
		}, "", "", "counter within supply"},
		{"S20", "an exhausted lane with no SEQ", func(c *breedCase) {
			c.in[2].Assets = w.assets(ctrl, one, gen0, int64(40))
			laneOut(c, ctrl, one, gen0, int64(40))
		}, "one counter burned", "one counter burned", "int seqNow = tx.inputs[2].assets.lookup(seqAsset);"},
	})
}
