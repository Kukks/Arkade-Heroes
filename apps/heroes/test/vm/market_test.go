package vm

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"os"
	"slices"
	"sync"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	arklib "github.com/arkade-os/arkd/pkg/ark-lib"
	"github.com/btcsuite/btcd/btcec/v2"
	"github.com/btcsuite/btcd/btcec/v2/schnorr"
	"github.com/btcsuite/btcd/txscript/v2"
	"github.com/btcsuite/btcd/wire/v2"
)

type marketFixture struct {
	Price, NotAfter int64
	Digest, Sig     string
	Bid             struct {
		MaxPrice, NotAfter int64
		Terms              string
	}
	Next recordJSON
}

var (
	marketOnce sync.Once
	marketFix  *marketFixture
)

func loadMarket(t *testing.T) (*world, *marketFixture) {
	t.Helper()
	w, _ := loadPurse(t)
	marketOnce.Do(func() {
		raw, err := os.ReadFile("testdata/market.json")
		if err != nil {
			t.Fatal(err)
		}
		var m marketFixture
		if err := json.Unmarshal(raw, &m); err != nil {
			t.Fatal(err)
		}
		marketFix = &m
	})
	if marketFix == nil {
		t.Fatal("market fixture failed to load")
	}
	return w, marketFix
}

func listingDigest(worldID []byte, serial int64, epoch []byte, price, notAfter int64) []byte {
	return digest(0, worldID, []byte{10}, le(serial, 8), epoch, le(price, 8), le(notAfter, 5))
}

func (w *world) bidIn(t *testing.T, terms []byte, buyer party, value int64) vmtest.Input {
	return vmtest.Input{Instance: w.bidFor(t, terms, buyer), Function: "buy", Value: value,
		Witness: w.buyOfferArt.Witness(t, "buy", map[string][]byte{"slot": {}})}
}

// saleStart is the owner's hero sold to the buyer's bid: the price to the owner's program, the rest back to the buyer.
func (w *world) saleStart(t *testing.T, m *marketFixture) func() heroCase {
	serial := num(t, w.f.Hero.Serial)
	sheet0, state0 := unhex(t, w.f.Hero.Idle.Sheet), unhex(t, w.f.Hero.Idle.State)
	bidValue := m.Bid.MaxPrice + carrier
	return func() heroCase {
		return heroCase{
			fn: "act", serial: serial, tree: serial, assets: w.heroCoin(serial),
			sheets: [][]byte{sheet0}, states: [][]byte{state0},
			witness: actWitness(t, 10, map[string][]byte{
				"key": w.buyer.pub, "program": w.buyer.program, "card": unhex(t, w.f.Summon.Card),
				"amount": vmtest.ScriptInt(t, m.Price), "energy": vmtest.ScriptInt(t, m.Bid.MaxPrice), "t": vmtest.ScriptInt(t, m.Bid.NotAfter),
				"notAfter": vmtest.ScriptInt(t, m.NotAfter), "sig": unhex(t, m.Sig),
			}),
			clock: now,
			extra: []vmtest.Input{w.bidIn(t, unhex(t, m.Bid.Terms), w.buyer, bidValue)},
			outs: []vmtest.Output{
				w.heroOutput(t, serial, heroValue),
				{Script: p2tr(w.owner.program), Value: m.Price},
				{Script: p2tr(w.buyer.program), Value: bidValue - m.Price},
			},
			outSheets: [][]byte{unhex(t, m.Next.Sheet)}, outStates: [][]byte{unhex(t, m.Next.State)},
		}
	}
}

func sold(state []byte) []byte {
	return advanced(patch(state, 25, le(int64(binary.LittleEndian.Uint16(state[25:27]))+1, 2)...))
}

// TestHeroSale holds rows M1 to M17, each with the hero's verdict, then the BuyOffer's.
func TestHeroSale(t *testing.T) {
	w, m := loadMarket(t)
	serial := num(t, w.f.Hero.Serial)
	sheet0, state0 := unhex(t, w.f.Hero.Idle.Sheet), unhex(t, w.f.Hero.Idle.State)
	epoch := state0[25:27]
	terms, bidValue := unhex(t, m.Bid.Terms), m.Bid.MaxPrice+carrier
	bag := vmtest.Asset{ID: w.bag, Amount: 10}
	other := sheet(base+99, w.stranger.pub, w.stranger.program, make([]byte, 32), 0, 0, 0)
	list := func(c *heroCase, signer party, epoch []byte, price, notAfter int64) {
		c.witness["sig"] = vmtest.SignBIP340(t, signer.priv, listingDigest(w.worldID, serial, epoch, price, notAfter))
	}
	priced := func(price int64) func(*heroCase) {
		return func(c *heroCase) {
			setInt(t, c, "amount", price)
			list(c, w.owner, epoch, price, m.NotAfter)
			c.outs[1].Value, c.outs[2].Value = price, bidValue-price
		}
	}
	withBid := func(terms []byte, buyer party) func(*heroCase) {
		return func(c *heroCase) { c.extra[0] = w.bidIn(t, terms, buyer, bidValue) }
	}
	inMode := func(mode byte) func(*heroCase) { return func(c *heroCase) { c.states[0] = patch(state0, 31, mode) } }
	from := func(state []byte) func(*heroCase) {
		return func(c *heroCase) { c.states[0], c.outStates[0] = state, sold(state) }
	}
	rows := []purseRow{
		{"M1", "honest: the owner's listing sold to the buyer's bid", nil, "", "", nil},
		{"M1b", "honest: the price at the bid's maximum, a carrier back", priced(m.Bid.MaxPrice), "", "", nil},
		{"M1c", "honest: the price at a carrier", priced(carrier), "", "", nil},
		{"M1d", "honest: the hero sold with its bag", func(c *heroCase) {
			c.assets = w.heroCoin(serial, bag)
			c.outs[0].Assets = c.assets
		}, "", "", nil},
		{"M1e", "honest: seq moved since the listing, the epoch did not", from(patch(state0, 21, le(9, 4)...)), "", "", nil},
		{"M1f", "honest: a bid coin holding units, which go back to the buyer with the change", func(c *heroCase) {
			c.extra[0].Assets = []vmtest.Asset{bag}
			c.outs[2].Assets = []vmtest.Asset{bag}
		}, "", "", nil},
		{"M1g", "a bid coin's units sent to the seller: the hero accepts, the bid refuses", func(c *heroCase) {
			c.extra[0].Assets = []vmtest.Asset{bag}
			c.outs[1].Assets = []vmtest.Asset{bag}
		}, "", "no units to the seller", nil},
		{"M2a", "the seller paid one sat short, the change one more: refused", func(c *heroCase) { c.outs[1].Value, c.outs[2].Value = c.outs[1].Value-1, c.outs[2].Value+1 }, "price to the seller", "", nil},
		{"M2b", "the seller paid one sat over, the change one less: refused", func(c *heroCase) { c.outs[1].Value, c.outs[2].Value = c.outs[1].Value+1, c.outs[2].Value-1 }, "price to the seller", "", nil},
		{"M3a", "the price paid to the buyer's program: refused", func(c *heroCase) { c.outs[1].Script = p2tr(w.buyer.program) }, "price to the seller", "", nil},
		{"M3b", "the price paid to another program: refused", func(c *heroCase) { c.outs[1].Script = otherScript }, "price to the seller", "", nil},
		{"M3c", "the price to the seller's program at witness version 0: refused", func(c *heroCase) {
			c.outs[1].Script = append([]byte{0x00, 0x20}, w.owner.program...)
		}, "price to the seller", "", nil},
		{"M4", "a fourth output paying a cut of the price to the treasury: refused", func(c *heroCase) {
			c.outs[1].Value -= 1_000
			c.outs = slices.Insert(c.outs, 2, vmtest.Output{Script: p2tr(w.publisher.program), Value: 1_000})
		}, "three outputs", "three outputs", nil},
		{"M5a", "the sheet after names another key: refused", func(c *heroCase) { c.outSheets[0] = patch(c.outSheets[0], 8, w.stranger.pub...) }, "sheet", "mine after", nil},
		{"M5b", "the sheet after names another program: refused", func(c *heroCase) { c.outSheets[0] = patch(c.outSheets[0], 40, w.stranger.program...) }, "sheet", "mine after", nil},
		{"M5c", "the sheet after still names the seller: refused", func(c *heroCase) { c.outSheets[0] = sheet0 }, "sheet", "mine after", nil},
		{"M6a", "epoch not advanced: refused", func(c *heroCase) { c.outStates[0] = advanced(state0) }, "state", "", nil},
		{"M6b", "seq not advanced: refused", func(c *heroCase) { c.outStates[0] = patch(c.outStates[0], 21, state0[21:25]...) }, "state", "", nil},
		{"M7a", "the listing signed at the previous epoch: refused", func(c *heroCase) { list(c, w.owner, le(1, 2), m.Price, m.NotAfter) }, "owner signed", "", nil},
		{"M7b", "the listing signed at the next epoch: refused", func(c *heroCase) { list(c, w.owner, le(3, 2), m.Price, m.NotAfter) }, "owner signed", "", nil},
		{"M7c", "the listing signed with seq as its counter: refused", func(c *heroCase) {
			c.witness["sig"] = vmtest.SignBIP340(t, w.owner.priv, digest(0, w.worldID, []byte{10}, le(serial, 8), state0[21:25], le(m.Price, 8), le(m.NotAfter, 5)))
		}, "owner signed", "", nil},
		{"M7d", "the listing signed by another key: refused", func(c *heroCase) { list(c, w.stranger, epoch, m.Price, m.NotAfter) }, "owner signed", "", nil},
		{"M7e", "the listing signed for one sat more: refused", func(c *heroCase) { list(c, w.owner, epoch, m.Price+1, m.NotAfter) }, "owner signed", "", nil},
		{"M7f", "the listing signed for another expiry: refused", func(c *heroCase) { list(c, w.owner, epoch, m.Price, m.NotAfter+1) }, "owner signed", "", nil},
		{"M8a", "the hero in a session: refused", inMode(2), "idle", "the hero is idle", nil},
		{"M8b", "the hero an egg: refused", inMode(1), "idle", "the hero is idle", nil},
		{"M9a", "a wallet coin at input 2: refused", func(c *heroCase) {
			c.extra = append(c.extra, vmtest.Input{Script: otherScript, Value: 1000})
		}, "two inputs, hero first", "follows a hero", nil},
		{"M9b", "a second bid at input 2: refused", func(c *heroCase) {
			c.extra = append(c.extra, w.bidIn(t, terms, w.buyer, bidValue))
		}, "two inputs, hero first", "follows a hero", nil},
		{"M9c", "the bid first, the hero second: refused", func(c *heroCase) { c.lead, c.extra = c.extra, nil }, "two inputs, hero first", "follows a hero", nil},
		{"M10a", "the listing used again after the sale, for another buyer: refused", func(c *heroCase) {
			c.sheets, c.states = [][]byte{unhex(t, m.Next.Sheet)}, [][]byte{unhex(t, m.Next.State)}
			c.witness["key"], c.witness["program"] = w.stranger.pub, w.stranger.program
			c.witness["card"] = w.card(t, w.stranger, w.stranger.program)
			c.extra[0] = w.bidIn(t, terms, w.stranger, bidValue)
			c.outs[1].Script, c.outs[2].Script = p2tr(w.buyer.program), p2tr(w.stranger.program)
			c.outSheets = [][]byte{cat(le(serial, 8), w.stranger.pub, w.stranger.program, sheet0[72:])}
			c.outStates = [][]byte{sold(unhex(t, m.Next.State))}
		}, "owner signed", "", nil},
		{"M10b", "the listing used again after a bump: refused", from(advanced(patch(state0, 25, le(3, 2)...))), "owner signed", "", nil},
		{"M11a", "a payout card signed by another key: refused", func(c *heroCase) { c.witness["card"] = w.card(t, w.stranger, w.buyer.program) }, "buyer's payout card", "", nil},
		{"M11b", "a payout card over another program: refused", func(c *heroCase) { c.witness["card"] = w.card(t, w.buyer, w.stranger.program) }, "buyer's payout card", "", nil},
		{"M12a", "a wallet coin of the buyer's at input 1: refused", func(c *heroCase) {
			c.extra[0] = vmtest.Input{Script: p2tr(w.buyer.program), Value: bidValue}
		}, "the buyer's bid", "", []string{"OP_INSPECTINPUTARKADESCRIPTHASH"}},
		{"M12b", "a bid for another serial: refused", withBid(bidTerms(serial+1, m.Bid.MaxPrice, m.Bid.NotAfter), w.buyer), "the buyer's bid", "the hero of this bid", nil},
		{"M12c", "a bid for another maximum price: refused", withBid(bidTerms(serial, m.Bid.MaxPrice+10_000, m.Bid.NotAfter), w.buyer), "the buyer's bid", "", nil},
		{"M12d", "a bid with another expiry: refused", withBid(bidTerms(serial, m.Bid.MaxPrice, m.Bid.NotAfter+1), w.buyer), "the buyer's bid", "", nil},
		{"M12e", "another buyer's bid on the same terms: refused", withBid(terms, w.stranger), "the buyer's bid", "mine after", nil},
		{"M13a", "the buyer's change absent: refused", func(c *heroCase) { c.outs = c.outs[:2] }, "three outputs", "three outputs", nil},
		{"M13b", "the buyer's change one sat short: refused", func(c *heroCase) { c.outs[2].Value-- }, "", "spent whole on the hero", nil},
		{"M13c", "the buyer's change one sat over: refused", func(c *heroCase) { c.outs[2].Value++ }, "", "spent whole on the hero", nil},
		{"M13d", "the buyer's change to another program: refused", func(c *heroCase) { c.outs[2].Script = otherScript }, "", "change to me", nil},
		{"M13e", "the buyer's change at witness version 0: refused", func(c *heroCase) {
			c.outs[2].Script = append([]byte{0x00, 0x20}, w.buyer.program...)
		}, "", "change to me", nil},
		{"M14a", "a bid naming serial 1: refused", withBid(cat(le(1, 8), terms[8:]), w.buyer), "the buyer's bid", "a hero", nil},
		{"M14b", "the hero at input 0 another serial than the bid's: refused", func(c *heroCase) {
			s := serial + 5
			c.tree, c.serial, c.assets = s, s, w.heroCoin(s)
			c.sheets[0], c.states[0] = patch(sheet0, 0, le(s, 8)...), patch(state0, 0, le(s, 8)...)
			c.outs[0] = w.heroOutput(t, s, heroValue)
			c.outSheets[0], c.outStates[0] = patch(c.outSheets[0], 0, le(s, 8)...), patch(c.outStates[0], 0, le(s, 8)...)
		}, "the buyer's bid", "the hero of this bid", nil},
		{"M15", "the bid's buyer already owns the hero: the hero accepts, the bid refuses", func(c *heroCase) {
			c.sheets[0] = cat(le(serial, 8), w.buyer.pub, w.buyer.program, sheet0[72:])
			c.outSheets[0] = c.sheets[0]
			list(c, w.buyer, epoch, m.Price, m.NotAfter)
			c.outs[1].Script = p2tr(w.buyer.program)
		}, "", "not already mine", nil},
		{"M16a", "inside an intent proof: refused", func(c *heroCase) { c.proof, c.message = true, register }, "not in a proof", "not in a proof", nil},
		{"M16b", "a register message on an ordinary transaction: refused", func(c *heroCase) { c.message = register }, "not in a proof", "not in a proof", nil},
		{"M17a", "the hero's value one sat more: refused", func(c *heroCase) { c.outs[0].Value++ }, "hero continues", "", nil},
		{"M17b", "the hero output at another script: refused", func(c *heroCase) { c.outs[0].Script = otherScript }, "hero continues", "", []string{"source script"}},
		{"M17c", "a bag unit on the hero burned: refused", func(c *heroCase) { c.assets = w.heroCoin(serial, bag) }, "hero continues", "", []string{"source assets"}},
		{"M17d", "a genome byte changed in the sheet after: refused", func(c *heroCase) { c.outSheets[0] = flip(c.outSheets[0], 80) }, "sheet", "mine after", nil},
		{"M17e", "the generation changed in the sheet after: refused", func(c *heroCase) { c.outSheets[0] = flip(c.outSheets[0], 120) }, "sheet", "mine after", nil},
		{"MB1", "a 31-byte buyer key: refused", func(c *heroCase) { c.witness["key"] = w.buyer.pub[:31] }, "key and program are 32 bytes", "", nil},
		{"MB2", "a 33-byte buyer program: refused", func(c *heroCase) {
			c.witness["program"] = append(bytes.Clone(w.buyer.program), 0)
		}, "key and program are 32 bytes", "", nil},
		{"MB3", "the price one sat below a carrier: refused", priced(carrier - 1), "price at least a carrier", "", nil},
		{"MB4", "the price one sat above the bid's maximum: refused", priced(m.Bid.MaxPrice + 1), "the bid covers the price", "at most my price", nil},
		{"MB5", "the clock at the bid's expiry: refused", func(c *heroCase) { c.clock = m.Bid.NotAfter }, "bid not expired", "bid not expired", nil},
		{"MB6", "honest: the clock one second before the bid's expiry", func(c *heroCase) { c.clock = m.Bid.NotAfter - 1 }, "", "", nil},
		{"MB7", "the bid's expiry past five bytes: refused", func(c *heroCase) { setInt(t, c, "t", 1<<40) }, "unsigned field fits", "", nil},
		{"MB8", "the bid coin at its floor before expiry: refused", func(c *heroCase) { c.expiry = c.clock + 7_200 }, "", "bid too near expiry", nil},
		{"MB9", "honest: the bid coin one second outside its floor", func(c *heroCase) { c.expiry = c.clock + 7_201 }, "", "", nil},
		{"MB10", "the bid's slot past the records: refused", func(c *heroCase) {
			c.extra[0].Witness = w.buyOfferArt.Witness(t, "buy", map[string][]byte{"slot": vmtest.ScriptInt(t, 1)})
		}, "", "bytes before = substr(tx.inputs[0].packet(72), slot * 122, 122);", nil},
		{"MB11", "the bid's slot at another hero's records: refused", func(c *heroCase) {
			c.sheets, c.states = [][]byte{other, sheet0}, [][]byte{patch(state0, 0, le(base+99, 8)...), state0}
			setInt(t, c, "slot", 1)
		}, "", "the records of this bid's hero", nil},
		{"MB12", "epoch 2^16-1 cannot advance: refused", func(c *heroCase) {
			c.states[0] = patch(state0, 25, 0xff, 0xff)
			list(c, w.owner, []byte{0xff, 0xff}, m.Price, m.NotAfter)
		}, "counter full", "", nil},
	}
	rows = append(rows, unused("M-unused", "toProgram")...)
	w.runPurse(t, w.saleStart(t, m), append(rows, fields("M17-field", "seq", "epoch")...))
}

// TestHeroSaleBidCancelled is M12's last case: the buyer's own bid coin, spent through cancel with the buyer's signature.
func TestHeroSaleBidCancelled(t *testing.T) {
	w, m := loadMarket(t)
	c := w.saleStart(t, m)()
	c.expiry = c.clock + healthy
	c.extra[0].Function, c.extra[0].Witness = "cancel", w.buyOfferArt.Witness(t, "cancel", map[string][]byte{"sig": {}})
	ptx, vin := w.buildHero(t, c)
	sig := vmtest.SignArkadeSighash(t, ptx, vin+1, w.buyer.priv)
	c.extra[0].Witness = w.buyOfferArt.Witness(t, "cancel", map[string][]byte{"sig": sig})
	ptx, vin = w.buildHero(t, c)
	w.check(t, "M12f", ptx, c.clock, c.expiry, "",
		verdict{w.heroTree(t, c.tree), "act", vin, "the buyer's bid", nil}, verdict{c.extra[0].Instance, "cancel", vin + 1, "", nil})
}

func TestBidCancel(t *testing.T) {
	w, m := loadMarket(t)
	value := m.Bid.MaxPrice + carrier
	w.runSigned(t, func() signedCase {
		return signedCase{
			inst: w.bidFor(t, unhex(t, m.Bid.Terms), w.buyer), art: w.buyOfferArt, fn: "cancel", value: value,
			witness: map[string][]byte{"sig": {}}, signer: w.buyer.priv, clock: now,
			outs: []vmtest.Output{{Script: p2tr(w.buyer.program), Value: value}},
		}
	}, []signedRow{
		{"MC1", "honest: the buyer's signature", nil, "", nil},
		{"MC2", "another key's signature: refused", func(c *signedCase) { c.signer = w.stranger.priv }, "buyer", nil},
	})
}

func TestBidExit(t *testing.T) {
	w, m := loadMarket(t)
	delay, err := arklib.BIP68Sequence(vmtest.ExitDelay)
	if err != nil {
		t.Fatal(err)
	}
	inst := w.bidFor(t, unhex(t, m.Bid.Terms), w.buyer)
	leaf := inst.Leaves["exit"]
	tapLeaf := txscript.NewTapLeaf(leaf.LeafVersion, leaf.Script)
	prev := vmtest.CreatingTx(t, inst.PkScript, m.Bid.MaxPrice+carrier, 0)
	coin := prev.TxOut[0]
	fetcher := txscript.NewCannedPrevOutputFetcher(coin.PkScript, coin.Value)
	exit := func(t *testing.T, sequence uint32, signer *btcec.PrivateKey) error {
		tx := wire.NewMsgTx(2)
		tx.AddTxIn(&wire.TxIn{PreviousOutPoint: wire.OutPoint{Hash: prev.TxHash()}, Sequence: sequence})
		tx.AddTxOut(&wire.TxOut{Value: coin.Value - 500, PkScript: p2tr(w.buyer.program)})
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
	if err := exit(t, delay, w.buyer.priv); err != nil {
		t.Fatalf("MX1 the buyer after the exit delay: %v", err)
	}
	for _, row := range []struct {
		id, name string
		sequence uint32
		signer   *btcec.PrivateKey
		want     txscript.ErrorCode
	}{
		{"MX2", "one before the exit delay: refused", delay - 1, w.buyer.priv, txscript.ErrUnsatisfiedLockTime},
		{"MX3", "another key after the exit delay: refused", delay, w.stranger.priv, txscript.ErrNullFail},
	} {
		t.Run(row.id+" "+row.name, func(t *testing.T) {
			if err := exit(t, row.sequence, row.signer); !txscript.IsErrorCode(err, row.want) {
				t.Fatalf("wanted %s, got %v", row.want, err)
			}
		})
	}
}

func TestBidScriptSizes(t *testing.T) {
	w, m := loadMarket(t)
	inst := w.bidFor(t, unhex(t, m.Bid.Terms), w.buyer)
	for fn, script := range inst.Scripts {
		t.Logf("SIZE BuyOffer.%s %d bytes", fn, len(script))
	}
	t.Logf("SIZE BuyOffer.exit leaf %d bytes", len(inst.Leaves["exit"].Script))
	for name, piece := range w.bidPieces(t) {
		t.Logf("SIZE Hero.%s %d bytes", name, len(piece))
	}
	t.Logf("SIZE Hero.act %d bytes", len(w.heroTree(t, num(t, w.f.Hero.Serial)).Scripts["act"]))
}

func TestMarketFixtureAgreement(t *testing.T) {
	w, m := loadMarket(t)
	serial := num(t, w.f.Hero.Serial)
	sheet0, state0 := unhex(t, w.f.Hero.Idle.Sheet), unhex(t, w.f.Hero.Idle.State)
	d := listingDigest(w.worldID, serial, state0[25:27], m.Price, m.NotAfter)
	if !bytes.Equal(d, unhex(t, m.Digest)) {
		t.Fatalf("listing digest %x, fixture %s", d, m.Digest)
	}
	sig, err := schnorr.ParseSignature(unhex(t, m.Sig))
	if err != nil {
		t.Fatal(err)
	}
	key, err := schnorr.ParsePubKey(w.owner.pub)
	if err != nil || !sig.Verify(d, key) {
		t.Fatalf("the owner's listing signature does not verify: %v", err)
	}
	if terms := bidTerms(serial, m.Bid.MaxPrice, m.Bid.NotAfter); !bytes.Equal(terms, unhex(t, m.Bid.Terms)) {
		t.Fatalf("bid terms %x, fixture %s", terms, m.Bid.Terms)
	}
	if next := cat(le(serial, 8), w.buyer.pub, w.buyer.program, sheet0[72:]); !bytes.Equal(next, unhex(t, m.Next.Sheet)) {
		t.Fatalf("sheet after the sale %x, fixture %s", next, m.Next.Sheet)
	}
	if next := advanced(patch(state0, 25, le(int64(binary.LittleEndian.Uint16(state0[25:27]))+1, 2)...)); !bytes.Equal(next, unhex(t, m.Next.State)) {
		t.Fatalf("state after the sale %x, fixture %s", next, m.Next.State)
	}
}
