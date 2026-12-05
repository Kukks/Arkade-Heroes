package vm

import (
	"crypto/sha256"
	"fmt"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/arkade-os/arkd/pkg/ark-lib/asset"
	"github.com/btcsuite/btcd/chainhash/v2"
)

const forgeFloor = 3600

var forgePrices = []int64{3, 6, 4, 9}

// forgeCase is a Forge coin running forge beside the buyer's coins; twin adds a second Forge coin running forge last.
type forgeCase struct {
	kind, value         int64
	forge               []vmtest.Asset
	buyers              []vmtest.Input
	outs                []vmtest.Output
	groups              asset.Packet
	behind, proof, twin bool
	message             string
	clock, expiry       int64
}

type forgeRow struct {
	id, name string
	mutate   func(*forgeCase)
	want     string
}

type forgeSuite struct {
	w                   *world
	art                 *vmtest.Artifact
	inst                *vmtest.Instance
	trophy, ctrl, other asset.AssetId
	ran, total          int
}

func loadForge(t *testing.T) *forgeSuite {
	w := load(t)
	id := func(label string) asset.AssetId { return asset.AssetId{Txid: chainhash.Hash(sha256.Sum256([]byte(label)))} }
	s := &forgeSuite{w: w, trophy: id("vm-table/trophy"), ctrl: id("vm-table/gear"), other: id("vm-table/other-gear")}
	s.art = vmtest.Compile(t, "../../contracts/modules/forge.ark")
	values := map[string][]byte{"publisher": w.publisher.pub}
	vmtest.PutAssetID(t, values, "trophy", s.trophy)
	for i, price := range forgePrices {
		values[fmt.Sprintf("prices.%d", i)] = vmtest.ScriptInt(t, price)
	}
	s.inst = vmtest.Tree(t, s.art, values, w.server, w.emu.PubKey())
	return s
}

func kindOf(ctrl asset.AssetId, kind int64) asset.AssetId {
	return asset.AssetId{Txid: ctrl.Txid, Index: uint16(kind)}
}

// start forges one item of kind from a buyer coin holding trophy TROPHY, the change beside the item.
func (s *forgeSuite) start(kind, trophy int64) forgeCase {
	w, buyer := s.w, p2tr(s.w.buyer.program)
	return forgeCase{
		kind: kind, value: carrier, forge: w.assets(s.ctrl, int64(1)),
		buyers: []vmtest.Input{{Script: buyer, Value: carrier, Assets: w.assets(s.trophy, trophy)}},
		outs: []vmtest.Output{
			{Script: s.inst.PkScript, Value: carrier, Assets: w.assets(s.ctrl, int64(1))},
			{Script: buyer, Value: carrier, Assets: w.assets(kindOf(s.ctrl, kind), int64(1), s.trophy, trophy-forgePrices[kind-1])},
		},
		clock: now, expiry: now + 86_400,
	}
}

func (s *forgeSuite) run(t *testing.T, start func() forgeCase, rows ...forgeRow) {
	for _, r := range rows {
		s.total++
		t.Run(r.id+" "+r.name, func(t *testing.T) {
			s.ran++
			c := start()
			if r.mutate != nil {
				r.mutate(&c)
			}
			forge := func() vmtest.Input {
				return vmtest.Input{Instance: s.inst, Function: "forge", Value: c.value, Assets: c.forge,
					Witness: s.art.Witness(t, "forge", map[string][]byte{"kind": vmtest.ScriptInt(t, c.kind)})}
			}
			inputs, vin := append([]vmtest.Input{forge()}, c.buyers...), 0
			if c.behind {
				inputs, vin = append([]vmtest.Input{c.buyers[0], forge()}, c.buyers[1:]...), 1
			}
			if c.twin {
				inputs = append(inputs, forge())
			}
			offset := 0
			if c.proof {
				offset = 1
			}
			ptx := vmtest.Tx{Proof: c.proof, Inputs: inputs, Outputs: c.outs, Groups: c.groups}.Build(t)
			verdicts := []verdict{{s.inst, "forge", vin + offset, r.want, nil}}
			if c.twin {
				verdicts = append(verdicts, verdict{s.inst, "forge", len(inputs) - 1 + offset, "forge leads up to seven coins", nil})
			}
			s.w.check(t, r.id, ptx, c.clock, c.expiry, c.message, verdicts...)
		})
	}
}

func (s *forgeSuite) signed(t *testing.T, start func() signedCase, rows ...signedRow) {
	for i := range rows {
		mutate := rows[i].mutate
		rows[i].mutate = func(c *signedCase) {
			s.ran++
			if mutate != nil {
				mutate(c)
			}
		}
	}
	s.total += len(rows)
	s.w.runSigned(t, start, rows)
}

func TestForge(t *testing.T) {
	s := loadForge(t)
	w := s.w
	for _, fn := range []string{"forge", "renew", "pending"} {
		t.Logf("SIZE Forge.%s %d bytes", fn, len(s.inst.Scripts[fn]))
	}
	one, buyer, blade := int64(1), p2tr(w.buyer.program), kindOf(s.ctrl, 1)
	coin := func(pairs ...any) vmtest.Input { return vmtest.Input{Script: buyer, Value: carrier, Assets: w.assets(pairs...)} }
	blank := func(n int) []vmtest.Input {
		out := make([]vmtest.Input, n)
		for i := range out {
			out[i] = coin()
		}
		return out
	}
	item := func(c *forgeCase, pairs ...any) { c.outs[1].Assets = w.assets(pairs...) }

	for kind := int64(1); kind <= 4; kind++ {
		price := forgePrices[kind-1]
		paid := func(burned int64) func(*forgeCase) {
			return func(c *forgeCase) { item(c, kindOf(s.ctrl, kind), one, s.trophy, 10-burned) }
		}
		s.run(t, func() forgeCase { return s.start(kind, 10) },
			forgeRow{fmt.Sprintf("F1.%d", kind), fmt.Sprintf("kind %d for its price, %d TROPHY", kind, price), nil, ""},
			forgeRow{fmt.Sprintf("F2.%d", kind), "price - 1 burned", paid(price - 1), "price burned"},
			forgeRow{fmt.Sprintf("F3.%d", kind), "price + 1 burned", paid(price + 1), "price burned"},
		)
	}

	s.run(t, func() forgeCase { return s.start(1, 5) },
		forgeRow{"F4", "the buyer's whole TROPHY coin is the price", func(c *forgeCase) {
			c.buyers[0].Assets = w.assets(s.trophy, int64(3))
			item(c, blade, one)
		}, ""},
		forgeRow{"F5", "the price gathered from three coins, the change on a third output", func(c *forgeCase) {
			c.buyers = []vmtest.Input{coin(s.trophy, one), coin(s.trophy, one), coin(s.trophy, int64(3))}
			item(c, blade, one)
			c.outs = append(c.outs, vmtest.Output{Script: buyer, Value: 2 * carrier, Assets: w.assets(s.trophy, int64(2))})
		}, ""},
		forgeRow{"F6", "seven buyer coins", func(c *forgeCase) { c.buyers = append(c.buyers, blank(6)...) }, ""},
		forgeRow{"F7", "the buyer already holds that kind", func(c *forgeCase) {
			c.buyers[0].Assets = w.assets(s.trophy, int64(5), blade, int64(2))
			item(c, blade, int64(3), s.trophy, int64(2))
		}, ""},
		forgeRow{"F8", "eight asset groups, five of the buyer's carried through", func(c *forgeCase) {
			c.buyers[0].Assets = append(c.buyers[0].Assets, w.bags(5)...)
			c.outs[1].Assets = append(c.outs[1].Assets, w.bags(5)...)
		}, ""},
		forgeRow{"F9", "the Forge continues with more sats", func(c *forgeCase) { c.outs[0].Value += 1000 }, ""},
		forgeRow{"F10", "a second before the floor", func(c *forgeCase) { c.clock = c.expiry - forgeFloor - 1 }, ""},
		forgeRow{"F11", "TROPHY kept on the item's output, none burned", func(c *forgeCase) {
			item(c, blade, one, s.trophy, int64(5))
		}, "price burned"},
		forgeRow{"F12", "no TROPHY in the transaction", func(c *forgeCase) {
			c.buyers[0].Assets = nil
			item(c, blade, one)
		}, "price burned"},
		forgeRow{"F13", "a Lucky Charm for the blade's price", func(c *forgeCase) {
			c.kind = 4
			item(c, kindOf(s.ctrl, 4), one, s.trophy, int64(2))
		}, "price burned"},
		forgeRow{"F14", "two kinds at once", func(c *forgeCase) {
			item(c, blade, one, kindOf(s.ctrl, 2), one, s.trophy, int64(2))
		}, "nothing else made or destroyed"},
		forgeRow{"F15", "two units of the kind", func(c *forgeCase) { item(c, blade, int64(2), s.trophy, int64(2)) }, "one item forged"},
		forgeRow{"F16", "no item", func(c *forgeCase) { item(c, s.trophy, int64(2)) }, "one item forged"},
		forgeRow{"F17", "the witness names Oak Ward and burns its price for a blade", func(c *forgeCase) {
			c.kind, c.buyers[0].Assets = 2, w.assets(s.trophy, int64(8))
			item(c, blade, one, s.trophy, int64(2))
		}, "one item forged"},
		forgeRow{"F18", "kind 1 of another catalog", func(c *forgeCase) {
			item(c, kindOf(s.other, 1), one, s.trophy, int64(2))
		}, "one item forged"},
		forgeRow{"F19", "kind 0", func(c *forgeCase) { c.kind = 0 }, "a kind of the catalog"},
		forgeRow{"F20", "kind 5", func(c *forgeCase) { c.kind = 5 }, "a kind of the catalog"},
		forgeRow{"F21", "GEAR_CTRL leaves the Forge with the item", func(c *forgeCase) {
			c.outs[0].Assets = nil
			item(c, s.ctrl, one, blade, one, s.trophy, int64(2))
		}, "control stays"},
		forgeRow{"F22", "GEAR_CTRL burned", func(c *forgeCase) { c.outs[0].Assets = nil }, "control stays"},
		forgeRow{"F23", "a second GEAR_CTRL unit minted onto the Forge", func(c *forgeCase) {
			c.outs[0].Assets = w.assets(s.ctrl, int64(2))
		}, "control stays"},
		forgeRow{"F24", "the TROPHY change parked on the Forge", func(c *forgeCase) {
			c.outs[0].Assets = w.assets(s.ctrl, one, s.trophy, int64(2))
			item(c, blade, one)
		}, "control stays"},
		forgeRow{"F25", "the Forge continues at another script", func(c *forgeCase) { c.outs[0].Script = otherScript }, "forge continues"},
		forgeRow{"F26", "the Forge one sat lighter", func(c *forgeCase) { c.outs[0].Value-- }, "forge continues"},
		forgeRow{"F27", "the item at output 0, the Forge at output 1", func(c *forgeCase) {
			c.outs[0], c.outs[1] = c.outs[1], c.outs[0]
		}, "forge continues"},
		forgeRow{"F28", "another of the buyer's assets burned", func(c *forgeCase) {
			c.buyers[0].Assets = append(c.buyers[0].Assets, w.bags(1)...)
		}, "nothing else made or destroyed"},
		forgeRow{"F29", "a fresh issuance on the item's output", func(c *forgeCase) {
			c.groups = asset.Packet{issue(1, 5)}
		}, "nothing else made or destroyed"},
		forgeRow{"F30", "nine asset groups", func(c *forgeCase) {
			c.buyers[0].Assets = append(c.buyers[0].Assets, w.bags(6)...)
			c.outs[1].Assets = append(c.outs[1].Assets, w.bags(6)...)
		}, "at most eight asset groups"},
		forgeRow{"F31", "two GEAR_CTRL units on the Forge coin", func(c *forgeCase) {
			c.forge, c.outs[0].Assets = w.assets(s.ctrl, int64(2)), w.assets(s.ctrl, int64(2))
		}, "one control unit"},
		forgeRow{"F32", "a coin at the Forge script holding a blade, not the control", func(c *forgeCase) {
			c.forge, c.outs[0].Assets = w.assets(blade, one), w.assets(blade, one)
		}, "one control unit"},
		forgeRow{"F33", "the Forge coin holding TROPHY beside its control", func(c *forgeCase) {
			c.forge, c.outs[0].Assets = w.assets(s.ctrl, one, s.trophy, int64(4)), w.assets(s.ctrl, one, s.trophy, int64(4))
		}, "one control unit"},
		forgeRow{"F34", "a coin at the Forge script holding no asset", func(c *forgeCase) {
			c.forge, c.outs[0].Assets = nil, nil
		}, "let ctrl = tx.inputs[0].assets[0];"},
		forgeRow{"F35", "a buyer coin leads, the Forge at input 1", func(c *forgeCase) { c.behind = true }, "forge leads up to seven coins"},
		forgeRow{"F36", "the Forge alone", func(c *forgeCase) { c.buyers = nil }, "forge leads up to seven coins"},
		forgeRow{"F37", "eight buyer coins", func(c *forgeCase) { c.buyers = append(c.buyers, blank(7)...) }, "forge leads up to seven coins"},
		forgeRow{"F38", "a second Forge coin running forge at input 2", func(c *forgeCase) { c.twin = true }, "one forge"},
		forgeRow{"F39", "in a register proof", func(c *forgeCase) { c.proof, c.message = true, register }, "forge leads up to seven coins"},
		forgeRow{"F40", "register message on an ordinary transaction", func(c *forgeCase) { c.message = register }, "not in a proof"},
		forgeRow{"F41", "at the floor, an hour before expiry", func(c *forgeCase) { c.clock = c.expiry - forgeFloor }, "forge too near expiry"},
		forgeRow{"F42", "the Forge's output alone", func(c *forgeCase) { c.outs = c.outs[:1] }, "forge, item and change"},
		forgeRow{"F43", "four outputs before the extension", func(c *forgeCase) {
			c.outs = append(c.outs, vmtest.Output{Script: buyer, Value: carrier}, vmtest.Output{Script: buyer, Value: carrier})
		}, "forge, item and change"},
	)

	holding := func() []vmtest.Asset { return w.assets(s.ctrl, one) }
	s.signed(t, func() signedCase {
		return signedCase{
			inst: s.inst, art: s.art, fn: "renew", value: carrier, assets: holding(),
			witness: map[string][]byte{"sig": {}}, signer: w.publisher.priv,
			proof: true, message: register, clock: now, expiry: now + 3600,
			outs: []vmtest.Output{{Script: s.inst.PkScript, Value: carrier, Assets: holding()}},
		}
	},
		signedRow{"R1", "publisher's signature in a register proof", nil, "", nil},
		signedRow{"R2", "another key", func(c *signedCase) { c.signer = w.stranger.priv }, "publisher", nil},
		signedRow{"R3", "outside a proof", func(c *signedCase) { c.proof, c.message = false, "" }, "requireRenewal();", nil},
		signedRow{"R4", "a day and a second before expiry", func(c *signedCase) { c.clock = c.expiry - 86_401 }, "requireRenewal();", nil},
		signedRow{"R5", "the control unit dropped", func(c *signedCase) { c.outs[0].Assets = nil }, "requireRenewal();", []string{"source assets"}},
		signedRow{"R6", "an item minted beside the Forge", func(c *signedCase) {
			c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 0, Assets: w.assets(blade, one)})
		}, "nothing made or destroyed", nil},
		signedRow{"R7", "a fresh issuance beside the Forge", func(c *signedCase) {
			c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 0})
			c.groups = asset.Packet{issue(1, 5)}
		}, "nothing made or destroyed", nil},
		signedRow{"R8", "five asset groups", func(c *signedCase) {
			c.extra = []vmtest.Input{{Script: otherScript, Value: 1000, Assets: w.bags(4)}}
			c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 1000, Assets: w.bags(4)})
		}, "at most four asset groups", nil},
	)
	s.signed(t, func() signedCase {
		return signedCase{
			inst: s.inst, art: s.art, fn: "pending", value: carrier, assets: holding(), proof: true, message: pending, clock: now,
			outs: []vmtest.Output{{Script: s.inst.PkScript, Value: carrier, Assets: holding()}},
		}
	},
		signedRow{"P1", "get-pending-tx", nil, "", nil},
		signedRow{"P2", "register", func(c *signedCase) { c.message = register }, "pending only", nil},
		signedRow{"P3", "no proof", func(c *signedCase) { c.proof, c.message = false, "" }, "pending only", nil},
	)

	t.Run("every require refuses in some row", func(t *testing.T) {
		if s.ran < s.total {
			t.Skipf("%d of %d rows ran", s.ran, s.total)
		}
		for _, fn := range s.art.Functions {
			refused := map[string]bool{}
			for _, site := range s.art.Statements(fn.Name) {
				refused[site.Message] = refused[site.Message] || fired[fmt.Sprintf("Forge.%s#%d", fn.Name, site.Index)]
			}
			for message, ok := range refused {
				if message != "" && !ok {
					t.Errorf("no row refuses Forge.%s at %q", fn.Name, message)
				}
			}
		}
	})
}
