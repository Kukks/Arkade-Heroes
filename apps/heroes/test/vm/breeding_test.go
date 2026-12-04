package vm

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/arkade-os/arkd/pkg/ark-lib/asset"
	"github.com/btcsuite/btcd/btcec/v2/schnorr"
	"github.com/btcsuite/btcd/psbt/v2"
)

type breedingCaseJSON struct {
	Name            string
	Kin, Generation int64
	Dam, Sire       struct {
		Serial string
		recordJSON
	}
	T, Round, Fee, StudFee, NotAfter, Expiry int64
	Digest, Sig, StudDigest, StudSig         string
	Sheets, States                           []string
	Roll                                     string
	Hatch                                    recordJSON
	Swapped, Unkin                           string
}

type breedingJSON struct {
	Lane struct {
		LaneID, SeqSupply, SeqNow, Gen0Now, BreedPrice, Egg string
	}
	Cases []breedingCaseJSON
}

var (
	breedingOnce sync.Once
	breedingFix  *breedingJSON
)

func (w *world) breedingCase(t *testing.T, name string) (*breedingJSON, breedingCaseJSON) {
	t.Helper()
	breedingOnce.Do(func() {
		raw, err := os.ReadFile("testdata/breeding.json")
		if err != nil {
			t.Fatal(err)
		}
		var f breedingJSON
		if err := json.Unmarshal(raw, &f); err != nil {
			t.Fatal(err)
		}
		breedingFix = &f
	})
	if breedingFix == nil {
		t.Fatal("breeding fixture failed to load")
	}
	for _, c := range breedingFix.Cases {
		if c.Name == name {
			return breedingFix, c
		}
	}
	t.Fatalf("no breeding case %q", name)
	return nil, breedingCaseJSON{}
}

// breedTerms is what the dam's owner signs.
type breedTerms struct {
	dam, seq, sire                int64
	sireSheet                     []byte
	round, fee, studFee, notAfter int64
}

func (w *world) breedDigest(b breedTerms) []byte {
	h := sha256.Sum256(b.sireSheet)
	return digest(0, w.worldID, []byte{19}, le(b.dam, 8), le(b.seq, 4), le(b.sire, 8), h[:],
		le(b.round, 8), le(b.fee, 8), le(b.studFee, 8), le(b.notAfter, 5))
}

func (w *world) studDigest(sire, epoch, studFee, expiry int64) []byte {
	return digest(0, w.worldID, []byte{20}, le(sire, 8), le(epoch, 2), le(studFee, 8), le(expiry, 5))
}

func hexes(t *testing.T, s []string) [][]byte {
	out := make([][]byte, len(s))
	for i, h := range s {
		out[i] = unhex(t, h)
	}
	return out
}

const skip = "-"

// breedCase is a breeding: roles 0 dam (breed), 1 sire (mate), 2 lane (spawn), spent in order;
// a parent's coin carries its sheet and state, nil for no packets at all.
type breedCase struct {
	dam, sire, egg        int64
	sireEpoch             int64
	terms                 breedTerms
	parents               [2][2][]byte
	in                    [3]vmtest.Input
	fn                    [3]string
	witness               [3]map[string][]byte
	order                 []int
	extra                 []vmtest.Input
	outs                  []vmtest.Output
	sheets, states, rolls [][]byte
	groups                asset.Packet
	proof                 bool
	message               string
	clock                 int64
}

type breedRow struct {
	id, name           string
	mutate             func(*breedCase)
	breed, mate, spawn string // "" accepted, skip unchecked, else the refusing require, "|" then VM text
}

func (w *world) breeding(t *testing.T, name string) breedCase {
	f, j := w.breedingCase(t, name)
	laneID, supply, seqNow, gen0Now := num(t, f.Lane.LaneID), num(t, f.Lane.SeqSupply), num(t, f.Lane.SeqNow), num(t, f.Lane.Gen0Now)
	if num(t, f.Lane.BreedPrice) != breedPrice || j.Fee != breedPrice {
		t.Fatal("fixture breed price differs from the Go harness")
	}
	dam, sire, egg := num(t, j.Dam.Serial), num(t, j.Sire.Serial), num(t, f.Lane.Egg)
	damSheet, damState, sireSheet, sireState := unhex(t, j.Dam.Sheet), unhex(t, j.Dam.State), unhex(t, j.Sire.Sheet), unhex(t, j.Sire.State)
	lane, eggTree := w.lane(t, laneID, supply), w.heroTree(t, egg)
	c := breedCase{
		dam: dam, sire: sire, egg: egg, sireEpoch: int64(binary.LittleEndian.Uint16(sireState[25:27])),
		terms:   breedTerms{dam, int64(binary.LittleEndian.Uint32(damState[21:25])), sire, sireSheet, j.Round, j.Fee, j.StudFee, j.NotAfter},
		parents: [2][2][]byte{{damSheet, damState}, {sireSheet, sireState}},
		in: [3]vmtest.Input{
			{Instance: w.heroTree(t, dam), Value: heroValue, Assets: w.heroCoin(dam)},
			{Instance: w.heroTree(t, sire), Value: heroValue, Assets: w.heroCoin(sire)},
			{Instance: lane, Value: laneValue, Assets: w.assets(w.ctrl, int64(1), w.seq, seqNow, w.gen0, gen0Now)},
		},
		fn: [3]string{"breed", "mate", "spawn"},
		witness: [3]map[string][]byte{{
			"slot": {}, "sireSlot": {}, "c": vmtest.ScriptInt(t, egg), "t": vmtest.ScriptInt(t, j.T),
			"round": vmtest.ScriptInt(t, j.Round), "fee": vmtest.ScriptInt(t, j.Fee), "studFee": vmtest.ScriptInt(t, j.StudFee),
			"notAfter": vmtest.ScriptInt(t, j.NotAfter), "sig": unhex(t, j.Sig),
			"expiry": vmtest.ScriptInt(t, j.Expiry), "studSig": unhex(t, j.StudSig),
		}, nil, {"qPar": {eggTree.Parity()}}},
		order: []int{0, 1, 2},
		outs: []vmtest.Output{
			w.heroOutput(t, dam, heroValue-j.Fee-j.StudFee-carrier),
			w.heroOutput(t, sire, heroValue),
			w.heroOutput(t, egg, carrier),
			{Script: lane.PkScript, Value: laneValue, Assets: w.assets(w.ctrl, int64(1), w.seq, seqNow-1, w.gen0, gen0Now)},
			{Script: p2tr(w.publisher.program), Value: j.Fee},
		},
		sheets: hexes(t, j.Sheets), states: hexes(t, j.States), rolls: [][]byte{unhex(t, j.Roll)},
		clock: j.T,
	}
	if j.StudFee > 0 {
		c.outs = append(c.outs, vmtest.Output{Script: p2tr(sireSheet[40:72]), Value: j.StudFee})
	}
	return c
}

func (w *world) buildBreeding(t *testing.T, c breedCase) (*psbt.Packet, [3]int) {
	arts := [3]*vmtest.Artifact{w.heroArt, w.heroArt, w.laneArt}
	vins := [3]int{-1, -1, -1}
	var inputs []vmtest.Input
	for p, r := range c.order {
		in := c.in[r]
		in.Function, in.Witness = c.fn[r], arts[r].Witness(t, c.fn[r], c.witness[r])
		if r < 2 && c.parents[r][0] != nil {
			in.Packets = packets(c.parents[r][:1], c.parents[r][1:], nil)
		}
		vins[r] = p
		if c.proof {
			vins[r]++
		}
		inputs = append(inputs, in)
	}
	ptx := vmtest.Tx{
		Proof: c.proof, Inputs: append(inputs, c.extra...), Outputs: c.outs, Groups: c.groups,
		Packets: packets(c.sheets, c.states, c.rolls),
	}.Build(t)
	return ptx, vins
}

func (w *world) runBreeding(t *testing.T, start func() breedCase, rows []breedRow) {
	for _, r := range rows {
		t.Run(r.id+" "+r.name, func(t *testing.T) {
			c := start()
			if r.mutate != nil {
				r.mutate(&c)
			}
			ptx, vins := w.buildBreeding(t, c)
			var verdicts []verdict
			for i, want := range []string{r.breed, r.mate, r.spawn} {
				if want == skip {
					continue
				}
				if vins[i] < 0 {
					t.Fatalf("role %d is not among the inputs", i)
				}
				want, text, found := strings.Cut(want, "|")
				var vm []string
				if found {
					vm = []string{text}
				}
				verdicts = append(verdicts, verdict{c.in[i].Instance, c.fn[i], vins[i], want, vm})
			}
			w.check(t, r.id, ptx, c.clock, c.clock+86_016, c.message, verdicts...)
		})
	}
}

func (w *world) signBreeding(t *testing.T, c *breedCase, signer party, b breedTerms) {
	c.witness[0]["sig"] = vmtest.SignBIP340(t, signer.priv, w.breedDigest(b))
}

func (w *world) offerStud(t *testing.T, c *breedCase, signer party, epoch, studFee, expiry int64) {
	c.witness[0]["expiry"] = vmtest.ScriptInt(t, expiry)
	c.witness[0]["studSig"] = vmtest.SignBIP340(t, signer.priv, w.studDigest(c.sire, epoch, studFee, expiry))
}

func TestBreedingFixtureAgreement(t *testing.T) {
	w := load(t)
	f, _ := w.breedingCase(t, "stud")
	egg := num(t, f.Lane.Egg)
	if egg != base+num(t, f.Lane.LaneID)*base+num(t, f.Lane.SeqSupply)-num(t, f.Lane.SeqNow) {
		t.Fatalf("fixture egg %d is not the lane's next serial", egg)
	}
	verify := func(name string, sig, key, msg []byte) {
		parsed, err := schnorr.ParseSignature(sig)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		pub, err := schnorr.ParsePubKey(key)
		if err != nil || !parsed.Verify(msg, pub) {
			t.Fatalf("%s does not verify: %v", name, err)
		}
	}
	for _, j := range f.Cases {
		c := w.breeding(t, j.Name)
		damSheet, sireSheet := unhex(t, j.Dam.Sheet), unhex(t, j.Sire.Sheet)
		if got := w.breedDigest(c.terms); !bytes.Equal(got, unhex(t, j.Digest)) {
			t.Fatalf("%s: breed digest %x, fixture %s", j.Name, got, j.Digest)
		}
		verify(j.Name+" breeding", unhex(t, j.Sig), damSheet[8:40], unhex(t, j.Digest))
		if !bytes.Equal(damSheet[8:40], sireSheet[8:40]) {
			if got := w.studDigest(c.sire, c.sireEpoch, j.StudFee, j.Expiry); !bytes.Equal(got, unhex(t, j.StudDigest)) {
				t.Fatalf("%s: stud digest %x, fixture %s", j.Name, got, j.StudDigest)
			}
			verify(j.Name+" stud offer", unhex(t, j.StudSig), sireSheet[8:40], unhex(t, j.StudDigest))
		}
		parentGen := func(s []byte) int64 { return int64(binary.LittleEndian.Uint16(s[120:122])) }
		if g := min(max(parentGen(damSheet), parentGen(sireSheet))+1, 65535); g != j.Generation {
			t.Fatalf("%s: child generation %d, fixture %d", j.Name, g, j.Generation)
		}
		wantSheet := sheet(egg, damSheet[8:40], damSheet[40:72], make([]byte, 32), c.sire, c.dam, j.Generation)
		wantState := patch(eggState(egg, j.Round), 20, 0)
		wantRoll := cat(le(egg, 8), []byte{0, byte(j.Kin)}, sireSheet[72:104], damSheet[72:104], make([]byte, 22))
		if !bytes.Equal(c.sheets[2], wantSheet) || !bytes.Equal(c.states[2], wantState) || !bytes.Equal(c.rolls[0], wantRoll) {
			t.Fatalf("%s: egg records differ from the layout breed pins", j.Name)
		}
		if !bytes.Equal(c.sheets[0], damSheet) || !bytes.Equal(c.sheets[1], sireSheet) {
			t.Fatalf("%s: a parent's sheet changed", j.Name)
		}
		hatched := unhex(t, j.Hatch.Sheet)
		if !bytes.Equal(patch(wantSheet, 72, hatched[72:104]...), hatched) {
			t.Fatalf("%s: hatching changes more than the genome", j.Name)
		}
	}
}
