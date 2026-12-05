package vm

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"math/big"
	"os"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/arkade-os/arkd/pkg/ark-lib/asset"
	"github.com/btcsuite/btcd/chainhash/v2"
	"github.com/btcsuite/btcd/psbt/v2"
)

const (
	stockValue  = 3000
	stockTrophy = 200
	stockWindow = heroRenewWindow + 2*3600
)

type wildsHunt struct {
	Element, Depth, Reward                     int64
	Won                                        bool
	Idle, State, Cleared, Entry, Outcome, Seed string
}

type wildsFixture struct {
	Serial               string
	Value, Start, Length int64
	Round                int64
	Signatures           map[string]string
	Sheet                string
	Won, Lost, Bell      wildsHunt
}

// huntCase is a stock coin at input 0 running hunt and a hero at input 1 running obey.
type huntCase struct {
	sig                         []byte
	slot                        int64
	sheet, state, entry         []byte
	heroAssets                  []vmtest.Asset
	value                       int64
	stock                       []vmtest.Asset
	swap, proof                 bool
	message                     string
	extra                       []vmtest.Input
	outs                        []vmtest.Output
	outSheet, outState, outRoll []byte
	groups                      asset.Packet
	clock, expiry               int64
}

type huntRow struct {
	id, name string
	mutate   func(*huntCase)
	want     string
}

type wildsSuite struct {
	w       *world
	f       wildsFixture
	art     *vmtest.Artifact
	inst    *vmtest.Instance
	trophy  asset.AssetId
	serial  int64
	program []byte
}

func loadWilds(t *testing.T) *wildsSuite {
	w := load(t)
	raw, err := os.ReadFile("testdata/wilds.json")
	if err != nil {
		t.Fatal(err)
	}
	s := &wildsSuite{w: w, trophy: asset.AssetId{Txid: chainhash.Hash(sha256.Sum256([]byte("vm-table/trophy")))}}
	if err := json.Unmarshal(raw, &s.f); err != nil {
		t.Fatal(err)
	}
	if s.f.Value != heroValue || s.f.Round != w.f.Beacon.Round {
		t.Fatal("wilds fixture disagrees with the Go harness")
	}
	s.serial = num(t, s.f.Serial)
	s.art = vmtest.Compile(t, "../../contracts/modules/wilds.ark")
	values := map[string][]byte{
		"beaconGenesis": vmtest.ScriptInt(t, w.f.Beacon.Genesis), "beaconPeriod": vmtest.ScriptInt(t, w.f.Beacon.Period),
		"renewWindow": vmtest.ScriptInt(t, heroRenewWindow), "stockWindow": vmtest.ScriptInt(t, stockWindow), "publisher": w.publisher.pub,
	}
	vmtest.PutAssetID(t, values, "heroAsset", w.hero)
	vmtest.PutAssetID(t, values, "trophy", s.trophy)
	for _, coord := range []string{"xC1", "xC0", "yC1", "yC0"} {
		n, ok := new(big.Int).SetString(w.f.Beacon.PK[coord], 10)
		if !ok {
			t.Fatalf("beacon pk %s", coord)
		}
		values["beacon."+coord] = vmtest.ScriptBigInt(t, n)
	}
	s.inst = vmtest.Tree(t, s.art, values, w.server, w.emu.PubKey())
	s.program = s.inst.PkScript[2:]
	return s
}

func (s *wildsSuite) trophies(n int64, extra ...vmtest.Asset) []vmtest.Asset {
	return append(s.w.assets(s.trophy, n), extra...)
}

func (s *wildsSuite) start(t *testing.T, h wildsHunt) huntCase {
	sheet := unhex(t, s.f.Sheet)
	won := int64(0)
	if h.Won {
		won = 1
	}
	outs := []vmtest.Output{
		{Script: s.inst.PkScript, Value: stockValue - won*carrier, Assets: s.trophies(stockTrophy - h.Reward)},
		s.w.heroOutput(t, s.serial, heroValue),
	}
	if h.Won {
		outs = append(outs, vmtest.Output{Script: p2tr(sheet[40:72]), Value: carrier, Assets: s.trophies(h.Reward)})
	}
	deadline := s.f.Start + s.f.Length
	return huntCase{
		sig: unhex(t, s.f.Signatures["hunt"]), sheet: sheet, state: patch(unhex(t, h.State), 40, s.program...), entry: unhex(t, h.Entry),
		heroAssets: s.w.heroCoin(s.serial), value: stockValue, stock: s.trophies(stockTrophy), outs: outs,
		outSheet: sheet, outState: unhex(t, h.Cleared), outRoll: unhex(t, h.Outcome),
		clock: s.f.Start + 60, expiry: deadline + heroRenewWindow,
	}
}

func (s *wildsSuite) build(t *testing.T, c huntCase) (*psbt.Packet, int, int) {
	stock := vmtest.Input{
		Instance: s.inst, Function: "hunt", Value: c.value, Assets: c.stock,
		Witness: s.art.Witness(t, "hunt", map[string][]byte{"slot": vmtest.ScriptInt(t, c.slot), "sig": c.sig}),
	}
	hero := vmtest.Input{
		Instance: s.w.heroTree(t, s.serial), Function: "obey", Value: heroValue, Assets: c.heroAssets,
		Packets: packets([][]byte{c.sheet}, [][]byte{c.state}, [][]byte{c.entry}),
		Witness: s.w.heroArt.Witness(t, "obey", map[string][]byte{
			"partnerIndex": vmtest.ScriptInt(t, 0), "slot": vmtest.ScriptInt(t, c.slot), "partnerSlot": vmtest.ScriptInt(t, 0),
		}),
	}
	inputs, stockVin, heroVin := []vmtest.Input{stock, hero}, 0, 1
	if c.swap {
		inputs, stockVin, heroVin = []vmtest.Input{hero, stock}, 1, 0
	}
	if c.proof {
		stockVin, heroVin = stockVin+1, heroVin+1
	}
	return vmtest.Tx{
		Proof: c.proof, Inputs: append(inputs, c.extra...), Outputs: c.outs, Groups: c.groups,
		Packets: packets([][]byte{c.outSheet}, [][]byte{c.outState}, [][]byte{c.outRoll}),
	}.Build(t), stockVin, heroVin
}

func (s *wildsSuite) run(t *testing.T, start func() huntCase, rows []huntRow) {
	for _, r := range rows {
		t.Run(r.id+" "+r.name, func(t *testing.T) {
			c := start()
			if r.mutate != nil {
				r.mutate(&c)
			}
			ptx, stockVin, heroVin := s.build(t, c)
			verdicts := []verdict{{s.inst, "hunt", stockVin, r.want, nil}}
			if r.want == "" {
				verdicts = append(verdicts, verdict{s.w.heroTree(t, s.serial), "obey", heroVin, "", nil})
			}
			s.w.check(t, r.id, ptx, c.clock, c.expiry, c.message, verdicts...)
		})
	}
}

func TestWildsHunt(t *testing.T) {
	s := loadWilds(t)
	w := s.w
	for _, fn := range []string{"hunt", "renew", "pending"} {
		t.Logf("SIZE Wilds.%s %d bytes", fn, len(s.inst.Scripts[fn]))
	}
	sig := func(name string) func(*huntCase) {
		return func(c *huntCase) { c.sig = unhex(t, s.f.Signatures[name]) }
	}
	entry := func(offset int, value byte) func(*huntCase) {
		return func(c *huntCase) { c.entry = patch(c.entry, offset, value) }
	}
	state := func(offset int, value ...byte) func(*huntCase) {
		return func(c *huntCase) { c.state = patch(c.state, offset, value...) }
	}
	outcome := func(offset int) func(*huntCase) {
		return func(c *huntCase) { c.outRoll = patch(c.outRoll, offset, c.outRoll[offset]^1) }
	}
	other := vmtest.Asset{ID: w.bag, Amount: 10}
	common := []huntRow{
		{"H3", "another round's signature", sig("other"), "Drand.verify("},
		{"H4", "the signature of the round before", sig("before"), "Drand.verify("},
		{"H5", "the signature of the round after", sig("after"), "Drand.verify("},
		{"H6", "an altered signature", func(c *huntCase) { c.sig = patch(c.sig, 63, c.sig[63]^1) }, "Drand.verify("},
		{"H7", "element 8", entry(10, 8), "zone element"},
		{"H8", "depth 33", entry(11, 33), "zone depth"},
		{"H9", "a non-zero byte in the rest of the terms", entry(41, 1), "other terms zero"},
		{"H10", "energy 9", state(109, 9), "hunt energy"},
		{"H11", "energy 11", state(109, 11), "hunt energy"},
		{"H12", "the death flag set", state(100, 1), "no death"},
		{"H13", "a length of 3 601", state(105, le(s.f.Start+3601, 4)...), "hunt length"},
		{"H14", "a session of another module", func(c *huntCase) { c.state = patch(c.state, 40, otherScript[2:]...) }, "session of this Wilds"},
		{"H15", "an idle hero", func(c *huntCase) { c.state = patch(c.state, 31, 0) }, "hero in a session"},
		{"H16", "an egg", func(c *huntCase) { c.state = eggState(s.serial, s.f.Round) }, "hero in a session"},
		{"H17", "the hero's value lowered by one", func(c *huntCase) { c.outs[1].Value-- }, "hero keeps its value"},
		{"H18", "the state left as it was", func(c *huntCase) { c.outState = c.state }, "state cleared"},
		{"H19", "outcome serial", outcome(0), "outcome record"},
		{"H20", "outcome stage", outcome(8), "outcome record"},
		{"H21", "outcome result", outcome(9), "outcome record"},
		{"H22", "outcome round", outcome(10), "outcome record"},
		{"H23", "outcome seed", outcome(18), "outcome record"},
		{"H24", "outcome fight state", outcome(50), "outcome record"},
		{"H25", "outcome element", outcome(60), "outcome record"},
		{"H26", "outcome depth", outcome(61), "outcome record"},
		{"H27", "outcome reward", outcome(62), "outcome record"},
		{"H28", "outcome trailing zeros", outcome(95), "outcome record"},
		{"H29", "the stock coin at input 1", func(c *huntCase) { c.swap = true }, "stock leads"},
		{"H30", "a third input", func(c *huntCase) { c.extra = []vmtest.Input{{Script: otherScript, Value: 1000}} }, "stock and one hero"},
		{"H31", "inside a proof", func(c *huntCase) { c.proof, c.message = true, register }, "not in a proof"},
		{"H32", "the stock expiry one second short", func(c *huntCase) { c.expiry-- }, "stock outlives the session"},
		{"H33", "a hero coin with one HERO unit", func(c *huntCase) { c.heroAssets = w.heroCoin(1) }, "a hero"},
		{"H34", "a slot past the records", func(c *huntCase) { c.slot = 1 }, "slot in range"},
		{"H35", "a sheet slot for another hero", func(c *huntCase) { c.sheet = patch(c.sheet, 0, le(s.serial+1, 8)...) }, "slot holds my record"},
		{"H34b", "a slot past the states", func(c *huntCase) { c.state = c.state[:110] }, "slot in range"},
		{"H35b", "a state slot for another hero", func(c *huntCase) { c.state = patch(c.state, 0, le(s.serial+1, 8)...) }, "slot holds my record"},
		{"H34c", "a slot past the entry records", func(c *huntCase) { c.entry = c.entry[:95] }, "slot in range"},
		{"H35c", "an entry slot for another hero", func(c *huntCase) { c.entry = patch(c.entry, 0, le(s.serial+1, 8)...) }, "slot holds my record"},
		{"H36", "an entry record with stage one", entry(8, 1), "entry record"},
		{"H37", "the stock's output at another script", func(c *huntCase) { c.outs[0].Script = otherScript }, "stock continues"},
		{"H38", "another asset on the stock dropped", func(c *huntCase) { c.stock = append(c.stock, other) }, "stock continues"},
	}
	won := []huntRow{
		{"H1", "won hunt", nil, ""},
		{"H1b", "won hunt keeps another asset on the stock", func(c *huntCase) {
			c.stock = append(c.stock, other)
			c.outs[0].Assets = append(c.outs[0].Assets, other)
		}, ""},
		{"H1c", "won hunt on a stock coin left with exactly its carrier", func(c *huntCase) {
			c.value, c.outs[0].Value = 2*carrier, carrier
		}, ""},
		{"H1d", "won hunt paying out the stock's last TROPHY", func(c *huntCase) {
			c.stock, c.outs[0].Assets = s.trophies(s.f.Won.Reward), nil
		}, ""},
		{"H1e", "a sixth win on a stock coin funded at 11 220 sats for 100 TROPHY", func(c *huntCase) {
			c.value, c.outs[0].Value = 34*carrier-5*carrier, 34*carrier-6*carrier
			c.stock, c.outs[0].Assets = s.trophies(85), s.trophies(85-s.f.Won.Reward)
		}, ""},
		{"W1", "no loot output", func(c *huntCase) { c.outs = c.outs[:2] }, "two outputs, three when won"},
		{"W2", "the loot to another program", func(c *huntCase) { c.outs[2].Script = p2tr(w.stranger.program) }, "loot to the owner"},
		{"W3", "the loot at witness version 0", func(c *huntCase) { c.outs[2].Script = append([]byte{0, 32}, c.sheet[40:72]...) }, "loot to the owner"},
		{"W4", "329 sats on the loot", func(c *huntCase) { c.outs[2].Value = carrier - 1 }, "loot carrier"},
		{"W5", "331 sats on the loot", func(c *huntCase) { c.outs[2].Value = carrier + 1 }, "loot carrier"},
		{"W6", "one TROPHY more on the loot", func(c *huntCase) { c.outs[2].Assets = s.trophies(s.f.Won.Reward + 1) }, "loot holds the reward"},
		{"W7", "one TROPHY less on the loot", func(c *huntCase) { c.outs[2].Assets = s.trophies(s.f.Won.Reward - 1) }, "loot holds the reward"},
		{"W8", "another asset on the loot", func(c *huntCase) { c.groups = asset.Packet{issue(2, 1)} }, "loot holds TROPHY only"},
		{"W9", "the stock's value not reduced", func(c *huntCase) { c.outs[0].Value = stockValue }, "stock pays the loot's carrier"},
		{"W10", "the stock's value reduced too far", func(c *huntCase) { c.outs[0].Value = stockValue - carrier - 1 }, "stock pays the loot's carrier"},
		{"W11", "the stock's TROPHY not reduced", func(c *huntCase) { c.outs[0].Assets = s.trophies(stockTrophy) }, "stock pays the reward"},
		{"W12", "the stock's TROPHY reduced too far", func(c *huntCase) {
			c.outs[0].Assets = s.trophies(stockTrophy - s.f.Won.Reward - 1)
		}, "stock pays the reward"},
		{"W13", "a fourth output", func(c *huntCase) { c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 0}) }, "two outputs, three when won"},
		{"W14", "a stock coin that cannot keep its carrier", func(c *huntCase) {
			c.value, c.outs[0].Value = 2*carrier-1, carrier-1
		}, "stock keeps its carrier"},
		{"W15", "a sixth win on a stock coin funded at 2 000 sats for 100 TROPHY", func(c *huntCase) {
			c.value, c.outs[0].Value = 2000-5*carrier, 2000-6*carrier
			c.stock, c.outs[0].Assets = s.trophies(85), s.trophies(85-s.f.Won.Reward)
		}, "stock keeps its carrier"},
	}
	lost := []huntRow{
		{"H2", "lost hunt", nil, ""},
		{"H2b", "lost hunt on a stock coin with no TROPHY", func(c *huntCase) { c.stock, c.outs[0].Assets = nil, nil }, ""},
		{"L1", "a loot output", func(c *huntCase) {
			c.outs = append(c.outs, vmtest.Output{Script: p2tr(c.sheet[40:72]), Value: carrier})
		}, "two outputs, three when won"},
		{"L2", "the stock's value reduced", func(c *huntCase) { c.outs[0].Value = stockValue - carrier }, "stock pays the loot's carrier"},
		{"L3", "the stock's TROPHY reduced", func(c *huntCase) { c.outs[0].Assets = s.trophies(stockTrophy - 1) }, "stock pays the reward"},
	}
	for _, h := range []wildsHunt{s.f.Won, s.f.Lost, s.f.Bell} {
		if h.Won != (h.Reward > 0) || h.Reward != map[bool]int64{true: 3 + h.Depth, false: 0}[h.Won] {
			t.Fatalf("fixture hunt at depth %d: reward %d does not match the result", h.Depth, h.Reward)
		}
	}
	s.run(t, func() huntCase { return s.start(t, s.f.Won) }, append(won, common...))
	s.run(t, func() huntCase { return s.start(t, s.f.Lost) }, append(lost, common...))
	s.run(t, func() huntCase { return s.start(t, s.f.Bell) }, []huntRow{
		{"B1", "hunt won at the bell", nil, ""},
		{"B2", "the bell's winner recorded as the loser", func(c *huntCase) { c.outRoll = patch(c.outRoll, 9, 0) }, "outcome record"},
	})
	for _, site := range s.art.Statements("hunt") {
		if site.Message != "" && !fired[fmt.Sprintf("%s.hunt#%d", s.inst.Contract.Name, site.Index)] {
			t.Logf("UNFIRED Wilds.hunt L%d %q", site.Line, site.Message)
		}
	}
}

func TestWildsRenew(t *testing.T) {
	s := loadWilds(t)
	expiry := int64(now + 100_000)
	s.w.runSigned(t, func() signedCase {
		return signedCase{
			inst: s.inst, art: s.art, fn: "renew", value: stockValue, assets: s.trophies(stockTrophy),
			witness: map[string][]byte{"sig": {}}, signer: s.w.publisher.priv,
			proof: true, message: register, clock: expiry - stockWindow, expiry: expiry,
			outs: []vmtest.Output{{Script: s.inst.PkScript, Value: stockValue, Assets: s.trophies(stockTrophy)}},
		}
	}, []signedRow{
		{"R1", "publisher's signature as the window opens", nil, "", nil},
		{"R2", "another key", func(c *signedCase) { c.signer = s.w.stranger.priv }, "publisher", nil},
		{"R3", "outside a proof", func(c *signedCase) { c.proof, c.message = false, "" }, "requireRenewal(stockWindow);", nil},
		{"R4", "one second before the window opens", func(c *signedCase) { c.clock-- }, "requireRenewal(stockWindow);", nil},
	})
}

func TestWildsPending(t *testing.T) {
	s := loadWilds(t)
	s.w.runSigned(t, func() signedCase {
		return signedCase{
			inst: s.inst, art: s.art, fn: "pending", value: stockValue, assets: s.trophies(stockTrophy),
			proof: true, message: pending, clock: now,
			outs: []vmtest.Output{{Script: s.inst.PkScript, Value: stockValue, Assets: s.trophies(stockTrophy)}},
		}
	}, []signedRow{
		{"P1", "get-pending-tx", nil, "", nil},
		{"P2", "register", func(c *signedCase) { c.message = register }, "pending only", nil},
		{"P3", "no proof", func(c *signedCase) { c.proof, c.message = false, "" }, "pending only", nil},
	})
}
