package vm

import (
	"math/big"
	"regexp"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	arklib "github.com/arkade-os/arkd/pkg/ark-lib"
	"github.com/arkade-os/arkd/pkg/ark-lib/asset"
	"github.com/btcsuite/btcd/btcec/v2"
	"github.com/btcsuite/btcd/txscript/v2"
	"github.com/btcsuite/btcd/wire/v2"
)

func TestOfferExitRequirements(t *testing.T) {
	w := load(t)
	delay, err := arklib.BIP68Sequence(vmtest.ExitDelay)
	if err != nil {
		t.Fatal(err)
	}
	leaf := w.offer.Leaves["exit"]
	tapLeaf := txscript.NewTapLeaf(leaf.LeafVersion, leaf.Script)
	prev := vmtest.CreatingTx(t, w.offer.PkScript, carrier+w.price, 0)
	coin := prev.TxOut[0]
	fetcher := txscript.NewCannedPrevOutputFetcher(coin.PkScript, coin.Value)
	check := func(t *testing.T, sequence uint32, signer *btcec.PrivateKey) error {
		t.Helper()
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
	for _, row := range []struct {
		name     string
		sequence uint32
		signer   *btcec.PrivateKey
		want     txscript.ErrorCode
	}{
		{"exit delay", delay - 1, w.buyer.priv, txscript.ErrUnsatisfiedLockTime},
		{"owner signature", delay, w.stranger.priv, txscript.ErrNullFail},
	} {
		t.Run(row.name, func(t *testing.T) {
			if err := check(t, row.sequence, row.signer); !txscript.IsErrorCode(err, row.want) {
				t.Fatalf("wanted %s, got %v", row.want, err)
			} else {
				t.Logf("REFUSED %s | %s | %v", row.name, row.want, err)
			}
			if err := check(t, delay, w.buyer.priv); err != nil {
				t.Fatalf("honest exit refused: %v", err)
			}
			t.Logf("ACCEPTED %s | honest control", row.name)
		})
	}
}

func (w *world) hatchCase(t *testing.T) heroCase {
	f := w.f
	serial := num(t, f.Hero.Serial)
	return heroCase{
		fn: "hatch", serial: serial, tree: serial, assets: w.heroCoin(serial),
		sheets: [][]byte{unhex(t, f.Hatch.Egg.Sheet)}, states: [][]byte{unhex(t, f.Hatch.Egg.State)},
		witness:   map[string][]byte{"slot": vmtest.ScriptInt(t, 0), "sig": unhex(t, f.Beacon.Signature)},
		clock:     now,
		outs:      []vmtest.Output{{Script: w.heroTree(t, serial).PkScript, Value: heroValue, Assets: w.heroCoin(serial)}},
		outSheets: [][]byte{unhex(t, f.Hatch.Next.Sheet)}, outStates: [][]byte{unhex(t, f.Hatch.Next.State)},
	}
}

var positionRe = regexp.MustCompile(`position=\d+`)

func TestHatchRequirements(t *testing.T) {
	w := load(t)
	serial := num(t, w.f.Hero.Serial)
	beaconSig := unhex(t, w.f.Beacon.Signature)
	withSig := func(c *heroCase, sig []byte) {
		c.witness["sig"] = sig
		c.outSheets[0] = patch(c.outSheets[0], 72, genomeOf(sig, serial)...)
	}
	// Library requires carry no message in the source map; the truncated refusal locates "sig length".
	short := w.hatchCase(t)
	withSig(&short, beaconSig[:len(beaconSig)-1])
	ptx, vin := w.buildHero(t, short)
	err := w.run(ptx, vin, short.clock, 0, "")
	if err == nil || positionRe.FindString(err.Error()) == "" {
		t.Fatalf("a truncated signature was not refused at a script position: %v", err)
	}
	sizeCheck := positionRe.FindString(err.Error())
	p, _ := new(big.Int).SetString("1a0111ea397fe69a4b1ba7b6434bacd764774b84f38512bf6730d2a0f6b0f6241eabfffeb153ffffb9feffffffffaaab", 16)
	x := new(big.Int).SetBytes(patch(beaconSig, 0, beaconSig[0]&0x1f))
	xPlusP := x.Add(x, p).FillBytes(make([]byte, len(beaconSig)))
	if xPlusP[0]&0xe0 != 0 {
		t.Fatal("x + p does not fit the compressed coordinate")
	}
	xPlusP[0] |= beaconSig[0] & 0xe0
	bred := func(c *heroCase) {
		c.sheets[0] = patch(c.sheets[0], 104, cat(le(base+1, 8), le(base+2, 8), le(1, 2))...)
		c.outSheets[0] = patch(c.outSheets[0], 104, c.sheets[0][104:]...)
	}
	sixteen := func(c *heroCase) {
		c.assets = w.heroCoin(serial, w.bags(15)...)
		c.outs[0].Assets = c.assets
	}
	seventeenth := func(c *heroCase) {
		sixteen(c)
		c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 0})
		c.groups = asset.Packet{issue(1, 5)}
	}

	w.runHero(t, func() heroCase { return w.hatchCase(t) }, []heroRow{
		{"U1", "a 49-byte signature, its genome ground from the extra byte", func(c *heroCase) {
			withSig(c, cat(beaconSig, []byte{0x2a}))
		}, "Quicknet.verify(", []string{"OP_NUMEQUALVERIFY", sizeCheck + ":"}},
		{"U1h", "honest: the 48-byte signature", func(c *heroCase) { withSig(c, beaconSig) }, "", nil},
		{"U7", "a bred egg (sire, dam, generation 1) hatches by the beacon", bred, "first generation", nil},
		{"U7h", "honest: the first-generation egg", nil, "", nil},
		{"U9", "sixteen groups kept, a seventeenth issues", seventeenth, "at most 16 asset groups", nil},
		{"U9h", "honest: sixteen groups kept", sixteen, "", nil},
		{"X1", "x coordinate re-encoded as x + p", func(c *heroCase) { withSig(c, xPlusP) }, "Quicknet.verify(", []string{"OP_CHECKSIGFROMSTACK"}},
	})
}

func TestTransferRequirements(t *testing.T) {
	w := load(t)
	f := w.f
	serial := num(t, f.Hero.Serial)
	notAfter := num(t, f.Transfer.NotAfter)
	idleSheet, idleState := unhex(t, f.Hero.Idle.Sheet), unhex(t, f.Hero.Idle.State)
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
	inMode := func(mode byte) func(*heroCase) {
		return func(c *heroCase) {
			c.states[0] = patch(idleState, 31, mode)
			c.outStates[0] = patch(c.outStates[0], 31, mode)
		}
	}
	toProgram := func(program []byte) func(*heroCase) {
		return func(c *heroCase) {
			c.witness["program"], c.witness["card"] = program, w.card(t, w.receiver, program)
			c.witness["sig"] = vmtest.SignBIP340(t, w.owner.priv, w.transferDigest(w.worldID, serial, 5, w.receiver.pub, program, notAfter))
			c.outSheets = [][]byte{cat(le(serial, 8), w.receiver.pub, program, idleSheet[72:])}
		}
	}

	w.runHero(t, start, []heroRow{
		{"U3", "a hero in a session moves, records otherwise honest", inMode(2), "idle", nil},
		{"U3h", "honest: the same hero idle", inMode(0), "", nil},
		{"U10", "a 31-byte program both parties signed, leaving a 121-byte sheet", toProgram(w.receiver.program[:31]), "key and program are 32 bytes", nil},
		{"U10h", "honest: the 32-byte program, signed the same way", toProgram(w.receiver.program), "", nil},
	})
}

func TestRenewRequirements(t *testing.T) {
	w := load(t)
	f := w.f
	serial := num(t, f.Hero.Serial)
	idleSheet, idleState := unhex(t, f.Hero.Idle.Sheet), unhex(t, f.Hero.Idle.State)
	other := sheet(base+99, w.stranger.pub, w.stranger.program, make([]byte, 32), 0, 0, 0)
	otherState := patch(idleState, 0, le(base+99, 8)...)
	second := func(sheets [][]byte) func(*heroCase) {
		return func(c *heroCase) {
			c.lead = []vmtest.Input{{Script: otherScript, Value: 1000}}
			c.outs = append([]vmtest.Output{{Script: otherScript, Value: 1000}}, c.outs...)
			c.outSheets, c.outStates = sheets, [][]byte{otherState, idleState}
		}
	}
	w.runHero(t, func() heroCase {
		return heroCase{
			fn: "renew", serial: serial, tree: serial, assets: w.heroCoin(serial),
			sheets: [][]byte{idleSheet}, states: [][]byte{idleState},
			witness: map[string][]byte{"sig": {}}, signer: w.owner.priv,
			clock: now, expiry: now + 3600, proof: true, message: register,
			outs:      []vmtest.Output{{Script: w.heroTree(t, serial).PkScript, Value: heroValue, Assets: w.heroCoin(serial)}},
			outSheets: [][]byte{idleSheet}, outStates: [][]byte{idleState},
		}
	}, []heroRow{
		{"U8", "hero second, its state second, its sheet first", second([][]byte{idleSheet, other}), "sheet at my output's position", nil},
		{"U8h", "honest: its sheet second too", second([][]byte{other, idleSheet}), "", nil},
	})
}

func TestSummonRequirements(t *testing.T) {
	w := load(t)
	ctrl, seq, gen0, one := w.ctrl, w.seq, w.gen0, int64(1)
	w.runSummon(t, func() summonCase { return w.fixtureSummon(t) }, []summonRow{
		{"U4", "a second HERO_CTRL unit minted to output 2, the lane keeps its one", func(c *summonCase) {
			c.outs[2].Assets = w.assets(ctrl, one)
		}, "control kept", ""},
		{"U5", "four GEN0 minted to output 2, the lane keeps gen0Now - 1", func(c *summonCase) {
			c.outs[2].Assets = w.assets(gen0, int64(5))
		}, "one first-generation unit burned", ""},
		{"U6", "the burned SEQ unit paid to output 2 instead", func(c *summonCase) {
			c.outs[2].Assets = w.assets(seq, one)
		}, "one counter burned", ""},
		{"U4h/U5h/U6h", "honest: output 2 carries no lane asset", nil, "", ""},
	})
}
