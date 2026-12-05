package vm

import (
	"bytes"
	"maps"
	"math/big"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/arkade-os/arkd/pkg/ark-lib/asset"
	"github.com/btcsuite/btcd/btcec/v2"
	"github.com/btcsuite/btcd/psbt/v2"
)

// heroCase is one spend of a hero coin; lead inputs come before it, extra inputs after.
type heroCase struct {
	fn                    string
	serial, tree          int64
	inputValue            int64
	assets                []vmtest.Asset
	sheets, states, rolls [][]byte
	witness               map[string][]byte
	signer                *btcec.PrivateKey
	clock, expiry         int64
	proof                 bool
	message               string
	lead, extra           []vmtest.Input
	outs                  []vmtest.Output
	outSheets, outStates  [][]byte
	outRolls              [][]byte
	groups                asset.Packet
}

type heroRow struct {
	id, name string
	mutate   func(*heroCase)
	want     string
	vm       []string
}

func (w *world) heroCoin(serial int64, extra ...vmtest.Asset) []vmtest.Asset {
	return append([]vmtest.Asset{{ID: w.hero, Amount: uint64(serial)}}, extra...)
}

func (w *world) buildHero(t *testing.T, c heroCase) (*psbt.Packet, int) {
	inst := w.heroTree(t, c.tree)
	witness := maps.Clone(c.witness)
	value := c.inputValue
	if value == 0 {
		value = heroValue
	}
	build := func() *psbt.Packet {
		in := vmtest.Input{
			Instance: inst, Function: c.fn, Value: value, Assets: c.assets,
			Witness: w.heroArt.Witness(t, c.fn, witness), Packets: packets(c.sheets, c.states, c.rolls),
		}
		inputs := append(append(append([]vmtest.Input{}, c.lead...), in), c.extra...)
		return vmtest.Tx{
			Proof: c.proof, Inputs: inputs, Outputs: c.outs, Groups: c.groups,
			Packets: packets(c.outSheets, c.outStates, c.outRolls),
		}.Build(t)
	}
	vin := len(c.lead)
	if c.proof {
		vin++
	}
	ptx := build()
	if c.signer != nil {
		witness["sig"] = vmtest.SignArkadeSighash(t, ptx, vin, c.signer)
		ptx = build()
	}
	return ptx, vin
}

func (w *world) runHero(t *testing.T, start func() heroCase, rows []heroRow) {
	for _, r := range rows {
		t.Run(r.id+" "+r.name, func(t *testing.T) {
			c := start()
			if r.mutate != nil {
				r.mutate(&c)
			}
			ptx, vin := w.buildHero(t, c)
			w.check(t, r.id, ptx, c.clock, c.expiry, c.message, verdict{w.heroTree(t, c.tree), c.fn, vin, r.want, r.vm})
		})
	}
}

func TestHeroTransfer(t *testing.T) {
	w, _ := loadPurse(t)
	f := w.f
	serial := num(t, f.Hero.Serial)
	notAfter := num(t, f.Transfer.NotAfter)
	idleSheet, idleState := unhex(t, f.Hero.Idle.Sheet), unhex(t, f.Hero.Idle.State)
	sign := func(c *heroCase, worldID []byte, seq uint32) {
		c.witness["sig"] = vmtest.SignBIP340(t, w.owner.priv,
			w.transferDigest(worldID, serial, seq, c.witness["key"], c.witness["program"], notAfter))
	}
	nextSheet := func(c *heroCase) {
		c.outSheets = [][]byte{cat(le(serial, 8), c.witness["key"], c.witness["program"], idleSheet[72:])}
	}
	nextState := func(c *heroCase, seq, epoch int64) {
		c.outStates = [][]byte{cat(c.states[0][:21], le(seq, 4), le(epoch, 2), c.states[0][27:])}
	}
	start := func() heroCase {
		return heroCase{
			fn: "act", serial: serial, tree: serial, assets: w.heroCoin(serial),
			sheets: [][]byte{idleSheet}, states: [][]byte{idleState},
			witness: actWitness(t, 1, map[string][]byte{
				"key": w.receiver.pub, "program": w.receiver.program,
				"card": unhex(t, f.Transfer.Card), "notAfter": vmtest.ScriptInt(t, notAfter), "sig": unhex(t, f.Transfer.OwnerSig),
			}),
			clock:     now,
			outs:      []vmtest.Output{{Script: w.heroTree(t, serial).PkScript, Value: heroValue, Assets: w.heroCoin(serial)}},
			outSheets: [][]byte{unhex(t, f.Transfer.Next.Sheet)}, outStates: [][]byte{unhex(t, f.Transfer.Next.State)},
		}
	}
	withBag := func(c *heroCase) {
		c.assets = w.heroCoin(serial, vmtest.Asset{ID: w.bag, Amount: 10})
		c.outs[0].Assets = c.assets
	}
	other := sheet(base+99, w.stranger.pub, w.stranger.program, make([]byte, 32), 0, 0, 0)
	otherState := patch(idleState, 0, le(base+99, 8)...)
	sixteen := func() asset.Packet {
		var groups asset.Packet
		for range 16 {
			groups = append(groups, issue(1, 1))
		}
		return groups
	}

	w.runHero(t, start, []heroRow{
		{"T1", "fixture's idle hero to the receiver", nil, "", nil},
		{"T1b", "the same with a bag asset kept on the hero", withBag, "", nil},
		{"T2", "signature by another key", func(c *heroCase) {
			c.witness["sig"] = vmtest.SignBIP340(t, w.stranger.priv, unhex(t, f.Transfer.Digest))
		}, "owner signed the transfer", nil},
		{"T3", "owner's signature, another new key", func(c *heroCase) {
			c.witness["key"], c.witness["card"] = w.stranger.pub, w.card(t, w.stranger, w.receiver.program)
			nextSheet(c)
		}, "owner signed the transfer", nil},
		{"T4", "owner's signature, another new program", func(c *heroCase) {
			c.witness["program"], c.witness["card"] = w.stranger.program, w.card(t, w.receiver, w.stranger.program)
			nextSheet(c)
		}, "owner signed the transfer", nil},
		{"T5", "card signed by the giver", func(c *heroCase) {
			c.witness["card"] = w.card(t, w.owner, w.receiver.program)
		}, "receiver's payout card", nil},
		{"T6", "hero's seq one past the signed one", func(c *heroCase) {
			c.states[0] = patch(idleState, 21, le(6, 4)...)
			nextState(c, 7, 3)
		}, "owner signed the transfer", nil},
		{"T7", "clock past notAfter", func(c *heroCase) { c.clock = notAfter + 1 }, "not expired", nil},
		{"T7b", "clock at notAfter", func(c *heroCase) { c.clock = notAfter }, "not expired", nil},
		{"T7c", "clock one second before notAfter", func(c *heroCase) { c.clock = notAfter - 1 }, "", nil},
		{"T8a", "the hero is an egg", func(c *heroCase) { c.states[0] = patch(idleState, 31, 1) }, "idle", nil},
		{"T8b", "the hero is in a session", func(c *heroCase) { c.states[0] = unhex(t, f.Hero.Session.State) }, "idle", nil},
		{"T9a", "genome byte changed in packet 72", func(c *heroCase) {
			c.outSheets[0] = patch(c.outSheets[0], 80, c.outSheets[0][80]^1)
		}, "sheet", nil},
		{"T9b", "xp changed in packet 73", func(c *heroCase) { c.outStates[0] = patch(c.outStates[0], 8, 121) }, "state", nil},
		{"T9c", "seq not advanced", func(c *heroCase) { nextState(c, 5, 3) }, "state", nil},
		{"T9d", "epoch not advanced", func(c *heroCase) { nextState(c, 6, 2) }, "state", nil},
		{"T9e", "packet 73 absent", func(c *heroCase) { c.outStates = nil }, "state", nil},
		{"T9f", "packet 72 absent", func(c *heroCase) { c.outSheets = nil }, "sheet", nil},
		{"T10", "packet 74 present", func(c *heroCase) { c.outRolls = [][]byte{roll(serial, 1)} }, "no roll", nil},
		{"T11a", "value lowered, difference to a second output", func(c *heroCase) {
			c.outs[0].Value--
			c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 1})
		}, "hero continues", []string{"source value"}},
		{"T11b", "output script changed", func(c *heroCase) { c.outs[0].Script = otherScript }, "hero continues", []string{"source script"}},
		{"T11c", "a bag asset moved to another output", func(c *heroCase) {
			withBag(c)
			c.outs[0].Assets = w.heroCoin(serial)
			c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 0, Assets: []vmtest.Asset{{ID: w.bag, Amount: 10}}})
		}, "hero continues", []string{"source assets"}},
		{"T11d", "an asset issued onto the hero's output", func(c *heroCase) {
			c.groups = asset.Packet{issue(0, 5)}
		}, "hero continues", []string{"source assets"}},
		{"T12", "a second input", func(c *heroCase) {
			c.extra = []vmtest.Input{{Script: otherScript, Value: 1000}}
		}, "one input", nil},
		{"T13", "inside an intent proof", func(c *heroCase) { c.proof, c.message = true, register }, "one input", nil},
		{"T13b", "register message on an ordinary transaction", func(c *heroCase) { c.message = register }, "not in a proof", nil},
		{"T14a", "coin at the hero's script with no HERO", func(c *heroCase) {
			c.assets, c.outs[0].Assets = nil, nil
		}, "int n = tx.inputs[i].assets.lookup(heroAsset);", []string{"no asset packet"}},
		{"T14a2", "coin at the hero's script with a bag asset and no HERO", func(c *heroCase) {
			c.assets = []vmtest.Asset{{ID: w.bag, Amount: 10}}
			c.outs[0].Assets = c.assets
		}, "int n = tx.inputs[i].assets.lookup(heroAsset);", nil},
		{"T14b", "coin at the hero's script with 1 HERO", func(c *heroCase) {
			c.assets, c.outs[0].Assets = w.heroCoin(1), w.heroCoin(1)
		}, "a hero", nil},
		{"T15a", "two heroes' records, slot names the other's", func(c *heroCase) {
			c.sheets, c.states = [][]byte{other, idleSheet}, [][]byte{otherState, idleState}
		}, "slot holds my record", nil},
		{"T15b", "two heroes' records, mine second, slot 1", func(c *heroCase) {
			c.sheets, c.states = [][]byte{other, idleSheet}, [][]byte{otherState, idleState}
			c.witness["slot"] = vmtest.ScriptInt(t, 1)
		}, "", nil},
		{"T15c", "slot past the records", func(c *heroCase) { c.witness["slot"] = vmtest.ScriptInt(t, 1) }, "slot in range", nil},
		{"T15d", "negative slot", func(c *heroCase) { c.witness["slot"] = vmtest.ScriptInt(t, -1) }, "slot in range", nil},
		{"T15e", "slot holds my state but is past the sheets", func(c *heroCase) {
			c.states = [][]byte{otherState, idleState}
			c.witness["slot"] = vmtest.ScriptInt(t, 1)
		}, "slot in range", nil},
		{"T15f", "slot holds my state and another hero's sheet", func(c *heroCase) {
			c.sheets = [][]byte{other}
		}, "slot holds my record", nil},
		{"T16a", "a fresh asset issued to another output", func(c *heroCase) {
			c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 0})
			c.groups = asset.Packet{issue(1, 5)}
		}, "nothing made or destroyed", nil},
		{"T16b", "a bag asset burned", func(c *heroCase) {
			withBag(c)
			c.outs[0].Assets = w.heroCoin(serial)
		}, "hero continues", []string{"source assets"}},
		{"T16c", "seventeen asset groups", func(c *heroCase) {
			c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 0})
			c.groups = sixteen()
		}, "at most 16 asset groups", nil},
		{"T16d", "fifteen groups kept, the sixteenth a fresh issuance", func(c *heroCase) {
			c.assets = w.heroCoin(serial, w.bags(14)...)
			c.outs[0].Assets = c.assets
			c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 0})
			c.groups = asset.Packet{issue(1, 5)}
		}, "nothing made or destroyed", nil},
		{"T16e", "fifteen groups kept, the sixteenth balanced", func(c *heroCase) {
			c.assets = w.heroCoin(serial, w.bags(15)...)
			c.outs[0].Assets = c.assets
		}, "", nil},
		{"T17", "signature made for another world id", func(c *heroCase) {
			sign(c, bytes.Repeat([]byte{0xee}, 32), 5)
		}, "owner signed the transfer", nil},
		{"T18a", "seq 2^32-2 advances to 2^32-1", func(c *heroCase) {
			c.states[0] = patch(idleState, 21, le(1<<32-2, 4)...)
			sign(c, w.worldID, 1<<32-2)
			nextState(c, 1<<32-1, 3)
		}, "", nil},
		{"T18b", "seq 2^32-1 cannot advance", func(c *heroCase) {
			c.states[0] = patch(idleState, 21, le(1<<32-1, 4)...)
			sign(c, w.worldID, 1<<32-1)
			nextState(c, 0, 3)
		}, "counter full", nil},
		{"T18c", "epoch 65535 cannot advance", func(c *heroCase) {
			c.states[0] = patch(idleState, 25, 0xff, 0xff)
			nextState(c, 6, 0)
		}, "counter full", nil},
		{"T19", "new key 31 bytes and new program 33 bytes", func(c *heroCase) {
			joined := cat(w.receiver.pub, w.receiver.program)
			c.witness["key"], c.witness["program"] = joined[:31], joined[31:]
		}, "key and program are 32 bytes", nil},
	})
	w.runPurse(t, start, append([]purseRow{
		{"T20", "the owner's signature for this transfer under withdraw's code", func(c *heroCase) {
			c.witness["sig"] = vmtest.SignBIP340(t, w.owner.priv,
				digest(0, w.worldID, []byte{2}, le(serial, 8), le(5, 4), w.receiver.pub, w.receiver.program, le(notAfter, 5)))
		}, "owner signed the transfer", "", nil},
		{"T21", "a funder's coin at input 1, its value into the hero", func(c *heroCase) {
			c.extra = []vmtest.Input{w.fundIn(t, w.owner.pub, 1000, 0)}
			c.outs[0].Value += 1000
		}, "one input", "", nil},
		{"T22", "notAfter past five bytes", func(c *heroCase) { setInt(t, c, "notAfter", 1<<40) }, "unsigned field fits", "", nil},
	}, unused("T-unused", "amount", "toProgram", "energy", "t")...))
}

func TestHeroHatch(t *testing.T) {
	w := load(t)
	f := w.f
	serial := num(t, f.Hero.Serial)
	eggSheetIn, eggStateIn := unhex(t, f.Hatch.Egg.Sheet), unhex(t, f.Hatch.Egg.State)
	beaconSig := unhex(t, f.Beacon.Signature)
	start := func() heroCase {
		return heroCase{
			fn: "hatch", serial: serial, tree: serial, assets: w.heroCoin(serial),
			sheets: [][]byte{eggSheetIn}, states: [][]byte{eggStateIn},
			witness:   map[string][]byte{"slot": vmtest.ScriptInt(t, 0), "sig": beaconSig},
			clock:     now,
			outs:      []vmtest.Output{{Script: w.heroTree(t, serial).PkScript, Value: heroValue, Assets: w.heroCoin(serial)}},
			outSheets: [][]byte{unhex(t, f.Hatch.Next.Sheet)}, outStates: [][]byte{unhex(t, f.Hatch.Next.State)},
		}
	}
	withSig := func(c *heroCase, sig []byte) {
		c.witness["sig"] = sig
		c.outSheets[0] = patch(c.outSheets[0], 72, genomeOf(sig, serial)...)
	}
	fieldP, _ := new(big.Int).SetString("21888242871839275222246405745257275088696311157297823662689037894645226208583", 10)
	shifted := new(big.Int).Add(new(big.Int).SetBytes(beaconSig[:32]), fieldP)
	if shifted.BitLen() > 256 {
		t.Fatalf("x + p does not fit 32 bytes")
	}
	nonCanonical := cat(shifted.FillBytes(make([]byte, 32)), beaconSig[32:])

	w.runHero(t, start, []heroRow{
		{"H1", "fixture's egg hatches by its round's signature", nil, "", nil},
		{"H1b", "the same with a bag asset kept on the hero", func(c *heroCase) {
			c.assets = w.heroCoin(serial, vmtest.Asset{ID: w.bag, Amount: 10})
			c.outs[0].Assets = c.assets
		}, "", nil},
		{"H2a", "one signature byte flipped", func(c *heroCase) {
			withSig(c, patch(beaconSig, 40, beaconSig[40]^1))
		}, "Drand.verifyKey(", nil},
		{"H2b", "egg pinned to the next round", func(c *heroCase) {
			c.states[0] = patch(eggStateIn, 32, le(f.Beacon.Round+1, 8)...)
		}, "Drand.verifyKey(", nil},
		{"H3", "packet genome differs in one byte", func(c *heroCase) {
			c.outSheets[0] = patch(c.outSheets[0], 90, c.outSheets[0][90]^1)
		}, "sheet", nil},
		{"H4a", "not an egg (idle)", func(c *heroCase) { c.states[0] = patch(eggStateIn, 31, 0) }, "an egg", nil},
		{"H4b", "in a session", func(c *heroCase) { c.states[0] = patch(eggStateIn, 31, 2) }, "an egg", nil},
		{"H5a", "sire non-zero", func(c *heroCase) { c.sheets[0] = patch(eggSheetIn, 104, 1) }, "first generation", nil},
		{"H5b", "generation non-zero", func(c *heroCase) { c.sheets[0] = patch(eggSheetIn, 120, 1) }, "first generation", nil},
		{"H5c", "dam non-zero", func(c *heroCase) { c.sheets[0] = patch(eggSheetIn, 112, 1) }, "first generation", nil},
		{"H6a", "output state still says egg", func(c *heroCase) { c.outStates[0] = patch(c.outStates[0], 31, 1) }, "state", nil},
		{"H6b", "round cleared", func(c *heroCase) { c.outStates[0] = patch(c.outStates[0], 32, le(0, 8)...) }, "state", nil},
		{"H6c", "round changed", func(c *heroCase) {
			c.outStates[0] = patch(c.outStates[0], 32, le(f.Beacon.Round+1, 8)...)
		}, "state", nil},
		{"H7a", "two inputs", func(c *heroCase) { c.extra = []vmtest.Input{{Script: otherScript, Value: 1000}} }, "one input", nil},
		{"H7b", "in a proof", func(c *heroCase) { c.proof, c.message = true, register }, "one input", nil},
		{"H7b2", "register message on an ordinary transaction", func(c *heroCase) { c.message = register }, "not in a proof", nil},
		{"H7c", "value changed", func(c *heroCase) { c.outs[0].Value-- }, "hero continues", []string{"source value"}},
		{"H7d", "packet 74 present", func(c *heroCase) { c.outRolls = [][]byte{roll(serial, 1)} }, "no roll", nil},
		{"H7e", "a bag asset burned", func(c *heroCase) {
			c.assets = w.heroCoin(serial, vmtest.Asset{ID: w.bag, Amount: 10})
		}, "hero continues", []string{"source assets"}},
		{"H7f", "a fresh asset issued to another output", func(c *heroCase) {
			c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 0})
			c.groups = asset.Packet{issue(1, 5)}
		}, "nothing made or destroyed", nil},
		{"H8", "x coordinate re-encoded as x + p", func(c *heroCase) { withSig(c, nonCanonical) }, "Drand.verifyKey(", nil},
		{"H9", "a 63-byte signature", func(c *heroCase) { withSig(c, beaconSig[:63]) }, "Drand.verifyKey(", nil},
		{"H10", "slot past the records", func(c *heroCase) { c.witness["slot"] = vmtest.ScriptInt(t, 1) }, "slot in range", nil},
		{"H11", "two records, slot names the other's", func(c *heroCase) {
			c.sheets = [][]byte{eggSheet(base+99, w.stranger.pub, w.stranger.program), eggSheetIn}
			c.states = [][]byte{eggState(base+99, f.Beacon.Round), eggStateIn}
		}, "slot holds my record", nil},
		{"H12", "coin at the hero's script with 1 HERO", func(c *heroCase) {
			c.assets, c.outs[0].Assets = w.heroCoin(1), w.heroCoin(1)
		}, "a hero", nil},
		{"H13", "seventeen asset groups", func(c *heroCase) {
			c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 0})
			for range 16 {
				c.groups = append(c.groups, issue(1, 1))
			}
		}, "at most 16 asset groups", nil},
		{"H14", "slot holds my state but is past the sheets", func(c *heroCase) {
			c.states = [][]byte{eggState(base+99, f.Beacon.Round), eggStateIn}
			c.witness["slot"] = vmtest.ScriptInt(t, 1)
		}, "slot in range", nil},
		{"H15", "slot holds my state and another hero's sheet", func(c *heroCase) {
			c.sheets = [][]byte{eggSheet(base+99, w.stranger.pub, w.stranger.program)}
		}, "slot holds my record", nil},
		{"H16", "fifteen groups kept, the sixteenth a fresh issuance", func(c *heroCase) {
			c.assets = w.heroCoin(serial, w.bags(14)...)
			c.outs[0].Assets = c.assets
			c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 0})
			c.groups = asset.Packet{issue(1, 5)}
		}, "nothing made or destroyed", nil},
	})
}

func TestHeroRenew(t *testing.T) {
	w := load(t)
	f := w.f
	serial := num(t, f.Hero.Serial)
	idleSheet, idleState := unhex(t, f.Hero.Idle.Sheet), unhex(t, f.Hero.Idle.State)
	const expiry = now + 3600
	start := func() heroCase {
		return heroCase{
			fn: "renew", serial: serial, tree: serial, assets: w.heroCoin(serial),
			sheets: [][]byte{idleSheet}, states: [][]byte{idleState},
			witness: map[string][]byte{"sig": {}}, signer: w.owner.priv,
			clock: now, expiry: expiry, proof: true, message: register,
			outs:      []vmtest.Output{{Script: w.heroTree(t, serial).PkScript, Value: heroValue, Assets: w.heroCoin(serial)}},
			outSheets: [][]byte{idleSheet}, outStates: [][]byte{idleState},
		}
	}
	other := sheet(base+99, w.stranger.pub, w.stranger.program, make([]byte, 32), 0, 0, 0)
	otherState := patch(idleState, 0, le(base+99, 8)...)
	forged := patch(idleSheet, 8, w.stranger.pub...)

	w.runHero(t, start, []heroRow{
		{"R1", "idle hero renews in a register proof", nil, "", nil},
		{"R2", "an egg renews", func(c *heroCase) {
			c.sheets, c.states = [][]byte{unhex(t, f.Hatch.Egg.Sheet)}, [][]byte{unhex(t, f.Hatch.Egg.State)}
			c.outSheets, c.outStates = c.sheets, c.states
		}, "", nil},
		{"R3", "in a session", func(c *heroCase) {
			c.states = [][]byte{unhex(t, f.Hero.Session.State)}
			c.outStates = c.states
		}, "not in a session", nil},
		{"R4a", "signed by another key", func(c *heroCase) { c.signer = w.stranger.priv }, "owner", nil},
		{"R4b", "empty signature", func(c *heroCase) { c.signer = nil }, "owner", nil},
		{"R5a", "proof's sheet names another owner key", func(c *heroCase) { c.outSheets = [][]byte{forged} }, "sheet kept", nil},
		{"R5b", "proof's state differs", func(c *heroCase) {
			c.outStates = [][]byte{patch(idleState, 8, 121)}
		}, "state kept", nil},
		{"R6a", "my sheet twice in packet 72", func(c *heroCase) {
			c.outSheets = [][]byte{idleSheet, idleSheet}
		}, "at most one record with my serial", nil},
		{"R6b", "my state twice in packet 73", func(c *heroCase) {
			c.outStates = [][]byte{idleState, idleState}
		}, "at most one record with my serial", nil},
		{"R7a", "hero at input 2, its sheet at position 0", func(c *heroCase) {
			c.lead = []vmtest.Input{{Script: otherScript, Value: 1000}}
			c.outs = append([]vmtest.Output{{Script: otherScript, Value: 1000}}, c.outs...)
			c.outSheets = [][]byte{idleSheet, other}
		}, "sheet at my output's position", nil},
		{"R7c", "proof's state at another slot than its sheet", func(c *heroCase) {
			c.outStates = [][]byte{otherState, idleState}
		}, "state at my output's position", nil},
		{"R8a", "creating roll dropped by the proof", func(c *heroCase) {
			c.rolls = [][]byte{roll(serial, 1)}
		}, "roll kept", nil},
		{"R8b", "proof adds a roll under my serial", func(c *heroCase) {
			c.outRolls = [][]byte{roll(serial, 1)}
		}, "roll kept", nil},
		{"R8c", "roll kept identical", func(c *heroCase) {
			c.rolls, c.outRolls = [][]byte{roll(serial, 1)}, [][]byte{roll(serial, 1)}
		}, "", nil},
		{"R8d", "proof carries a roll under another serial only", func(c *heroCase) {
			c.outRolls = [][]byte{roll(base+99, 1)}
		}, "", nil},
		{"R8e", "roll kept with one data byte changed", func(c *heroCase) {
			c.rolls, c.outRolls = [][]byte{roll(serial, 1)}, [][]byte{roll(serial, 2)}
		}, "roll kept", nil},
		{"R9", "one second before the world renewal window", func(c *heroCase) { c.clock = expiry - heroRenewWindow - 1 }, "requireRenewal(renewWindow);", nil},
		{"R9b", "at the world renewal window", func(c *heroCase) { c.clock = expiry - heroRenewWindow }, "", nil},
		{"R10a", "an ordinary transaction", func(c *heroCase) { c.proof, c.message = false, "" }, "requireRenewal(renewWindow);", nil},
		{"R10b", "message type delete", func(c *heroCase) {
			c.message = `{"type":"delete","onchain_output_indexes":[]}`
		}, "requireRenewal(renewWindow);", nil},
		{"R10c", "onchain_output_indexes not empty", func(c *heroCase) {
			c.message = `{"type":"register","onchain_output_indexes":[0]}`
		}, "requireRenewal(renewWindow);", nil},
		{"R11a", "output value changed", func(c *heroCase) { c.outs[0].Value-- }, "requireRenewal(renewWindow);", []string{"source value"}},
		{"R11b", "output script changed", func(c *heroCase) { c.outs[0].Script = otherScript }, "requireRenewal(renewWindow);", []string{"source script"}},
		{"R11c", "an asset dropped", func(c *heroCase) {
			c.assets = w.heroCoin(serial, vmtest.Asset{ID: w.bag, Amount: 10})
		}, "requireRenewal(renewWindow);", []string{"source assets"}},
		{"R12a", "forged records, attacker's key and signature, no HERO", func(c *heroCase) {
			c.sheets, c.outSheets, c.signer = [][]byte{forged}, [][]byte{forged}, w.stranger.priv
			c.assets, c.outs[0].Assets = nil, nil
		}, "int n = tx.inputs[i].assets.lookup(heroAsset);", []string{"no asset packet"}},
		{"R12b", "forged records, attacker's key and signature, 1 HERO", func(c *heroCase) {
			c.sheets, c.outSheets, c.signer = [][]byte{forged}, [][]byte{forged}, w.stranger.priv
			c.assets, c.outs[0].Assets = w.heroCoin(1), w.heroCoin(1)
		}, "a hero", nil},
		{"R13", "five records in the creating packet 72", func(c *heroCase) {
			c.sheets = [][]byte{other, other, other, other, idleSheet}
		}, "bytes sheet = one(tx.inputs[me].packet(72), 122, mine);", []string{"exceeds max allowed size"}},
		{"R13b", "five records in the proof's packet 72", func(c *heroCase) {
			c.outSheets = [][]byte{idleSheet, other, other, other, other}
		}, "sheet kept", []string{"exceeds max allowed size"}},
		{"R14", "creating packet 72 holds only another hero's sheet", func(c *heroCase) {
			c.sheets = [][]byte{other}
		}, "a record with my serial", nil},
		{"R15", "creating packet 72 one byte short", func(c *heroCase) {
			c.sheets = [][]byte{idleSheet[:121]}
		}, "whole records, at most four", nil},
		{"R1b", "idle hero with a bag asset renews", func(c *heroCase) {
			c.assets = w.heroCoin(serial, vmtest.Asset{ID: w.bag, Amount: 10})
			c.outs[0].Assets = c.assets
		}, "", nil},
		{"R13c", "four sheets in the creating packet 72, mine first", func(c *heroCase) {
			c.sheets = [][]byte{idleSheet, other, other, other}
		}, "", nil},
		{"R16", "my sheet twice in the creating packet 72", func(c *heroCase) {
			c.sheets = [][]byte{idleSheet, idleSheet}
		}, "at most one record with my serial", nil},
		{"R17", "creating packet 73 one byte short", func(c *heroCase) {
			c.states = [][]byte{idleState[:110]}
		}, "whole records, at most four", nil},
		{"R18", "my state twice in the creating packet 73", func(c *heroCase) {
			c.states = [][]byte{idleState, idleState}
		}, "at most one record with my serial", nil},
		{"R19", "creating packet 73 holds only another hero's state", func(c *heroCase) {
			c.states = [][]byte{otherState}
		}, "a record with my serial", nil},
		{"R20", "proof's packet 72 one byte short", func(c *heroCase) {
			c.outSheets = [][]byte{idleSheet[:121]}
		}, "whole records, at most four", nil},
		{"R21", "proof's packet 72 holds only another hero's sheet", func(c *heroCase) {
			c.outSheets = [][]byte{other}
		}, "a record with my serial", nil},
		{"R22", "proof's packet 73 one byte short", func(c *heroCase) {
			c.outStates = [][]byte{idleState[:110]}
		}, "whole records, at most four", nil},
		{"R23", "proof's packet 73 holds only another hero's state", func(c *heroCase) {
			c.outStates = [][]byte{otherState}
		}, "a record with my serial", nil},
		{"R24", "five rolls in the creating packet 74, mine last, proof drops it", func(c *heroCase) {
			c.rolls = [][]byte{roll(base+91, 1), roll(base+92, 1), roll(base+93, 1), roll(base+94, 1), roll(serial, 1)}
		}, "whole records, at most four", nil},
		{"R25", "my roll twice in the creating packet 74", func(c *heroCase) {
			c.rolls = [][]byte{roll(serial, 1), roll(serial, 1)}
			c.outRolls = [][]byte{roll(serial, 1)}
		}, "at most one record with my serial", nil},
		{"R26", "five rolls in the proof's packet 74, mine last", func(c *heroCase) {
			c.rolls = [][]byte{roll(serial, 1)}
			c.outRolls = [][]byte{roll(base+91, 1), roll(base+92, 1), roll(base+93, 1), roll(base+94, 1), roll(serial, 1)}
		}, "whole records, at most four", nil},
		{"R27", "my roll twice in the proof's packet 74", func(c *heroCase) {
			c.rolls = [][]byte{roll(serial, 1)}
			c.outRolls = [][]byte{roll(serial, 1), roll(serial, 1)}
		}, "at most one record with my serial", nil},
		{"R29", "proof's packet 73 absent", func(c *heroCase) { c.outStates = nil }, "state kept", nil},
		{"R30", "proof's packet 72 absent", func(c *heroCase) { c.outSheets = nil }, "sheet kept", nil},
		{"R28", "four rolls in the proof's packet 74, mine kept among them", func(c *heroCase) {
			c.rolls = [][]byte{roll(serial, 1)}
			c.outRolls = [][]byte{roll(base+91, 1), roll(base+92, 1), roll(base+93, 1), roll(serial, 1)}
		}, "", nil},
	})
}

func TestHeroRenewTwo(t *testing.T) {
	w := load(t)
	f := w.f
	a := num(t, f.Hero.Serial)
	b := base + 99
	sheetA, stateA := unhex(t, f.Hero.Idle.Sheet), unhex(t, f.Hero.Idle.State)
	sheetB := sheet(b, w.receiver.pub, w.receiver.program, bytes.Repeat([]byte{3}, 32), 0, 0, 0)
	stateB := patch(stateA, 0, le(b, 8)...)
	treeA, treeB := w.heroTree(t, a), w.heroTree(t, b)
	sigs := map[string][]byte{"A": {}, "B": {}}
	build := func() *psbt.Packet {
		return vmtest.Tx{
			Proof: true,
			Inputs: []vmtest.Input{
				{Instance: treeA, Function: "renew", Value: heroValue, Assets: w.heroCoin(a),
					Witness: w.heroArt.Witness(t, "renew", map[string][]byte{"sig": sigs["A"]}), Packets: packets([][]byte{sheetA}, [][]byte{stateA}, nil)},
				{Instance: treeB, Function: "renew", Value: heroValue, Assets: w.heroCoin(b),
					Witness: w.heroArt.Witness(t, "renew", map[string][]byte{"sig": sigs["B"]}), Packets: packets([][]byte{sheetB}, [][]byte{stateB}, nil)},
			},
			Outputs: []vmtest.Output{
				{Script: treeA.PkScript, Value: heroValue, Assets: w.heroCoin(a)},
				{Script: treeB.PkScript, Value: heroValue, Assets: w.heroCoin(b)},
			},
			Packets: packets([][]byte{sheetA, sheetB}, [][]byte{stateA, stateB}, nil),
		}.Build(t)
	}
	ptx := build()
	sigs["A"], sigs["B"] = vmtest.SignArkadeSighash(t, ptx, 1, w.owner.priv), vmtest.SignArkadeSighash(t, ptx, 2, w.receiver.priv)
	ptx = build()
	t.Run("R7b two heroes renew in one proof", func(t *testing.T) {
		w.check(t, "R7b", ptx, now, now+3600, register,
			verdict{treeA, "renew", 1, "", nil}, verdict{treeB, "renew", 2, "", nil})
	})
}

func TestHeroPending(t *testing.T) {
	w := load(t)
	serial := num(t, w.f.Hero.Serial)
	tree := w.heroTree(t, serial)
	for _, r := range []struct {
		id, name string
		proof    bool
		message  string
		want     string
	}{
		{"P1", "get-pending-tx", true, pending, ""},
		{"P2", "register", true, register, "pending only"},
		{"P3", "no proof", false, "", "pending only"},
	} {
		t.Run(r.id+" "+r.name, func(t *testing.T) {
			ptx := vmtest.Tx{
				Proof:   r.proof,
				Inputs:  []vmtest.Input{{Instance: tree, Function: "pending", Value: heroValue, Assets: w.heroCoin(serial), Witness: w.heroArt.Witness(t, "pending", nil)}},
				Outputs: []vmtest.Output{{Script: tree.PkScript, Value: heroValue, Assets: w.heroCoin(serial)}},
			}.Build(t)
			vin := 0
			if r.proof {
				vin = 1
			}
			w.check(t, r.id, ptx, now, 0, r.message, verdict{tree, "pending", vin, r.want, nil})
		})
	}
}
