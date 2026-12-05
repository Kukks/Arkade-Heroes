package vm

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"sync"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	arklib "github.com/arkade-os/arkd/pkg/ark-lib"
	"github.com/arkade-os/arkd/pkg/ark-lib/asset"
	"github.com/btcsuite/btcd/btcec/v2"
	"github.com/btcsuite/btcd/chainhash/v2"
	"github.com/btcsuite/btcd/txscript/v2"
	"github.com/btcsuite/btcd/wire/v2"
)

type itemTermsJSON struct {
	GiveAsset, GiveAmount, WantAsset, WantAmount, WantValue, MakerKey, MakerProgram, NotAfter string
}

type itemSideJSON struct {
	Terms itemTermsJSON
	Value int64
}

type marketItemsFixture struct {
	Assets map[string]struct {
		Txid string
		Gidx uint16
	}
	MaxUnits string
	Ask, Bid itemSideJSON
	Outputs  []struct {
		Script string
		Value  int64
		Assets []struct {
			AssetId string
			Amount  uint64
		}
	}
}

var (
	itemsOnce sync.Once
	itemsFix  *marketItemsFixture
	itemArt   *vmtest.Artifact
)

// itemCase is a fill transaction: every input running fill is checked at its own index.
type itemCase struct {
	inputs  []vmtest.Input
	outs    []vmtest.Output
	groups  asset.Packet
	proof   bool
	message string
	clock   int64
}

// itemRow names the verdict of each input running fill, in input order: "" accepted, else the refusing statement.
type itemRow struct {
	id, name string
	mutate   func(*itemCase)
	want     []string
}

type itemSuite struct {
	w          *world
	f          *marketItemsFixture
	ask, bid   *vmtest.Instance
	item       asset.AssetId
	ran, total int
}

func loadItems(t *testing.T) *itemSuite {
	t.Helper()
	w := load(t)
	itemsOnce.Do(func() {
		raw, err := os.ReadFile("testdata/market-items.json")
		if err != nil {
			t.Fatal(err)
		}
		var f marketItemsFixture
		if err := json.Unmarshal(raw, &f); err != nil {
			t.Fatal(err)
		}
		itemArt = vmtest.Compile(t, "../../contracts/modules/item_offer.ark")
		itemsFix = &f
	})
	if itemsFix == nil {
		t.Fatal("market items fixture failed to load")
	}
	s := &itemSuite{w: w, f: itemsFix, item: itemsFix.asset(t, itemsFix.Ask.Terms.GiveAsset)}
	s.ask, s.bid = s.offer(t, itemsFix.Ask.Terms), s.offer(t, itemsFix.Bid.Terms)
	return s
}

func (f *marketItemsFixture) asset(t *testing.T, id string) asset.AssetId {
	a, ok := f.Assets[id]
	if !ok {
		t.Fatalf("fixture lists no asset %s", id)
	}
	return asset.AssetId{Txid: chainhash.Hash(unhex(t, a.Txid)), Index: a.Gidx}
}

func (s *itemSuite) offer(t *testing.T, terms itemTermsJSON) *vmtest.Instance {
	values := map[string][]byte{"makerKey": unhex(t, terms.MakerKey), "makerProgram": unhex(t, terms.MakerProgram)}
	for name, v := range map[string]string{"giveAmount": terms.GiveAmount, "wantAmount": terms.WantAmount, "wantValue": terms.WantValue, "notAfter": terms.NotAfter} {
		values[name] = vmtest.ScriptInt(t, num(t, v))
	}
	vmtest.PutAssetID(t, values, "giveAsset", s.f.asset(t, terms.GiveAsset))
	vmtest.PutAssetID(t, values, "wantAsset", s.f.asset(t, terms.WantAsset))
	return vmtest.Tree(t, itemArt, values, s.w.server, s.w.emu.PubKey())
}

func (s *itemSuite) filling(t *testing.T, inst *vmtest.Instance, value int64, assets ...vmtest.Asset) vmtest.Input {
	return vmtest.Input{Instance: inst, Function: "fill", Value: value, Assets: assets, Witness: itemArt.Witness(t, "fill", nil)}
}

// start is the fixture's fill: the ask at input 0, its mirror bid at input 1, the outputs the page builds.
func (s *itemSuite) start(t *testing.T) itemCase {
	outs := make([]vmtest.Output, len(s.f.Outputs))
	for i, o := range s.f.Outputs {
		outs[i] = vmtest.Output{Script: unhex(t, o.Script), Value: o.Value}
		for _, a := range o.Assets {
			outs[i].Assets = append(outs[i].Assets, vmtest.Asset{ID: s.f.asset(t, a.AssetId), Amount: a.Amount})
		}
	}
	give := vmtest.Asset{ID: s.item, Amount: uint64(num(t, s.f.Ask.Terms.GiveAmount))}
	return itemCase{
		inputs: []vmtest.Input{s.filling(t, s.ask, s.f.Ask.Value, give), s.filling(t, s.bid, s.f.Bid.Value)},
		outs:   outs, clock: now,
	}
}

func (s *itemSuite) run(t *testing.T, start func() itemCase, rows ...itemRow) {
	for _, r := range rows {
		s.total++
		t.Run(r.id+" "+r.name, func(t *testing.T) {
			s.ran++
			c := start()
			if r.mutate != nil {
				r.mutate(&c)
			}
			offset := 0
			if c.proof {
				offset = 1
			}
			var verdicts []verdict
			for i, in := range c.inputs {
				if in.Function == "fill" {
					verdicts = append(verdicts, verdict{in.Instance, "fill", i + offset, "", nil})
				}
			}
			if len(verdicts) != len(r.want) {
				t.Fatalf("%d inputs run fill, the row names %d verdicts", len(verdicts), len(r.want))
			}
			for i := range verdicts {
				verdicts[i].want = r.want[i]
			}
			ptx := vmtest.Tx{Proof: c.proof, Inputs: c.inputs, Outputs: c.outs, Groups: c.groups}.Build(t)
			s.w.check(t, r.id, ptx, c.clock, c.clock+86_400, c.message, verdicts...)
		})
	}
}

func TestItemOfferFill(t *testing.T) {
	s := loadItems(t)
	w, f := s.w, s.f
	for _, inst := range []*vmtest.Instance{s.ask, s.bid} {
		t.Logf("SIZE ItemOffer.fill %d bytes, cancel %d bytes, exit leaf %d bytes", len(inst.Scripts["fill"]), len(inst.Scripts["cancel"]), len(inst.Leaves["exit"].Script))
	}
	askNotAfter, bidNotAfter := num(t, f.Ask.Terms.NotAfter), num(t, f.Bid.Terms.NotAfter)
	unit := func(id asset.AssetId, n uint64) []vmtest.Asset { return []vmtest.Asset{{ID: id, Amount: n}} }
	start := func() itemCase { return s.start(t) }
	s.run(t, start,
		itemRow{"I0", "the ask filled by its mirror bid, as the page builds it", nil, []string{"", ""}},
		itemRow{"I1", "the bid paid two of the three units it wants", func(c *itemCase) { c.outs[1].Assets = unit(s.item, 2) }, []string{"", "the units asked for"}},
		itemRow{"I2", "the bid paid three units of another asset", func(c *itemCase) {
			c.outs[1].Assets = nil
			c.groups = asset.Packet{issue(1, 3)}
		}, []string{"", "the asset asked for"}},
		itemRow{"I3", "each maker paid at the other's index", func(c *itemCase) { c.outs[0], c.outs[1] = c.outs[1], c.outs[0] }, []string{"paid to the maker", "paid to the maker"}},
		itemRow{"I4", "a third input, its sats on a third output", func(c *itemCase) {
			c.inputs = append(c.inputs, vmtest.Input{Script: otherScript, Value: 1000})
			c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 1000})
		}, []string{"two inputs", "two inputs"}},
		itemRow{"I5", "the clock at the ask's notAfter", func(c *itemCase) { c.clock = askNotAfter }, []string{"offer expired", ""}},
		itemRow{"I6", "a second asset on the bid's payment", func(c *itemCase) { c.groups = asset.Packet{issue(1, 1)} }, []string{"", "the units asked for alone"}},
		itemRow{"I7", "the clock a second before the ask's notAfter", func(c *itemCase) { c.clock = askNotAfter - 1 }, []string{"", ""}},
		itemRow{"I8", "the clock at the bid's notAfter", func(c *itemCase) { c.clock = bidNotAfter }, []string{"offer expired", "offer expired"}},
		itemRow{"I9", "the ask's payment one sat short, the bid's one over", func(c *itemCase) { c.outs[0].Value--; c.outs[1].Value++ }, []string{"the sats asked for", ""}},
		itemRow{"I10", "the bid's payment one sat short, the ask's one over", func(c *itemCase) { c.outs[0].Value++; c.outs[1].Value-- }, []string{"", "the sats asked for"}},
		itemRow{"I11", "a unit on the ask's payment, two on the bid's", func(c *itemCase) {
			c.outs[0].Assets, c.outs[1].Assets = unit(s.item, 1), unit(s.item, 2)
		}, []string{"no units in the payment", "the units asked for"}},
		itemRow{"I12", "the ask's coin holding a unit more than it gives", func(c *itemCase) { c.inputs[0].Assets = unit(s.item, 4) }, []string{"holds what it gives", ""}},
		itemRow{"I13", "the ask's coin holding another asset beside what it gives", func(c *itemCase) {
			c.inputs[0].Assets = append(unit(s.item, 3), unit(w.bag, 1)...)
		}, []string{"holds what it gives", ""}},
		itemRow{"I14", "the bid's coin holding a unit", func(c *itemCase) { c.inputs[1].Assets = unit(w.bag, 1) }, []string{"", "gives sats only"}},
		itemRow{"I15", "the ask's payment at witness version 0", func(c *itemCase) {
			c.outs[0].Script = append([]byte{0x00, 0x20}, unhex(t, f.Ask.Terms.MakerProgram)...)
		}, []string{"paid to the maker", ""}},
		itemRow{"I16", "the ask alone", func(c *itemCase) { c.inputs = c.inputs[:1] }, []string{"two inputs"}},
		itemRow{"I17", "inside a register proof", func(c *itemCase) { c.proof, c.message = true, register }, []string{"not in a proof", "not in a proof"}},
		itemRow{"I18", "a register message on an ordinary transaction", func(c *itemCase) { c.message = register }, []string{"not in a proof", "not in a proof"}},
		itemRow{"I19", "the bid at input 0 and the ask at input 1, each paid at its own index", func(c *itemCase) {
			c.inputs[0], c.inputs[1] = c.inputs[1], c.inputs[0]
			c.outs[0], c.outs[1] = c.outs[1], c.outs[0]
		}, []string{"", ""}},
		itemRow{"I20", "a wallet coin at input 1 paying the ask", func(c *itemCase) {
			c.inputs[1] = vmtest.Input{Script: otherScript, Value: f.Bid.Value}
			c.outs[1].Script = otherScript
		}, []string{""}},
	)

	most, err := strconv.ParseUint(f.MaxUnits, 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	s.run(t, func() itemCase {
		ask, bid := f.Ask.Terms, f.Bid.Terms
		ask.GiveAmount, bid.WantAmount = f.MaxUnits, f.MaxUnits
		c := s.start(t)
		c.inputs = []vmtest.Input{s.filling(t, s.offer(t, ask), f.Ask.Value, unit(s.item, most)...), s.filling(t, s.offer(t, bid), f.Bid.Value)}
		c.outs[1].Assets = unit(s.item, most)
		return c
	},
		itemRow{"I21", "the most units the page offers, 2^53-1", nil, []string{"", ""}},
		itemRow{"I22", "one unit short of the most the page offers", func(c *itemCase) { c.outs[1].Assets = unit(s.item, most-1) }, []string{"", "the units asked for"}},
	)

	for _, side := range []struct {
		id    string
		inst  *vmtest.Instance
		value int64
		units []vmtest.Asset
		maker party
	}{{"IC", s.ask, f.Ask.Value, unit(s.item, 3), w.owner}, {"IB", s.bid, f.Bid.Value, nil, w.buyer}} {
		s.total += 2
		s.w.runSigned(t, func() signedCase {
			s.ran++
			return signedCase{
				inst: side.inst, art: itemArt, fn: "cancel", value: side.value, assets: side.units,
				witness: map[string][]byte{"sig": {}}, signer: side.maker.priv, clock: now,
				outs: []vmtest.Output{{Script: p2tr(side.maker.program), Value: side.value, Assets: side.units}},
			}
		}, []signedRow{
			{side.id + "1", "the maker's signature takes the coin back whole", nil, "", nil},
			{side.id + "2", "another key", func(c *signedCase) { c.signer = w.stranger.priv }, "maker", nil},
		})
	}

	t.Run("every require refuses in some row", func(t *testing.T) {
		if s.ran < s.total {
			t.Skipf("%d of %d rows ran", s.ran, s.total)
		}
		for _, fn := range itemArt.Functions {
			for _, site := range itemArt.Statements(fn.Name) {
				if site.Message != "" && !fired[fmt.Sprintf("ItemOffer.%s#%d", fn.Name, site.Index)] {
					t.Errorf("no row refuses ItemOffer.%s at %q", fn.Name, site.Message)
				}
			}
		}
	})
}

func TestItemOfferExit(t *testing.T) {
	s := loadItems(t)
	delay, err := arklib.BIP68Sequence(vmtest.ExitDelay)
	if err != nil {
		t.Fatal(err)
	}
	leaf := s.ask.Leaves["exit"]
	tapLeaf := txscript.NewTapLeaf(leaf.LeafVersion, leaf.Script)
	prev := vmtest.CreatingTx(t, s.ask.PkScript, carrier, 0)
	coin := prev.TxOut[0]
	fetcher := txscript.NewCannedPrevOutputFetcher(coin.PkScript, coin.Value)
	exit := func(t *testing.T, sequence uint32, signer *btcec.PrivateKey) error {
		tx := wire.NewMsgTx(2)
		tx.AddTxIn(&wire.TxIn{PreviousOutPoint: wire.OutPoint{Hash: prev.TxHash()}, Sequence: sequence})
		tx.AddTxOut(&wire.TxOut{Value: coin.Value, PkScript: p2tr(s.w.owner.program)})
		hashes := txscript.NewTxSigHashes(tx, fetcher)
		sig, err := txscript.RawTxInTapscriptSignature(tx, hashes, 0, coin.Value, coin.PkScript, tapLeaf, txscript.SigHashDefault, signer)
		if err != nil {
			t.Fatal(err)
		}
		tx.TxIn[0].Witness = wire.TxWitness{sig, leaf.Script, leaf.ControlBlock}
		engine, err := txscript.NewEngine(coin.PkScript, tx, 0, txscript.StandardVerifyFlags, nil, hashes, coin.Value, fetcher)
		if err != nil {
			t.Fatal(err)
		}
		return engine.Execute()
	}
	if err := exit(t, delay, s.w.owner.priv); err != nil {
		t.Fatalf("IX1 the maker after the exit delay: %v", err)
	}
	for _, row := range []struct {
		id, name string
		sequence uint32
		signer   *btcec.PrivateKey
		want     txscript.ErrorCode
	}{
		{"IX2", "the maker one block before the exit delay", delay - 1, s.w.owner.priv, txscript.ErrUnsatisfiedLockTime},
		{"IX3", "another key after the exit delay", delay, s.w.stranger.priv, txscript.ErrNullFail},
	} {
		t.Run(row.id+" "+row.name, func(t *testing.T) {
			if err := exit(t, row.sequence, row.signer); !txscript.IsErrorCode(err, row.want) {
				t.Fatalf("wanted %s, got %v", row.want, err)
			}
		})
	}
}

func TestMarketItemsFixtureAgreement(t *testing.T) {
	s := loadItems(t)
	f, w := s.f, s.w
	for _, c := range []struct {
		name  string
		terms itemTermsJSON
		maker party
		paid  []byte
	}{{"ask", f.Ask.Terms, w.owner, unhex(t, f.Outputs[0].Script)}, {"bid", f.Bid.Terms, w.buyer, unhex(t, f.Outputs[1].Script)}} {
		if !bytes.Equal(unhex(t, c.terms.MakerKey), c.maker.pub) || !bytes.Equal(unhex(t, c.terms.MakerProgram), c.maker.program) {
			t.Fatalf("%s: the fixture's maker is not the harness's key and program", c.name)
		}
		if !bytes.Equal(c.paid, p2tr(c.maker.program)) {
			t.Fatalf("%s: paid at its own index to %x", c.name, c.paid)
		}
	}
	if f.Bid.Terms.WantAsset != f.Ask.Terms.GiveAsset || f.Bid.Terms.WantAmount != f.Ask.Terms.GiveAmount || f.Bid.Terms.GiveAsset != f.Ask.Terms.WantAsset ||
		num(t, f.Bid.Terms.WantValue) != f.Ask.Value || f.Bid.Value != num(t, f.Ask.Terms.WantValue) {
		t.Fatal("the bid is not the ask's mirror")
	}
}
