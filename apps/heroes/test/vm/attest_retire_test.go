package vm

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/arkade-os/arkd/pkg/ark-lib/asset"
	"github.com/arkade-os/emulator/pkg/arkade"
	"github.com/btcsuite/btcd/btcec/v2/schnorr"
)

const (
	attestFn    = "attest"
	retireFn    = "retire"
	besideValue = 1000
)

type attestRetireFixture struct {
	NotAfter int64
	Payout   string
	Attest   struct {
		ReaderHash, Digest, Sig, State string
		Reader                         outpointFixture
	}
	Retire  struct{ Digest, Sig string }
	Migrate struct{ Destination, Digest, Sig string }
}

var (
	attestRetireOnce        sync.Once
	attestRetireFix         *attestRetireFixture
	readerArt, immigrateArt *vmtest.Artifact
)

func loadAttestRetire(t *testing.T) (*world, *attestRetireFixture) {
	t.Helper()
	w, p := loadPurse(t)
	attestRetireOnce.Do(func() {
		raw, err := os.ReadFile("testdata/attest-retire.json")
		if err != nil {
			t.Fatal(err)
		}
		var f attestRetireFixture
		if err := json.Unmarshal(raw, &f); err != nil {
			t.Fatal(err)
		}
		if f.NotAfter != p.NotAfter {
			t.Fatal("the attest-retire and purse fixtures sign different deadlines")
		}
		readerArt = vmtest.Compile(t, "../contracts/reader.ark")
		immigrateArt = vmtest.Compile(t, "../contracts/immigrate.ark")
		attestRetireFix = &f
	})
	if attestRetireFix == nil {
		t.Fatal("attest-retire fixture failed to load")
	}
	return w, attestRetireFix
}

// reader is bound to the attest script of serial base, not the attesting hero's own tree.
func (w *world) reader(t *testing.T, minXp int64) *vmtest.Instance {
	values := map[string][]byte{"attestHash": arkade.ArkadeScriptHash(w.heroTree(t, base).Scripts[attestFn]), "minXp": vmtest.ScriptInt(t, minXp)}
	return vmtest.Tree(t, readerArt, values, w.server, w.emu.PubKey())
}

func readerIn(t *testing.T, inst *vmtest.Instance, heroIndex int64) vmtest.Input {
	return vmtest.Input{Instance: inst, Function: "admit", Value: besideValue,
		Witness: readerArt.Witness(t, "admit", map[string][]byte{"heroIndex": vmtest.ScriptInt(t, heroIndex)})}
}

// runBeside is runPurse with a verdict for every other input that runs a function; r.fund is that verdict.
func (w *world) runBeside(t *testing.T, start func() heroCase, rows []purseRow) {
	for _, r := range rows {
		t.Run(r.id+" "+r.name, func(t *testing.T) {
			c := start()
			if r.mutate != nil {
				r.mutate(&c)
			}
			if c.expiry == 0 {
				c.expiry = c.clock + healthy
			}
			ptx, vin := w.buildHero(t, c)
			verdicts := []verdict{{w.heroTree(t, c.tree), c.fn, vin, r.want, r.vm}}
			for i, in := range slices.Concat(c.lead, []vmtest.Input{{}}, c.extra) {
				if in.Function != "" {
					verdicts = append(verdicts, verdict{in.Instance, in.Function, i + vin - len(c.lead), r.fund, nil})
				}
			}
			w.check(t, r.id, ptx, c.clock, c.expiry, c.message, verdicts...)
		})
	}
}

func TestHeroAttest(t *testing.T) {
	w, f := loadAttestRetire(t)
	serial := num(t, w.f.Hero.Serial)
	state0 := unhex(t, w.f.Hero.Idle.State)
	xp := int64(binary.LittleEndian.Uint32(state0[8:12]))
	rd := w.reader(t, xp)
	readerHash := arkade.ArkadeScriptHash(rd.Scripts["admit"])
	digestFor := func(worldID []byte, s int64, seq, reader, outpoint []byte) []byte {
		return purseDigest(worldID, 8, s, seq, cat(reader, outpoint), f.NotAfter)
	}
	readerOutpoint := func(c heroCase) []byte {
		ptx, vin := w.buildHero(t, c)
		at := vin + 1
		if len(c.lead) > 0 {
			at = 0
		}
		op := ptx.UnsignedTx.TxIn[at].PreviousOutPoint
		return cat(op.Hash[:], le(int64(op.Index), 4))
	}
	sign := func(c *heroCase, reader []byte) {
		c.witness["readerHash"] = reader
		c.witness["sig"] = vmtest.SignBIP340(t, w.owner.priv, digestFor(w.worldID, serial, state0[21:25], reader, readerOutpoint(*c)))
	}
	attestBase := w.purseStart(t, map[string][]byte{
		"slot": {}, "readerHash": readerHash, "readerIndex": vmtest.ScriptInt(t, 1), "notAfter": vmtest.ScriptInt(t, f.NotAfter), "sig": {},
	}, []vmtest.Output{w.heroOutput(t, serial, heroValue), {Script: rd.PkScript, Value: besideValue}}, f.Attest.State)
	unsigned := func() heroCase {
		c := attestBase()
		c.fn, c.extra = attestFn, []vmtest.Input{readerIn(t, rd, 0)}
		return c
	}
	outpoint := readerOutpoint(unsigned())
	sig := vmtest.SignBIP340(t, w.owner.priv, digestFor(w.worldID, serial, state0[21:25], readerHash, outpoint))
	start := func() heroCase {
		c := unsigned()
		c.witness["sig"] = sig
		return c
	}
	led := func(c *heroCase) {
		c.lead, c.extra, c.outs = []vmtest.Input{readerIn(t, rd, 1)}, nil, []vmtest.Output{c.outs[1], c.outs[0]}
		setInt(t, c, "readerIndex", 0)
		sign(c, readerHash)
	}
	plain := vmtest.Input{Script: otherScript, Value: besideValue}
	rows := []purseRow{
		{"A1", "the owner's attestation, the reader beside the hero", nil, "", "", nil},
		{"A2", "the reader leads, the hero is input 1", led, "", "", nil},
		{"A3", "the hero at input 1 continuing at output 0", func(c *heroCase) {
			led(c)
			c.outs = []vmtest.Output{c.outs[1], c.outs[0]}
		}, "hero continues", "", []string{"source script"}},
		{"A4", "no reader input", func(c *heroCase) { c.extra = nil }, "reader runs the signed script", "", nil},
		{"A5", "readerIndex names the hero", func(c *heroCase) { setInt(t, c, "readerIndex", 0) }, "reader is another input", "", nil},
		{"A6", "a reader of another hash beside the hero", func(c *heroCase) {
			c.extra = []vmtest.Input{readerIn(t, w.reader(t, xp+1), 0)}
		}, "reader runs the signed script", "experienced", nil},
		{"A7", "the owner's attestation for a reader the hero falls short of", func(c *heroCase) {
			high := w.reader(t, xp+1)
			c.extra = []vmtest.Input{readerIn(t, high, 0)}
			sign(c, arkade.ArkadeScriptHash(high.Scripts["admit"]))
		}, "", "experienced", nil},
		{"A8", "readerIndex at a plain input", func(c *heroCase) { c.extra = []vmtest.Input{plain} }, "reader runs the signed script", "", nil},
		{"A9", "readerIndex past the inputs", func(c *heroCase) { setInt(t, c, "readerIndex", 2) }, "reader runs the signed script", "", nil},
		{"A10", "a negative readerIndex", func(c *heroCase) { setInt(t, c, "readerIndex", -1) }, "reader runs the signed script", "", nil},
		{"A11", "the owner's signature for another reader", func(c *heroCase) {
			sign(c, bytes.Repeat([]byte{9}, 32))
			c.witness["readerHash"] = readerHash
		}, "owner signed", "", nil},
		{"A12", "the signature replayed after seq advanced", func(c *heroCase) {
			c.states[0], c.outStates[0] = advanced(state0), advanced(advanced(state0))
		}, "owner signed", "", nil},
		{"A13", "a third input beside the reader", func(c *heroCase) { c.extra = append(c.extra, plain) }, "two inputs", "", nil},
		{"A14", "an asset issued to the reader's output", func(c *heroCase) { c.groups = asset.Packet{issue(1, 5)} }, "nothing made or destroyed", "", nil},
		{"A15", "seventeen asset groups", func(c *heroCase) {
			for range 16 {
				c.groups = append(c.groups, issue(1, 1))
			}
		}, "at most 16 asset groups", "", nil},
		{"A16", "the hero output one sat short", func(c *heroCase) { c.outs[0].Value-- }, "hero continues", "", []string{"source value"}},
		{"A17", "the reader names itself as the hero", func(c *heroCase) { c.extra = []vmtest.Input{readerIn(t, rd, 1)} }, "", "a hero attests", nil},
		{"A18", "seq not advanced", func(c *heroCase) { c.outStates[0] = state0 }, "state", "", nil},
		{"A19", "a 31-byte reader hash", func(c *heroCase) { c.witness["readerHash"] = readerHash[:31] }, witnessWidth, "", nil},
		{"A20", "the owner's signature over one reader coin, spent with another coin at the reader's script", func(c *heroCase) {
			c.extra[0].Prev = vmtest.CreatingTx(t, rd.PkScript, besideValue, 9)
		}, "owner signed", "", nil},
		{"A21", "a reader coin at output 1 of its transaction, signed for that outpoint", func(c *heroCase) {
			atSecondOutput(t, c)
			sign(c, readerHash)
		}, "", "", nil},
	}
	w.runBeside(t, start, rows)
	w.runPurse(t, start, append(w.ownerRows(t, "A", serial, func(worldID []byte, s int64, seq []byte) []byte {
		return digestFor(worldID, s, seq, readerHash, outpoint)
	}, clockAt), fields("A-field", "seq")...))
}

func TestHeroRetire(t *testing.T) {
	w, f := loadAttestRetire(t)
	serial := num(t, w.f.Hero.Serial)
	sheet0, state0 := unhex(t, w.f.Hero.Idle.Sheet), unhex(t, w.f.Hero.Idle.State)
	payout, zero := unhex(t, f.Payout), make([]byte, 32)
	im := vmtest.Tree(t, immigrateArt, nil, w.server, w.emu.PubKey())
	imHash := arkade.ArkadeScriptHash(im.Scripts["immigrate"])
	imFor := func(mine []byte) vmtest.Input {
		return vmtest.Input{Instance: im, Function: "immigrate", Value: besideValue,
			Witness: immigrateArt.Witness(t, "immigrate", map[string][]byte{"mine": mine})}
	}
	imIn := imFor(nil)
	plain := vmtest.Input{Script: otherScript, Value: besideValue}
	digestFor := func(worldID []byte, s int64, seq, destination, program []byte) []byte {
		return purseDigest(worldID, 9, s, seq, cat(destination, program), f.NotAfter)
	}
	sign := func(c *heroCase, destination, program []byte) {
		c.witness["sig"] = vmtest.SignBIP340(t, w.owner.priv, digestFor(w.worldID, serial, state0[21:25], destination, program))
	}
	witness := func(sig []byte) map[string][]byte {
		return map[string][]byte{"slot": {}, "destination": zero, "destinationIndex": {}, "payout": payout, "notAfter": vmtest.ScriptInt(t, f.NotAfter), "sig": sig}
	}
	at := func(c *heroCase, index int64) { c.witness["destinationIndex"] = vmtest.ScriptInt(t, index) }
	start := func() heroCase {
		return heroCase{
			fn: retireFn, serial: serial, tree: serial, assets: w.heroCoin(serial),
			sheets: [][]byte{sheet0}, states: [][]byte{state0}, clock: now, witness: witness(unhex(t, f.Retire.Sig)),
			outs: []vmtest.Output{{Script: p2tr(payout), Value: heroValue}},
		}
	}
	migrate := func(c *heroCase) {
		c.witness["destination"], c.extra = imHash, []vmtest.Input{imIn}
		at(c, 1)
		sign(c, imHash, payout)
	}
	behindPlain := func(c *heroCase) {
		c.lead, c.outs = []vmtest.Input{plain}, []vmtest.Output{{Script: otherScript, Value: besideValue}, c.outs[0]}
	}
	carries := func(c *heroCase) {
		migrate(c)
		c.extra = []vmtest.Input{imFor(le(serial, 8))}
		c.outSheets, c.outStates, c.outRolls = [][]byte{sheet0}, [][]byte{state0}, [][]byte{roll(serial, 1)}
	}
	retireHash := arkade.ArkadeScriptHash(w.heroTree(t, serial).Scripts[retireFn])
	units := func(n int64) []vmtest.Asset { return []vmtest.Asset{{ID: w.hero, Amount: uint64(n)}} }
	bag := vmtest.Asset{ID: w.bag, Amount: 10}
	other := serial + 99
	rows := []purseRow{
		{"R1", "the owner's plain exit to the owner's program", nil, "", "", nil},
		{"R2", "the owner's signature for another payout", func(c *heroCase) { sign(c, zero, w.stranger.program) }, "owner signed", "", nil},
		{"R3", "a bag asset burned with the hero", func(c *heroCase) { c.assets = w.heroCoin(serial, bag) }, "bag empty", "", nil},
		{"R4", "a bag asset moved to the payout", func(c *heroCase) {
			c.assets, c.outs[0].Assets = w.heroCoin(serial, bag), []vmtest.Asset{bag}
		}, "bag empty", "", nil},
		{"R5", "one HERO unit left on the payout", func(c *heroCase) { c.outs[0].Assets = units(1) }, "its HERO burned", "", nil},
		{"R6", "the HERO kept whole on the payout", func(c *heroCase) { c.outs[0].Assets = units(serial) }, "its HERO burned", "", nil},
		{"R7", "another input's HERO burned beside it", func(c *heroCase) {
			c.extra = []vmtest.Input{{Script: otherScript, Value: besideValue, Assets: units(5)}}
		}, "its HERO burned", "", nil},
		{"R8", "the payout to another program", func(c *heroCase) { c.outs[0].Script = p2tr(w.stranger.program) }, "whole value to the payout", "", nil},
		{"R9", "the payout at witness version 0", func(c *heroCase) { c.outs[0].Script = append([]byte{0x00, 0x20}, payout...) }, "whole value to the payout", "", nil},
		{"R10", "the payout one sat short", func(c *heroCase) { c.outs[0].Value-- }, "whole value to the payout", "", nil},
		{"R11", "the payout one sat over", func(c *heroCase) { c.outs[0].Value++ }, "whole value to the payout", "", nil},
		{"R12", "no payout output", func(c *heroCase) { c.outs = nil }, "whole value to the payout", "", nil},
		{"R13", "the hero at input 1 paying out at output 1", behindPlain, "one input", "", nil},
		{"R14", "the hero at input 1 paying out at output 0", func(c *heroCase) {
			behindPlain(c)
			c.outs = []vmtest.Output{c.outs[1], c.outs[0]}
		}, "whole value to the payout", "", nil},
		{"R15", "a second input beside a plain exit", func(c *heroCase) { c.extra = []vmtest.Input{plain} }, "one input", "", nil},
		{"R16", "a fresh asset issued beside the retire", func(c *heroCase) { c.groups = asset.Packet{issue(0, 5)} }, "", "", nil},
		{"R17", "the signature replayed after seq advanced", func(c *heroCase) { c.states[0] = advanced(state0) }, "owner signed", "", nil},
		{"R18", "a 31-byte payout", func(c *heroCase) { c.witness["payout"] = payout[:31] }, witnessWidth, "", nil},
		{"R19", "a 31-byte destination", func(c *heroCase) { c.witness["destination"] = zero[:31] }, witnessWidth, "", nil},
		{"R20", "five rolls of other heroes", func(c *heroCase) {
			c.outRolls = slices.Repeat([][]byte{roll(other, 1)}, 5)
		}, "whole records, at most four", "", nil},
		{"R21", "two heroes retired in one transaction", func(c *heroCase) {
			s2 := serial + 1
			sig := vmtest.SignBIP340(t, w.owner.priv, digestFor(w.worldID, s2, state0[21:25], zero, payout))
			c.extra = []vmtest.Input{{Instance: w.heroTree(t, s2), Function: retireFn, Value: heroValue, Assets: w.heroCoin(s2),
				Packets: packets([][]byte{patch(sheet0, 0, le(s2, 8)...)}, [][]byte{patch(state0, 0, le(s2, 8)...)}, nil),
				Witness: w.heroArt.Witness(t, retireFn, witness(sig))}}
			c.outs = append(c.outs, c.outs[0])
		}, "its HERO burned", "its HERO burned", nil},
		{"R22", "a Fund coin spent beside the retire", func(c *heroCase) {
			c.extra = []vmtest.Input{{Instance: w.fundTree(t, w.owner.pub), Function: "deposit", Value: besideValue,
				Witness: fundArt.Witness(t, "deposit", map[string][]byte{"slot": {}})}}
		}, "one input", "into the hero whole", nil},
		{"M1", "a migration beside its destination input", migrate, "", "", nil},
		{"M2", "the migrating signature without its destination input", func(c *heroCase) {
			migrate(c)
			c.extra = nil
		}, "destination input", "", nil},
		{"M3", "the destination input runs another script", func(c *heroCase) {
			migrate(c)
			c.extra = []vmtest.Input{readerIn(t, w.reader(t, 0), 0)}
		}, "destination input", "a hero attests", nil},
		{"M4", "a plain-exit signature used with a destination", func(c *heroCase) {
			c.witness["destination"], c.extra = imHash, []vmtest.Input{imIn}
		}, "owner signed", "", nil},
		{"M5", "the fixture's migration to a destination no input runs", func(c *heroCase) {
			c.witness["destination"], c.witness["sig"] = unhex(t, f.Migrate.Destination), unhex(t, f.Migrate.Sig)
			c.extra = []vmtest.Input{imIn}
		}, "destination input", "", nil},
		{"M6", "the destination input leads, the hero is input 1", func(c *heroCase) {
			migrate(c)
			c.lead, c.extra = c.extra, nil
			c.outs = []vmtest.Output{{Script: otherScript, Value: besideValue}, c.outs[0]}
			at(c, 0)
		}, "", "", nil},
		{"M7", "a plain input after the destination input", func(c *heroCase) {
			migrate(c)
			c.extra = append(c.extra, plain)
		}, "", "", nil},
		{"M8", "a plain input before the destination input", func(c *heroCase) {
			migrate(c)
			c.extra = []vmtest.Input{plain, imIn}
			at(c, 2)
		}, "", "", nil},
		{"M11", "a migrating signature used as a plain exit", func(c *heroCase) { sign(c, imHash, payout) }, "owner signed", "", nil},
		{"M12", "the destination index names the plain input before the destination input", func(c *heroCase) {
			migrate(c)
			c.extra = []vmtest.Input{plain, imIn}
		}, "destination input", "", nil},
		{"M13", "the destination index names the hero itself", func(c *heroCase) {
			migrate(c)
			at(c, 0)
		}, "destination input", "", nil},
		{"M14", "a negative destination index", func(c *heroCase) {
			migrate(c)
			at(c, -1)
		}, "destination input", "", nil},
		{"M15", "a plain exit naming a destination index", func(c *heroCase) { at(c, 5) }, "", "", nil},
		{"M16", "a destination writing my sheet, my state and my roll", carries, "", "", nil},
		{"M17", "the same migration with no roll written", func(c *heroCase) {
			carries(c)
			c.outRolls = nil
		}, "", "the roll it writes", nil},
		{"M18", "the hero names its own retire as the destination and is accepted with its sheet on a coin no contract reads", func(c *heroCase) {
			c.witness["destination"] = retireHash
			at(c, 0)
			c.outSheets = [][]byte{sheet0}
			sign(c, retireHash, payout)
		}, "", "", nil},
		{"R-sheet-alone", "a plain exit writing my sheet", func(c *heroCase) { c.outSheets = [][]byte{sheet0} }, "no sheet with my serial", "", nil},
		{"R-state-alone", "a plain exit writing my state", func(c *heroCase) { c.outStates = [][]byte{state0} }, "no state with my serial", "", nil},
		{"R-roll-alone", "a plain exit writing my roll", func(c *heroCase) { c.outRolls = [][]byte{roll(serial, 1)} }, "no roll with my serial", "", nil},
	}
	for _, p := range []struct {
		name        string
		mine, other []byte
		over        int
		set         func(*heroCase, ...[]byte)
	}{
		{"sheet", sheet0, sheet(other, w.stranger.pub, w.stranger.program, zero, 0, 0, 0), 5, func(c *heroCase, r ...[]byte) { c.outSheets = r }},
		{"state", state0, patch(state0, 0, le(other, 8)...), 5, func(c *heroCase, r ...[]byte) { c.outStates = r }},
		{"roll", roll(serial, 1), roll(other, 1), 6, func(c *heroCase, r ...[]byte) { c.outRolls = r }},
	} {
		rows = append(rows,
			purseRow{"R-" + p.name + "-mine", "a " + p.name + " with my serial behind another hero's", func(c *heroCase) {
				p.set(c, p.other, p.mine)
			}, "no " + p.name + " with my serial", "", nil},
			purseRow{"R-" + p.name + "-twice", "two " + p.name + "s with my serial", func(c *heroCase) { p.set(c, p.mine, p.mine) }, "at most one record with my serial", "", nil},
			purseRow{"R-" + p.name + "-ragged", "a " + p.name + " and one more byte", func(c *heroCase) { p.set(c, p.other, []byte{0}) }, "whole records, at most four", "", nil},
			purseRow{"R-" + p.name + "-other", "another hero's " + p.name + " beside the retire", func(c *heroCase) { p.set(c, p.other) }, "", "", nil},
			purseRow{"R-" + p.name + "-over", "other heroes' " + p.name + "s past what a script reads of a packet", func(c *heroCase) {
				p.set(c, slices.Repeat([][]byte{p.other}, p.over)...)
			}, "no " + p.name + " with my serial", "", []string{"exceeds max allowed size 520"}},
		)
	}
	w.runBeside(t, start, rows)

	far := func(index int) func(*heroCase) {
		return func(c *heroCase) {
			migrate(c)
			c.extra = append(slices.Repeat([]vmtest.Input{readerIn(t, w.reader(t, 0), 0)}, index-1), imIn)
			at(c, int64(index))
		}
	}
	shared := []string{"key", "serial", "world", "seq", "expired", "live", "session", "proof", "notAfter", "slot", "other", "sheetslot", "othersheet", "base"}
	owner := []purseRow{
		{"M9", "the destination input at index 15", far(15), "", "", nil},
		{"M10", "the destination input at index 16", far(16), "", "", nil},
	}
	for _, r := range w.ownerRows(t, "R", serial, func(worldID []byte, s int64, seq []byte) []byte {
		return digestFor(worldID, s, seq, zero, payout)
	}, clockAt) {
		if slices.Contains(shared, strings.TrimPrefix(r.id, "R-")) {
			owner = append(owner, r)
		}
	}
	w.runPurse(t, start, owner)
}

func TestHeroAbandonEgg(t *testing.T) {
	w, f := loadAttestRetire(t)
	serial := num(t, w.f.Hero.Serial)
	sheet := unhex(t, w.f.Hero.Idle.Sheet)
	idle := unhex(t, w.f.Hero.Idle.State)
	egg := patch(idle, 31, 1)
	payout := unhex(t, f.Payout)
	digest := purseDigest(w.worldID, 22, serial, egg[21:25], payout, f.NotAfter)
	sig := vmtest.SignBIP340(t, w.owner.priv, digest)
	start := func() heroCase {
		return heroCase{
			fn: retireFn, serial: serial, tree: serial, assets: w.heroCoin(serial),
			sheets: [][]byte{sheet}, states: [][]byte{egg}, clock: now,
			witness: map[string][]byte{"slot": {}, "destination": make([]byte, 32), "destinationIndex": {}, "payout": payout, "notAfter": vmtest.ScriptInt(t, f.NotAfter), "sig": sig},
			outs:    []vmtest.Output{{Script: p2tr(payout), Value: heroValue}},
		}
	}
	w.runBeside(t, start, []purseRow{
		{"E1", "an owner abandons their egg without a beacon witness", nil, "", "", nil},
		{"E2", "a bred egg is abandoned without copying its roll", func(c *heroCase) {
			c.sheets[0] = patch(sheet, 120, 1, 0)
			c.rolls = [][]byte{roll(serial, 0)}
		}, "", "", nil},
		{"E3", "the egg signature is replayed after hatch with the same seq", func(c *heroCase) { c.states[0] = idle }, "owner signed", "", nil},
		{"E4", "the old retirement signature is presented for an egg", func(c *heroCase) {
			c.witness["sig"] = unhex(t, f.Retire.Sig)
		}, "owner signed", "", nil},
		{"E5", "an egg exit names a migration destination", func(c *heroCase) {
			c.witness["destination"] = bytes.Repeat([]byte{1}, 32)
		}, "egg cannot migrate", "", nil},
		{"E6", "a stranger signs for the egg", func(c *heroCase) {
			c.witness["sig"] = vmtest.SignBIP340(t, w.stranger.priv, digest)
		}, "owner signed", "", nil},
		{"E7", "the whole value goes elsewhere", func(c *heroCase) {
			c.outs[0].Script = p2tr(w.stranger.program)
		}, "whole value to the payout", "", nil},
		{"E8", "a replacement egg record is written", func(c *heroCase) { c.outStates = [][]byte{egg} }, "no hero records", "", nil},
		{"E9", "an asset is issued beside the burn", func(c *heroCase) {
			c.groups = asset.Packet{issue(0, 5)}
		}, "nothing else made or destroyed", "", nil},
		{"E10", "a second input tries to migrate the egg", func(c *heroCase) {
			c.extra = []vmtest.Input{{Script: otherScript, Value: besideValue}}
		}, "one input", "", nil},
	})
}

func TestAttestRetireFixtureAgreement(t *testing.T) {
	w, f := loadAttestRetire(t)
	serial := num(t, w.f.Hero.Serial)
	idle := unhex(t, w.f.Hero.Idle.State)
	seq, payout := idle[21:25], unhex(t, f.Payout)
	if !bytes.Equal(payout, w.owner.program) {
		t.Fatal("retirement pays another program than the owner's")
	}
	key, err := schnorr.ParsePubKey(w.owner.pub)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name, digest, sig string
		want              []byte
	}{
		{"attest", f.Attest.Digest, f.Attest.Sig, purseDigest(w.worldID, 8, serial, seq,
			cat(unhex(t, f.Attest.ReaderHash), unhex(t, f.Attest.Reader.Txid), le(f.Attest.Reader.Vout, 4)), f.NotAfter)},
		{"retire", f.Retire.Digest, f.Retire.Sig, purseDigest(w.worldID, 9, serial, seq, cat(make([]byte, 32), payout), f.NotAfter)},
		{"migrate", f.Migrate.Digest, f.Migrate.Sig, purseDigest(w.worldID, 9, serial, seq, cat(unhex(t, f.Migrate.Destination), payout), f.NotAfter)},
	} {
		if !bytes.Equal(c.want, unhex(t, c.digest)) {
			t.Fatalf("%s digest %x, fixture %s", c.name, c.want, c.digest)
		}
		sig, err := schnorr.ParseSignature(unhex(t, c.sig))
		if err != nil || !sig.Verify(c.want, key) {
			t.Fatalf("%s: the owner's signature does not verify: %v", c.name, err)
		}
	}
	if !bytes.Equal(advanced(idle), unhex(t, f.Attest.State)) {
		t.Fatalf("attest state %s is not the idle state with seq advanced", f.Attest.State)
	}
}

// A reader and a destination name one script hash per world, so neither may vary by serial.
func TestAttestRetireScripts(t *testing.T) {
	w, _ := loadAttestRetire(t)
	serial := num(t, w.f.Hero.Serial)
	for _, fn := range []string{attestFn, retireFn} {
		if !bytes.Equal(w.heroTree(t, base).Scripts[fn], w.heroTree(t, serial).Scripts[fn]) {
			t.Fatalf("Hero.%s differs between serials", fn)
		}
		t.Logf("SIZE Hero.%s %d bytes", fn, len(w.heroTree(t, serial).Scripts[fn]))
	}
	t.Logf("SIZE Reader.admit %d bytes", len(w.reader(t, 0).Scripts["admit"]))
	t.Logf("SIZE Immigrate.immigrate %d bytes", len(vmtest.Tree(t, immigrateArt, nil, w.server, w.emu.PubKey()).Scripts["immigrate"]))
}
