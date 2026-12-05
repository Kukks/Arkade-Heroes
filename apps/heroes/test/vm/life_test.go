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

// floors reads LANE_FLOOR, OFFER_FLOOR and FUND_FLOOR as the world layer exports them.
func floors(t *testing.T) (lane, offer, fund int64) {
	raw, err := os.ReadFile("testdata/kernel.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Summon struct{ LaneFloor, OfferFloor, FundFloor int64 }
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	if f.Summon.LaneFloor == 0 || f.Summon.OfferFloor == 0 || f.Summon.FundFloor == 0 {
		t.Fatal("fixture lists no floors")
	}
	return f.Summon.LaneFloor, f.Summon.OfferFloor, f.Summon.FundFloor
}

func (w *world) summonBeside(t *testing.T, c summonCase, second vmtest.Input) *psbt.Packet {
	lane := vmtest.Input{Instance: c.lane, Function: "summon", Value: laneValue, Assets: c.laneAssets, Witness: w.laneArt.Witness(t, "summon", c.witness)}
	return vmtest.Tx{Inputs: []vmtest.Input{lane, second}, Outputs: c.outs, Packets: packets(c.sheets, c.states, c.rolls)}.Build(t)
}

func TestLifeFloors(t *testing.T) {
	w := load(t)
	laneFloor, offerFloor, _ := floors(t)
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

func TestFundLife(t *testing.T) {
	w, b := loadBag(t)
	_, p := loadPurse(t)
	_, _, fundFloor := floors(t)
	deposit, _ := w.depositStart(t, p)
	stash, _ := w.stashStart(t, b)
	for _, r := range []struct {
		id, name string
		start    func() heroCase
		left     int64
		want     string
	}{
		{"FL1", "a deposit whose Fund coin expires a second after the clock, into a hero with a day left", deposit, 1, "fund too near expiry"},
		{"FL2", "a stash whose Fund coin expires a second after the clock, into a hero with a day left", stash, 1, "fund too near expiry"},
		{"FL3", "a deposit whose Fund coin expires FUND_FLOOR after the clock", deposit, fundFloor, "fund too near expiry"},
		{"FL4", "a deposit whose Fund coin expires a second later", deposit, fundFloor + 1, ""},
		{"FL5", "a stash whose Fund coin expires a second later", stash, fundFloor + 1, ""},
	} {
		t.Run(r.id+" "+r.name, func(t *testing.T) {
			c := r.start()
			ptx, vin := w.buildHero(t, c)
			w.check(t, r.id, ptx, c.clock, c.clock+healthy, c.message, verdict{w.heroTree(t, c.tree), c.fn, vin, "", nil})
			w.check(t, r.id, ptx, c.clock, c.clock+r.left, c.message, verdict{c.extra[0].Instance, "deposit", vin + 1, r.want, nil})
		})
	}
}

func TestBreedingParentLife(t *testing.T) {
	w := load(t)
	for _, r := range []struct {
		id, name          string
		damLeft, sireLeft int64
		dam, sire         string
	}{
		{"LF1", "the dam's coin one second from expiry, lane and sire healthy", 1, healthy, "renewal not due", ""},
		{"LF2", "the sire's coin one second from expiry, lane and dam healthy", healthy, 1, "", "renewal not due"},
		{"LF3", "the dam's coin expiring as its renewal window opens", heroRenewWindow, healthy, "renewal not due", ""},
		{"LF4", "the sire's coin expiring as its renewal window opens", healthy, heroRenewWindow, "", "renewal not due"},
		{"LF5", "both coins a second before their renewal window", heroRenewWindow + 1, heroRenewWindow + 1, "", ""},
	} {
		t.Run(r.id+" "+r.name, func(t *testing.T) {
			c := w.breeding(t, "stud")
			ptx, vins := w.buildBreeding(t, c)
			w.check(t, r.id, ptx, c.clock, c.clock+r.damLeft, c.message, verdict{c.in[0].Instance, "breed", vins[0], r.dam, nil})
			w.check(t, r.id, ptx, c.clock, c.clock+r.sireLeft, c.message, verdict{c.in[1].Instance, "mate", vins[1], r.sire, nil})
			w.check(t, r.id, ptx, c.clock, c.clock+healthy, c.message, verdict{c.in[2].Instance, "spawn", vins[2], "", nil})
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
