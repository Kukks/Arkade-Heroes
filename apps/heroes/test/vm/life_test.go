package vm

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/btcsuite/btcd/psbt/v2"
)

const (
	pin     = "the funder's offer runs summon"
	healthy = 86_016
)

// floors reads LANE_FLOOR and OFFER_FLOOR as the world layer exports them.
func floors(t *testing.T) (lane, offer int64) {
	raw, err := os.ReadFile("testdata/kernel.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Summon struct{ LaneFloor, OfferFloor int64 }
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	if f.Summon.LaneFloor == 0 || f.Summon.OfferFloor == 0 {
		t.Fatal("fixture lists no floors")
	}
	return f.Summon.LaneFloor, f.Summon.OfferFloor
}

func (w *world) summonBeside(t *testing.T, c summonCase, second vmtest.Input) *psbt.Packet {
	lane := vmtest.Input{Instance: c.lane, Function: "summon", Value: laneValue, Assets: c.laneAssets, Witness: w.laneArt.Witness(t, "summon", c.witness)}
	return vmtest.Tx{Inputs: []vmtest.Input{lane, second}, Outputs: c.outs, Packets: packets(c.sheets, c.states, c.rolls)}.Build(t)
}

func TestLifeFloors(t *testing.T) {
	w := load(t)
	laneFloor, offerFloor := floors(t)
	for _, r := range []struct {
		id, name            string
		laneLeft, offerLeft int64
		lane, offer         string
	}{
		{"F1", "offer expiring OFFER_FLOOR after the clock", healthy, offerFloor, "", "offer too near expiry"},
		{"F2", "offer expiring a second later", healthy, offerFloor + 1, "", ""},
		{"F3", "lane expiring LANE_FLOOR after the clock, in summon", laneFloor, healthy, "lane too near expiry", ""},
		{"F4", "lane expiring a second later, in summon", laneFloor + 1, healthy, "", ""},
	} {
		t.Run(r.id+" "+r.name, func(t *testing.T) {
			c := w.fixtureSummon(t)
			ptx, laneVin, offerVin := w.buildSummon(t, c)
			w.check(t, r.id, ptx, c.clock, c.clock+r.laneLeft, c.message, verdict{c.lane, "summon", laneVin, r.lane, nil})
			w.check(t, r.id, ptx, c.clock, c.clock+r.offerLeft, c.message, verdict{w.offer, "summon", offerVin, r.offer, nil})
		})
	}
	for _, r := range []struct {
		id, name string
		left     int64
		want     string
	}{
		{"F5", "lane expiring LANE_FLOOR after the clock, in spawn", laneFloor, "lane too near expiry"},
		{"F6", "lane expiring a second later, in spawn", laneFloor + 1, ""},
	} {
		t.Run(r.id+" "+r.name, func(t *testing.T) {
			c := w.breeding(t, "stud")
			ptx, vins := w.buildBreeding(t, c)
			w.check(t, r.id, ptx, c.clock, c.clock+r.left, c.message, verdict{c.in[2].Instance, "spawn", vins[2], r.want, nil})
		})
	}
}

func TestLanePinsOffer(t *testing.T) {
	w := load(t)
	other := w.offerFor(t, w.stranger.pub, w.stranger.program)
	offer := func(inst *vmtest.Instance, fn string, witness map[string][]byte, value int64) vmtest.Input {
		return vmtest.Input{Instance: inst, Function: fn, Value: value, Witness: w.offerArt.Witness(t, fn, witness)}
	}
	t.Run("P1 input 1 a plain key-path coin of the offer's value", func(t *testing.T) {
		c := w.fixtureSummon(t)
		ptx := w.summonBeside(t, c, vmtest.Input{Script: p2tr(w.buyer.program), Value: c.offerValue})
		w.check(t, "P1", ptx, c.clock, c.clock+healthy, "", verdict{c.lane, "summon", 0, pin, nil})
	})
	t.Run("P2 input 1 the funder's own offer spent through cancel", func(t *testing.T) {
		c := w.fixtureSummon(t)
		cancel := func(sig []byte) vmtest.Input {
			return offer(w.offer, "cancel", map[string][]byte{"sig": sig}, c.offerValue)
		}
		ptx := w.summonBeside(t, c, cancel([]byte{}))
		ptx = w.summonBeside(t, c, cancel(vmtest.SignArkadeSighash(t, ptx, 1, w.buyer.priv)))
		w.check(t, "P2", ptx, c.clock, c.clock+healthy, "", verdict{c.lane, "summon", 0, pin, nil}, verdict{w.offer, "cancel", 1, "", nil})
	})
	t.Run("P3 input 1 another funder's offer", func(t *testing.T) {
		c := w.fixtureSummon(t)
		ptx := w.summonBeside(t, c, offer(other, "summon", nil, c.offerValue))
		w.check(t, "P3", ptx, c.clock, c.clock+healthy, "", verdict{c.lane, "summon", 0, pin, nil}, verdict{other, "summon", 1, "owned by the funder", nil})
	})
	t.Run("P4 another funder's own summon", func(t *testing.T) {
		c := w.fixtureSummon(t)
		c.witness["ownerKey"], c.witness["ownerProgram"], c.witness["card"] = w.stranger.pub, w.stranger.program, w.card(t, w.stranger, w.stranger.program)
		c.sheets[0] = eggSheet(c.serial, w.stranger.pub, w.stranger.program)
		ptx := w.summonBeside(t, c, offer(other, "summon", nil, c.offerValue))
		w.check(t, "P4", ptx, c.clock, c.clock+healthy, "", verdict{c.lane, "summon", 0, "", nil}, verdict{other, "summon", 1, "", nil})
	})
}
