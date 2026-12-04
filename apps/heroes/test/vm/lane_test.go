package vm

import (
	"maps"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/arkade-os/arkd/pkg/ark-lib/asset"
	"github.com/btcsuite/btcd/btcec/v2"
	"github.com/btcsuite/btcd/psbt/v2"
)

type summonCase struct {
	lane                  *vmtest.Instance
	serial, round         int64
	laneAssets            []vmtest.Asset
	offerValue            int64
	offerAssets           []vmtest.Asset
	witness               map[string][]byte
	outs                  []vmtest.Output
	sheets, states, rolls [][]byte
	groups                asset.Packet
	offerFirst, proof     bool
	extra                 []vmtest.Input
	message               string
	clock                 int64
}

type summonRow struct {
	id, name    string
	mutate      func(*summonCase)
	lane, offer string
}

// summonFor is a summon from a lane holding seqNow SEQ and gen0Now GEN0, with Go-built egg records.
func (w *world) summonFor(t *testing.T, laneID, supply, seqNow, gen0Now int64) summonCase {
	serial := base + laneID*base + supply - seqNow
	round := num(t, w.f.Summon.Round)
	lane, egg := w.lane(t, laneID, supply), w.heroTree(t, serial)
	return summonCase{
		lane: lane, serial: serial, round: round,
		laneAssets: w.assets(w.ctrl, int64(1), w.seq, seqNow, w.gen0, gen0Now),
		offerValue: carrier + w.price,
		witness: map[string][]byte{
			"round": vmtest.ScriptInt(t, round), "qPar": {egg.Parity()},
			"ownerKey": w.buyer.pub, "ownerProgram": w.buyer.program, "card": unhex(t, w.f.Summon.Card),
		},
		outs: []vmtest.Output{
			{Script: egg.PkScript, Value: carrier, Assets: w.heroCoin(serial)},
			{Script: lane.PkScript, Value: laneValue, Assets: w.assets(w.ctrl, int64(1), w.seq, seqNow-1, w.gen0, gen0Now-1)},
			{Script: p2tr(w.publisher.program), Value: w.price},
		},
		sheets: [][]byte{eggSheet(serial, w.buyer.pub, w.buyer.program)},
		states: [][]byte{eggState(serial, round)},
		clock:  w.due(round) - 30,
	}
}

func (w *world) fixtureSummon(t *testing.T) summonCase {
	s := w.f.Summon
	c := w.summonFor(t, num(t, s.LaneID), num(t, s.SeqSupply), num(t, s.SeqNow), num(t, s.Gen0Now))
	if c.serial != num(t, s.Serial) || c.offerValue != num(t, s.Carrier)+num(t, s.Price) {
		t.Fatalf("summon serial %d or offer value %d disagree with the fixture", c.serial, c.offerValue)
	}
	c.sheets, c.states = [][]byte{unhex(t, s.Egg.Sheet)}, [][]byte{unhex(t, s.Egg.State)}
	return c
}

func (w *world) buildSummon(t *testing.T, c summonCase) (*psbt.Packet, int, int) {
	lane := vmtest.Input{Instance: c.lane, Function: "summon", Value: laneValue, Assets: c.laneAssets, Witness: w.laneArt.Witness(t, "summon", c.witness)}
	offer := vmtest.Input{Instance: w.offer, Function: "summon", Value: c.offerValue, Assets: c.offerAssets, Witness: w.offerArt.Witness(t, "summon", nil)}
	inputs, laneVin, offerVin := []vmtest.Input{lane, offer}, 0, 1
	if c.offerFirst {
		inputs, laneVin, offerVin = []vmtest.Input{offer, lane}, 1, 0
	}
	if c.proof {
		laneVin, offerVin = laneVin+1, offerVin+1
	}
	ptx := vmtest.Tx{
		Proof: c.proof, Inputs: append(inputs, c.extra...), Outputs: c.outs, Groups: c.groups,
		Packets: packets(c.sheets, c.states, c.rolls),
	}.Build(t)
	return ptx, laneVin, offerVin
}

func (w *world) runSummon(t *testing.T, start func() summonCase, rows []summonRow) {
	for _, r := range rows {
		t.Run(r.id+" "+r.name, func(t *testing.T) {
			c := start()
			c.witness = maps.Clone(c.witness)
			if r.mutate != nil {
				r.mutate(&c)
			}
			ptx, laneVin, offerVin := w.buildSummon(t, c)
			w.check(t, r.id, ptx, c.clock, c.clock+86_016, c.message,
				verdict{c.lane, "summon", laneVin, r.lane, nil}, verdict{w.offer, "summon", offerVin, r.offer, nil})
		})
	}
}

func TestSummon(t *testing.T) {
	w := load(t)
	start := func() summonCase { return w.fixtureSummon(t) }
	due := func(c *summonCase) int64 { return w.due(c.round) }
	egg := func(c *summonCase, serial int64) {
		tree := w.heroTree(t, serial)
		c.outs[0].Script, c.witness["qPar"] = tree.PkScript, []byte{tree.Parity()}
	}
	laneOut := func(c *summonCase, pairs ...any) { c.outs[1].Assets = w.assets(pairs...) }
	ctrl, seq, gen0 := w.ctrl, w.seq, w.gen0
	one := int64(1)

	w.runSummon(t, start, []summonRow{
		{"S1/O1", "fixture's summon, both inputs pass", nil, "", ""},
		{"S2a", "egg at the address of serial + 1", func(c *summonCase) { egg(c, c.serial+1) }, "the address of this serial", ""},
		{"S2b", "egg at an arbitrary key's script", func(c *summonCase) {
			c.outs[0].Script = p2tr(w.stranger.pub)
		}, "the address of this serial", ""},
		{"S2c", "the other parity byte", func(c *summonCase) { c.witness["qPar"] = []byte{c.witness["qPar"][0] ^ 1} }, "the address of this serial", ""},
		{"S2d", "a two-byte parity hint", func(c *summonCase) {
			c.witness["qPar"] = append(c.witness["qPar"], 0)
		}, "parity hint is one byte", ""},
		{"S2e", "egg output at witness version 0", func(c *summonCase) {
			c.outs[0].Script = append([]byte{0x00, 0x20}, c.outs[0].Script[2:]...)
		}, "taproot", ""},
		{"S3a", "packet 72 names a key other than the witness key", func(c *summonCase) {
			c.sheets[0] = patch(c.sheets[0], 8, w.stranger.pub...)
		}, "egg sheet", "owned by the funder"},
		{"S3b", "card signed by another key", func(c *summonCase) {
			c.witness["card"] = w.card(t, w.stranger, w.buyer.program)
		}, "owner's payout card", ""},
		{"S3c", "card for another program", func(c *summonCase) {
			c.witness["card"] = w.card(t, w.buyer, w.stranger.program)
		}, "owner's payout card", ""},
		{"S3d", "owner key 31 bytes", func(c *summonCase) {
			c.witness["ownerKey"] = w.buyer.pub[:31]
		}, "key and program are 32 bytes", ""},
		{"S4a", "clock at due - 13", func(c *summonCase) { c.clock = due(c) - 13 }, "", ""},
		{"S4b", "clock at due - 12", func(c *summonCase) { c.clock = due(c) - 12 }, "round too near", ""},
		{"S4c", "clock at due + 1", func(c *summonCase) { c.clock = due(c) + 1 }, "round too near", ""},
		{"S4d", "clock at due - 60", func(c *summonCase) { c.clock = due(c) - 60 }, "", ""},
		{"S4e", "clock at due - 61", func(c *summonCase) { c.clock = due(c) - 61 }, "round too far", ""},
		{"S5a", "serial + 1 units minted to the egg", func(c *summonCase) {
			c.outs[0].Assets = w.heroCoin(c.serial + 1)
		}, "its serial and nothing else", "minted in this transaction"},
		{"S5b", "a second output also receives HERO", func(c *summonCase) {
			c.outs[2].Assets = w.heroCoin(1)
		}, "minted whole", "minted in this transaction"},
		{"S5c", "the egg carries a second asset", func(c *summonCase) {
			c.outs[0].Assets = append(w.heroCoin(c.serial), vmtest.Asset{ID: gen0, Amount: 1})
			laneOut(c, ctrl, one, seq, int64(989), gen0, int64(38))
		}, "its serial and nothing else", ""},
		{"S5d", "egg value 331", func(c *summonCase) { c.outs[0].Value = 331 }, "carrier only", "spent whole on the egg"},
		{"S5e", "egg value 329", func(c *summonCase) { c.outs[0].Value = 329 }, "carrier only", "spent whole on the egg"},
		{"S6a", "SEQ not burned", func(c *summonCase) { laneOut(c, ctrl, one, seq, int64(990), gen0, int64(39)) }, "one counter burned", ""},
		{"S6b", "two SEQ burned", func(c *summonCase) { laneOut(c, ctrl, one, seq, int64(988), gen0, int64(39)) }, "one counter burned", ""},
		{"S6c", "GEN0 not burned", func(c *summonCase) { laneOut(c, ctrl, one, seq, int64(989), gen0, int64(40)) }, "one first-generation unit burned", ""},
		{"S6d", "HERO_CTRL moved off the lane to output 2", func(c *summonCase) {
			laneOut(c, seq, int64(989), gen0, int64(39))
			c.outs[2].Assets = w.assets(ctrl, one)
		}, "control stays", ""},
		{"S6d2", "HERO_CTRL burned", func(c *summonCase) { laneOut(c, seq, int64(989), gen0, int64(39)) }, "control kept", ""},
		{"S6e", "remaining SEQ sent to output 2", func(c *summonCase) {
			laneOut(c, ctrl, one, gen0, int64(39))
			c.outs[2].Assets = w.assets(seq, int64(989))
		}, "counter stays", ""},
		{"S6f", "remaining GEN0 sent to output 2", func(c *summonCase) {
			laneOut(c, ctrl, one, seq, int64(989))
			c.outs[2].Assets = w.assets(gen0, int64(39))
		}, "first-generation supply stays", ""},
		{"S7a", "lane output script changed", func(c *summonCase) { c.outs[1].Script = otherScript }, "lane continues", ""},
		{"S7b", "lane output value changed", func(c *summonCase) { c.outs[1].Value-- }, "lane continues", ""},
		{"S8a", "treasury program wrong", func(c *summonCase) { c.outs[2].Script = otherScript }, "price to the treasury", ""},
		{"S8b", "price - 1, offer funded to match", func(c *summonCase) {
			c.outs[2].Value, c.offerValue = w.price-1, c.offerValue-1
		}, "price to the treasury", ""},
		{"S8c", "price + 1, offer funded to match", func(c *summonCase) {
			c.outs[2].Value, c.offerValue = w.price+1, c.offerValue+1
		}, "price to the treasury", ""},
		{"S8d", "treasury at witness version 0", func(c *summonCase) {
			c.outs[2].Script = append([]byte{0x00, 0x20}, w.publisher.program...)
		}, "price to the treasury", ""},
		{"S9", "a fifth asset group (fresh issuance)", func(c *summonCase) { c.groups = asset.Packet{issue(2, 5)} }, "the lane's four assets only", ""},
		{"S10a", "breeds byte 6", func(c *summonCase) { c.states[0] = patch(c.states[0], 20, 6) }, "egg state", ""},
		{"S10b", "mode 2", func(c *summonCase) { c.states[0] = patch(c.states[0], 31, 2) }, "egg state", ""},
		{"S10c", "pinned round differs from the witness round", func(c *summonCase) {
			c.states[0] = patch(c.states[0], 32, le(c.round+1, 8)...)
		}, "egg state", ""},
		{"S10d", "xp non-zero", func(c *summonCase) { c.states[0] = patch(c.states[0], 8, 1) }, "egg state", ""},
		{"S10e", "packet 74 present", func(c *summonCase) { c.rolls = [][]byte{roll(c.serial, 0)} }, "no roll", ""},
		{"S10f", "genome non-zero", func(c *summonCase) { c.sheets[0] = patch(c.sheets[0], 72, 1) }, "egg sheet", ""},
		{"S11a/O6b", "three inputs", func(c *summonCase) {
			c.extra = []vmtest.Input{{Script: otherScript, Value: 1000}}
		}, "lane leads one offer", "follows a lane"},
		{"S11b/O6a", "the offer leads", func(c *summonCase) { c.offerFirst = true }, "lane leads one offer", "follows a lane"},
		{"S11c/O6c", "in a register proof", func(c *summonCase) { c.proof, c.message = true, register }, "lane leads one offer", "follows a lane"},
		{"S11d", "register message on an ordinary transaction", func(c *summonCase) { c.message = register }, "not in a proof", "not in a proof"},
		{"S14", "lane holds more SEQ than its supply", func(c *summonCase) {
			*c = w.summonFor(t, 3, 1000, 1001, 40)
		}, "counter within supply", ""},
		{"O2a", "sheet names another key with that key's card", func(c *summonCase) {
			c.witness["ownerKey"], c.witness["card"] = w.stranger.pub, w.card(t, w.stranger, w.buyer.program)
			c.sheets[0] = patch(c.sheets[0], 8, w.stranger.pub...)
		}, "the funder's offer runs summon", "owned by the funder"},
		{"O2b", "sheet names another program with its card", func(c *summonCase) {
			c.witness["ownerProgram"], c.witness["card"] = w.stranger.program, w.card(t, w.buyer, w.stranger.program)
			c.sheets[0] = patch(c.sheets[0], 40, w.stranger.program...)
		}, "the funder's offer runs summon", "owned by the funder"},
		{"O3", "offer holds a surplus paid to a fourth output", func(c *summonCase) {
			c.offerValue += 500
			c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 500})
		}, "", "spent whole on the egg"},
		{"O4", "HERO already among the inputs", func(c *summonCase) {
			c.offerAssets = w.heroCoin(5)
			c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 0, Assets: w.heroCoin(5)})
		}, "minted whole", "minted in this transaction"},
		{"O5", "egg holds serial - 1, the last unit elsewhere", func(c *summonCase) {
			c.outs[0].Assets = w.heroCoin(c.serial - 1)
			c.outs[2].Assets = w.heroCoin(1)
		}, "its serial and nothing else", "the egg holds it"},
		{"O7", "packet 72 holds two records", func(c *summonCase) { c.sheets = append(c.sheets, c.sheets[0]) }, "egg sheet", "one egg"},
	})
}

func TestSummonLaneEdges(t *testing.T) {
	w := load(t)
	w.runSummon(t, func() summonCase { return w.summonFor(t, 3, 1000, 1, 40) }, []summonRow{
		{"S12a", "the lane's last SEQ unit", nil, "", ""},
	})
	w.runSummon(t, func() summonCase { return w.summonFor(t, 3, 1000, 990, 1) }, []summonRow{
		{"S12b", "the lane's last GEN0 unit", nil, "", ""},
		{"S12c", "a lane with no GEN0", func(c *summonCase) {
			c.laneAssets = w.assets(w.ctrl, int64(1), w.seq, int64(990))
		}, "int gen0Now = tx.inputs[0].assets.lookup(gen0Asset);", ""},
		{"S12d", "an exhausted lane with no SEQ", func(c *summonCase) {
			c.laneAssets = w.assets(w.ctrl, int64(1), w.gen0, int64(1))
		}, "int seqNow = tx.inputs[0].assets.lookup(seqAsset);", ""},
	})
	w.runSummon(t, func() summonCase { return w.summonFor(t, 0, 1000, 1000, 40) }, []summonRow{
		{"S13a", "lane 0, nothing minted: serial 2^32", func(c *summonCase) {
			if c.serial != base {
				t.Fatalf("serial %d", c.serial)
			}
		}, "", ""},
		{"S13b", "the same transaction claiming 2^32 + 1", func(c *summonCase) {
			claimed := base + 1
			tree := w.heroTree(t, claimed)
			c.outs[0] = vmtest.Output{Script: tree.PkScript, Value: carrier, Assets: w.heroCoin(claimed)}
			c.witness["qPar"] = []byte{tree.Parity()}
			c.sheets = [][]byte{eggSheet(claimed, w.buyer.pub, w.buyer.program)}
			c.states = [][]byte{eggState(claimed, c.round)}
		}, "the address of this serial", ""},
	})
}

// signedCase is a spend of one input whose witness "sig" signs the Arkade sighash.
type signedCase struct {
	inst          *vmtest.Instance
	art           *vmtest.Artifact
	fn            string
	value         int64
	assets        []vmtest.Asset
	witness       map[string][]byte
	signer        *btcec.PrivateKey
	extra         []vmtest.Input
	outs          []vmtest.Output
	groups        asset.Packet
	proof         bool
	message       string
	clock, expiry int64
}

type signedRow struct {
	id, name string
	mutate   func(*signedCase)
	want     string
	vm       []string
}

func (w *world) runSigned(t *testing.T, start func() signedCase, rows []signedRow) {
	for _, r := range rows {
		t.Run(r.id+" "+r.name, func(t *testing.T) {
			c := start()
			c.witness = maps.Clone(c.witness)
			if r.mutate != nil {
				r.mutate(&c)
			}
			vin := 0
			if c.proof {
				vin = 1
			}
			build := func() *psbt.Packet {
				in := vmtest.Input{Instance: c.inst, Function: c.fn, Value: c.value, Assets: c.assets, Witness: c.art.Witness(t, c.fn, c.witness)}
				return vmtest.Tx{Proof: c.proof, Inputs: append([]vmtest.Input{in}, c.extra...), Outputs: c.outs, Groups: c.groups}.Build(t)
			}
			ptx := build()
			if c.signer != nil {
				c.witness["sig"] = vmtest.SignArkadeSighash(t, ptx, vin, c.signer)
				ptx = build()
			}
			w.check(t, r.id, ptx, c.clock, c.expiry, c.message, verdict{c.inst, c.fn, vin, r.want, r.vm})
		})
	}
}

func TestOfferCancel(t *testing.T) {
	w := load(t)
	w.runSigned(t, func() signedCase {
		return signedCase{
			inst: w.offer, art: w.offerArt, fn: "cancel", value: carrier + w.price,
			witness: map[string][]byte{"sig": {}}, signer: w.buyer.priv, clock: now,
			outs: []vmtest.Output{{Script: otherScript, Value: 7000}, {Script: p2tr(w.stranger.program), Value: 3330}},
		}
	}, []signedRow{
		{"C1", "owner's signature, arbitrary outputs", nil, "", nil},
		{"C2", "another key", func(c *signedCase) { c.signer = w.stranger.priv }, "owner", nil},
	})
}

func TestOfferWithoutLane(t *testing.T) {
	w := load(t)
	serial := base + 7
	build := func(proof bool) *psbt.Packet {
		offer := vmtest.Input{Instance: w.offer, Function: "summon", Value: carrier + w.price, Witness: w.offerArt.Witness(t, "summon", nil)}
		inputs := []vmtest.Input{offer}
		if !proof {
			inputs = []vmtest.Input{{Script: otherScript, Value: laneValue}, offer}
		}
		return vmtest.Tx{
			Proof: proof, Inputs: inputs,
			Outputs: []vmtest.Output{
				{Script: otherScript, Value: carrier, Assets: w.heroCoin(serial)},
				{Script: otherScript, Value: laneValue},
				{Script: otherScript, Value: w.price},
			},
			Packets: packets([][]byte{eggSheet(serial, w.buyer.pub, w.buyer.program)}, nil, nil),
		}.Build(t)
	}
	// A proof puts its message at input 0, so the offer alone sits where it expects to follow a lane.
	t.Run("O6d alone in a register proof", func(t *testing.T) {
		w.check(t, "O6d", build(true), now, now+3600, register, verdict{w.offer, "summon", 1, "not in a proof", nil})
	})
	// Minting HERO takes the control asset, which only a lane holds.
	t.Run("O8 behind any input, with its egg minted", func(t *testing.T) {
		w.check(t, "O8", build(false), now, now+86_016, "", verdict{w.offer, "summon", 1, "", nil})
	})
}

func (w *world) laneHoldings() []vmtest.Asset {
	return w.assets(w.ctrl, int64(1), w.seq, int64(990), w.gen0, int64(40))
}

func TestLaneRenew(t *testing.T) {
	w := load(t)
	lane := w.lane(t, 3, 1000)
	w.runSigned(t, func() signedCase {
		return signedCase{
			inst: lane, art: w.laneArt, fn: "renew", value: laneValue, assets: w.laneHoldings(),
			witness: map[string][]byte{"sig": {}}, signer: w.publisher.priv,
			proof: true, message: register, clock: now, expiry: now + 3600,
			outs: []vmtest.Output{{Script: lane.PkScript, Value: laneValue, Assets: w.laneHoldings()}},
		}
	}, []signedRow{
		{"L1", "publisher's signature in a register proof", nil, "", nil},
		{"L2", "another key", func(c *signedCase) { c.signer = w.stranger.priv }, "publisher", nil},
		{"L3", "outside a proof", func(c *signedCase) { c.proof, c.message = false, "" }, "requireRenewal();", nil},
		{"L4", "an asset dropped", func(c *signedCase) {
			c.outs[0].Assets = w.assets(w.ctrl, int64(1), w.seq, int64(990))
		}, "requireRenewal();", []string{"source assets"}},
		{"L5", "HERO minted to a hero address beside the lane", func(c *signedCase) {
			c.outs = append(c.outs, vmtest.Output{Script: w.heroTree(t, base+7).PkScript, Value: 0, Assets: w.heroCoin(base + 7)})
		}, "nothing made or destroyed", nil},
		{"L6", "a fresh issuance beside the lane", func(c *signedCase) {
			c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 0})
			c.groups = asset.Packet{issue(1, 5)}
		}, "nothing made or destroyed", nil},
		{"L7", "a counter unit moved onto the lane from a second coin", func(c *signedCase) {
			c.extra = []vmtest.Input{{Script: otherScript, Value: 1000, Assets: w.assets(w.seq, int64(1))}}
			c.outs[0].Assets = w.assets(w.ctrl, int64(1), w.seq, int64(991), w.gen0, int64(40))
		}, "requireRenewal();", nil},
		{"L8", "a second coin's counter unit burned", func(c *signedCase) {
			c.extra = []vmtest.Input{{Script: otherScript, Value: 1000, Assets: w.assets(w.seq, int64(1))}}
		}, "nothing made or destroyed", nil},
		{"L9", "five asset groups", func(c *signedCase) {
			c.extra = []vmtest.Input{{Script: otherScript, Value: 1000, Assets: w.bags(2)}}
			c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 1000, Assets: w.bags(2)})
		}, "at most four asset groups", nil},
		{"L1b", "a second coin's own asset carried beside the lane", func(c *signedCase) {
			c.extra = []vmtest.Input{{Script: otherScript, Value: 1000, Assets: w.bags(1)}}
			c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 1000, Assets: w.bags(1)})
		}, "", nil},
	})
}

func TestLanePending(t *testing.T) {
	w := load(t)
	lane := w.lane(t, 3, 1000)
	start := func() signedCase {
		return signedCase{
			inst: lane, art: w.laneArt, fn: "pending", value: laneValue, assets: w.laneHoldings(),
			proof: true, message: pending, clock: now,
			outs: []vmtest.Output{{Script: lane.PkScript, Value: laneValue, Assets: w.laneHoldings()}},
		}
	}
	w.runSigned(t, start, []signedRow{
		{"LP1", "get-pending-tx", nil, "", nil},
		{"LP2", "register", func(c *signedCase) { c.message = register }, "pending only", nil},
		{"LP3", "no proof", func(c *signedCase) { c.proof, c.message = false, "" }, "pending only", nil},
	})
}

func TestGenesisVaultBind(t *testing.T) {
	w := load(t)
	program := w.lane(t, 3, 1000).PkScript[2:]
	holdings := func() []vmtest.Asset { return w.assets(w.ctrl, int64(1), w.seq, int64(1000), w.gen0, int64(100)) }
	w.runSigned(t, func() signedCase {
		return signedCase{
			inst: w.vault, art: w.vaultArt, fn: "bind", value: laneValue, assets: holdings(),
			witness: map[string][]byte{"lane": program, "sig": {}}, signer: w.publisher.priv, clock: now,
			outs: []vmtest.Output{{Script: p2tr(program), Value: laneValue, Assets: holdings()}},
		}
	}, []signedRow{
		{"G1", "vault moves whole to the named lane", nil, "", nil},
		{"G2", "output 0 at another program than the witness names", func(c *signedCase) {
			c.outs[0].Script = p2tr(w.stranger.program)
		}, "to the lane", nil},
		{"G3", "value split", func(c *signedCase) {
			c.outs[0].Value--
			c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 1})
		}, "value and assets kept", []string{"source value"}},
		{"G4", "one asset left off output 0", func(c *signedCase) {
			c.outs[0].Assets = w.assets(w.ctrl, int64(1), w.seq, int64(1000))
			c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 0, Assets: w.assets(w.gen0, int64(100))})
		}, "value and assets kept", []string{"source assets"}},
		{"G5", "HERO reissued beside the vault's control asset", func(c *signedCase) {
			hero := w.hero
			c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 0})
			c.groups = asset.Packet{{AssetId: &hero, Outputs: []asset.AssetOutput{{Type: asset.AssetOutputTypeLocal, Vout: 1, Amount: 5}}}}
		}, "the vault's own assets only", nil},
		{"G6", "a fresh issuance", func(c *signedCase) {
			c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 0})
			c.groups = asset.Packet{issue(1, 5)}
		}, "the vault's own assets only", nil},
		{"G7", "another key's signature", func(c *signedCase) { c.signer = w.stranger.priv }, "publisher", nil},
		{"G8", "two inputs", func(c *signedCase) { c.extra = []vmtest.Input{{Script: otherScript, Value: 1000}} }, "vault only", nil},
		{"G9", "in a register proof", func(c *signedCase) { c.proof, c.message = true, register }, "vault only", nil},
		{"G9b", "register message on an ordinary transaction", func(c *signedCase) { c.message = register }, "not in a proof", nil},
		{"G10", "output 0 at witness version 0", func(c *signedCase) {
			c.outs[0].Script = append([]byte{0x00, 0x20}, program...)
		}, "taproot", nil},
		{"G11", "a vault asset raised on another output", func(c *signedCase) {
			c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 0, Assets: w.assets(w.seq, int64(5))})
		}, "nothing made or destroyed", nil},
		{"G1b", "a vault holding a fourth asset, which its lane could never summon with", func(c *signedCase) {
			c.assets = append(holdings(), w.bags(1)...)
			c.outs[0].Assets = c.assets
		}, "the vault's own assets only", nil},
	})
}
