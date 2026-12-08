package vm

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"maps"
	"math/big"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/arkade-os/arkd/pkg/ark-lib/asset"
	"github.com/arkade-os/arkd/pkg/ark-lib/extension"
	"github.com/arkade-os/emulator/pkg/arkade"
	"github.com/btcsuite/btcd/btcec/v2"
	"github.com/btcsuite/btcd/btcec/v2/schnorr"
	"github.com/btcsuite/btcd/chainhash/v2"
	"github.com/btcsuite/btcd/psbt/v2"
	"github.com/btcsuite/btcd/txscript/v2"
	"github.com/btcsuite/btcd/wire/v2"
)

const (
	base            = int64(1) << 32
	carrier         = 330
	heroValue       = carrier + 5000
	laneValue       = 1000
	now             = 1_850_000_000
	heroRenewWindow = 43_200
	maxSession      = 21_600
	breedPrice      = 2_000
	register        = `{"type":"register","onchain_output_indexes":[]}`
	pending         = `{"type":"get-pending-tx"}`
	witnessWidth    = "bytes32 witness width"
)

type recordJSON struct {
	Sheet string `json:"sheet"`
	State string `json:"state"`
}

type sessionTerms struct {
	Module, Terms                string
	Stake, Death, Energy, Length int64
}

type sessionFixture struct {
	T, RenewWindow, NotAfter int64
	Terms                    sessionTerms
	Idle                     recordJSON
	Entry                    struct {
		Digest, Sig, State, Cleared, Roll string
	}
	Pair struct {
		Serial, AcceptTerms           string
		Idle                          recordJSON
		Nonce, Expiry, AcceptNotAfter int64
		OrderDigest, AcceptDigest     string
		OrderSig, AcceptSig           string
		OrderState, AcceptState       string
		OrderCleared, AcceptCleared   string
		OrderRoll, AcceptRoll         string
	}
}

type fixtureJSON struct {
	WorldID string            `json:"worldId"`
	Assets  map[string]uint16 `json:"assets"`
	Keys    map[string]struct {
		Priv    string `json:"priv"`
		Pub     string `json:"pub"`
		Program string `json:"program"`
	} `json:"keys"`
	Beacon struct {
		Genesis   int64             `json:"genesis"`
		Period    int64             `json:"period"`
		Round     int64             `json:"round"`
		Signature string            `json:"signature"`
		PK        map[string]string `json:"pk"`
	} `json:"beacon"`
	Hero struct {
		Serial  string     `json:"serial"`
		Idle    recordJSON `json:"idle"`
		Session recordJSON `json:"session"`
	} `json:"hero"`
	Sessions sessionFixture `json:"sessions"`
	Transfer struct {
		NotAfter string     `json:"notAfter"`
		Digest   string     `json:"digest"`
		OwnerSig string     `json:"ownerSig"`
		Card     string     `json:"card"`
		Next     recordJSON `json:"next"`
	} `json:"transfer"`
	Hatch struct {
		Egg  recordJSON `json:"egg"`
		Seed string     `json:"seed"`
		Next recordJSON `json:"next"`
	} `json:"hatch"`
	Summon struct {
		LaneID    string     `json:"laneId"`
		SeqSupply string     `json:"seqSupply"`
		SeqNow    string     `json:"seqNow"`
		Gen0Now   string     `json:"gen0Now"`
		Price     string     `json:"price"`
		Carrier   string     `json:"carrier"`
		LeadMin   int64      `json:"leadMin"`
		LeadMax   int64      `json:"leadMax"`
		Round     string     `json:"round"`
		Serial    string     `json:"serial"`
		Card      string     `json:"card"`
		Egg       recordJSON `json:"egg"`
	} `json:"summon"`
}

type party struct {
	priv         *btcec.PrivateKey
	pub, program []byte
}

type world struct {
	f                                           fixtureJSON
	worldID                                     []byte
	emu                                         *btcec.PrivateKey
	server                                      *btcec.PublicKey
	hero, ctrl, seq, gen0, bag                  asset.AssetId
	owner, receiver, stranger, publisher, buyer party
	heroArt, laneArt, offerArt, vaultArt        *vmtest.Artifact
	buyOfferArt                                 *vmtest.Artifact
	heroes                                      map[string]*vmtest.Instance
	lanes                                       map[string]*vmtest.Instance
	offer, vault                                *vmtest.Instance
	price                                       int64
}

var (
	once   sync.Once
	shared *world
)

func load(t *testing.T) *world {
	t.Helper()
	once.Do(func() { shared = newWorld(t) })
	if shared == nil {
		t.Fatal("world failed to load")
	}
	return shared
}

func newWorld(t *testing.T) *world {
	raw, err := os.ReadFile("testdata/kernel.json")
	if err != nil {
		t.Fatal(err)
	}
	w := &world{heroes: map[string]*vmtest.Instance{}, lanes: map[string]*vmtest.Instance{}}
	if err := json.Unmarshal(raw, &w.f); err != nil {
		t.Fatal(err)
	}
	w.worldID = unhex(t, w.f.WorldID)
	if w.f.Sessions.RenewWindow != heroRenewWindow {
		t.Fatal("fixture renewal window differs from the Go harness")
	}
	w.emu, w.server = vmtest.FixedPrivateKey(2), vmtest.FixedPrivateKey(1).PubKey()
	genesis := chainhash.Hash(sha256.Sum256([]byte("vm-table/genesis")))
	id := func(name string) asset.AssetId {
		gidx, ok := w.f.Assets[name]
		if !ok {
			t.Fatalf("fixture lists no asset %q", name)
		}
		return asset.AssetId{Txid: genesis, Index: gidx}
	}
	w.hero, w.ctrl, w.seq, w.gen0 = id("hero"), id("heroCtrl"), id("seq"), id("gen0")
	w.bag = asset.AssetId{Txid: chainhash.Hash(sha256.Sum256([]byte("vm-table/bag"))), Index: 0}
	who := func(name string) party {
		k := w.f.Keys[name]
		priv, _ := btcec.PrivKeyFromBytes(unhex(t, k.Priv))
		if !bytes.Equal(schnorr.SerializePubKey(priv.PubKey()), unhex(t, k.Pub)) {
			t.Fatalf("fixture key %s: pub does not match priv", name)
		}
		return party{priv, unhex(t, k.Pub), unhex(t, k.Program)}
	}
	w.owner, w.receiver, w.stranger, w.publisher, w.buyer = who("owner"), who("receiver"), who("stranger"), who("publisher"), who("buyer")
	w.price = num(t, w.f.Summon.Price)

	w.heroArt = vmtest.Compile(t, "../../contracts/kernel/hero.ark")
	w.laneArt = vmtest.Compile(t, "../../contracts/kernel/mint_lane.ark")
	w.offerArt = vmtest.Compile(t, "../../contracts/kernel/offer.ark")
	w.vaultArt = vmtest.Compile(t, "../../contracts/kernel/genesis_vault.ark")
	w.buyOfferArt = vmtest.Compile(t, "../../contracts/kernel/buy_offer.ark")
	w.offer = w.offerFor(t, w.buyer.pub, w.buyer.program)
	w.vault = vmtest.Tree(t, w.vaultArt, map[string][]byte{"publisherKey": w.publisher.pub}, w.server, w.emu.PubKey())
	return w
}

func (w *world) offerFor(t *testing.T, key, program []byte) *vmtest.Instance {
	values := map[string][]byte{"ownerKey": key, "ownerProgram": program}
	vmtest.PutAssetID(t, values, "heroAsset", w.hero)
	return vmtest.Tree(t, w.offerArt, values, w.server, w.emu.PubKey())
}

func (w *world) bidFor(t *testing.T, terms []byte, buyer party) *vmtest.Instance {
	values := map[string][]byte{"bid": terms, "buyerKey": buyer.pub, "buyerProgram": buyer.program}
	vmtest.PutAssetID(t, values, "heroAsset", w.hero)
	return vmtest.Tree(t, w.buyOfferArt, values, w.server, w.emu.PubKey())
}

func bidTerms(serial, maxPrice, notAfter int64) []byte {
	return cat(le(serial, 8), le(maxPrice, 8), le(notAfter, 5), make([]byte, 11))
}

// bidPieces is BuyOffer.buy either side of the buyer's program, key and bid, in that order.
func (w *world) bidPieces(t *testing.T) map[string][]byte {
	terms := bidTerms(base+1, 50_000, now+3_600)
	script := w.bidFor(t, terms, w.buyer).Scripts["buy"]
	at := []int{bytes.Index(script, w.buyer.program), bytes.Index(script, w.buyer.pub), bytes.Index(script, terms)}
	for _, value := range [][]byte{w.buyer.program, w.buyer.pub, terms} {
		if bytes.Count(script, value) != 1 {
			t.Fatal("BuyOffer.buy must hold the buyer's program, key and bid once each")
		}
	}
	if at[0] < 0 || at[1] < at[0]+32 || at[2] < at[1]+32 {
		t.Fatal("BuyOffer.buy must hold the buyer's program, then the key, then the bid")
	}
	return map[string][]byte{
		"bidPre": script[:at[0]], "bidMid": script[at[0]+32 : at[1]], "bidTail": script[at[1]+32 : at[2]], "bidSuf": script[at[2]+32:],
	}
}

func (w *world) heroTree(t *testing.T, serial int64) *vmtest.Instance {
	return w.heroTreeIn(t, w.worldID, w.hero, serial, w.server)
}

// heroTreeIn is one world's Hero tree under the given signer key.
func (w *world) heroTreeIn(t *testing.T, worldID []byte, heroAsset asset.AssetId, serial int64, server *btcec.PublicKey) *vmtest.Instance {
	key := fmt.Sprintf("%x/%x/%d/%d/%x", worldID, heroAsset.Txid, heroAsset.Index, serial, server.SerializeCompressed())
	if inst, ok := w.heroes[key]; ok {
		return inst
	}
	values := map[string][]byte{
		"worldId": worldID, "serial": le(serial, 32), "engageHash": make([]byte, 32),
		"renewWindow": vmtest.ScriptInt(t, heroRenewWindow), "breedHash": make([]byte, 32),
	}
	maps.Copy(values, w.bidPieces(t))
	vmtest.PutAssetID(t, values, "heroAsset", heroAsset)
	vmtest.PutAssetID(t, values, "seqAsset", w.seq)
	beaconKey := make([]byte, 128)
	for i, coord := range []string{"xC1", "xC0", "yC1", "yC0"} {
		n, ok := new(big.Int).SetString(w.f.Beacon.PK[coord], 10)
		if !ok {
			t.Fatalf("beacon pk %s", coord)
		}
		n.FillBytes(beaconKey[i*32 : (i+1)*32])
	}
	values["beaconKey"] = beaconKey
	first := vmtest.Tree(t, w.heroArt, values, server, w.emu.PubKey())
	engageHash := arkade.ArkadeScriptHash(first.Scripts["engage"])
	breedHash := arkade.ArkadeScriptHash(first.Scripts["breed"])
	values["engageHash"], values["breedHash"] = engageHash, breedHash
	inst := vmtest.Tree(t, w.heroArt, values, server, w.emu.PubKey())
	if !bytes.Equal(arkade.ArkadeScriptHash(inst.Scripts["engage"]), engageHash) {
		t.Fatal("engage hash changed after instantiation")
	}
	if !bytes.Equal(arkade.ArkadeScriptHash(inst.Scripts["breed"]), breedHash) {
		t.Fatal("breed hash changed after instantiation")
	}
	w.heroes[key] = inst
	return inst
}

// laneConstants derives heroKey, heroSiblings, heroLeafPre and heroLeafSuf from serial's Hero tree.
func (w *world) laneConstants(t *testing.T, serial int64) map[string][]byte {
	inst := w.heroTree(t, serial)
	leaf := inst.Leaves["tag"].Script
	at := bytes.Index(leaf, le(serial, 32))
	if at < 0 || bytes.LastIndex(leaf, le(serial, 32)) != at {
		t.Fatalf("serial %d appears %d times in the tag leaf", serial, bytes.Count(leaf, le(serial, 32)))
	}
	var pre bytes.Buffer
	pre.WriteByte(byte(txscript.BaseLeafVersion))
	if err := wire.WriteVarInt(&pre, 0, uint64(len(leaf))); err != nil {
		t.Fatal(err)
	}
	pre.Write(leaf[:at])
	return map[string][]byte{
		"heroKey":      schnorr.SerializePubKey(inst.InternalKey),
		"heroSiblings": inst.MerklePath(t, "tag"),
		"heroLeafPre":  pre.Bytes(),
		"heroLeafSuf":  bytes.Clone(leaf[at+32:]),
	}
}

// source is the one world a lane takes immigrants from: its HERO asset, the hash of its Hero.retire
// and the serials it mints. noSource's range is empty, so no serial is one a source mints.
type source struct {
	hero        asset.AssetId
	retire      []byte
	floor, ceil int64
}

func noSource() source { return source{retire: make([]byte, 32), floor: 1, ceil: 0} }

func (w *world) lane(t *testing.T, laneID, supply int64) *vmtest.Instance {
	return w.laneFrom(t, laneID, supply, noSource())
}

func (w *world) laneFrom(t *testing.T, laneID, supply int64, src source) *vmtest.Instance {
	key := fmt.Sprintf("%d/%d/%x/%d/%x/%d/%d", laneID, supply, src.hero.Txid, src.hero.Index, src.retire, src.floor, src.ceil)
	if inst, ok := w.lanes[key]; ok {
		return inst
	}
	inst := w.laneWithArtifact(t, w.laneArt, laneID, supply, src)
	w.lanes[key] = inst
	return inst
}

func (w *world) laneWithArtifact(t *testing.T, art *vmtest.Artifact, laneID, supply int64, src source) *vmtest.Instance {
	t.Helper()
	values := w.laneConstants(t, base)
	for name, id := range map[string]asset.AssetId{"heroAsset": w.hero, "heroCtrl": w.ctrl, "seqAsset": w.seq, "gen0Asset": w.gen0} {
		vmtest.PutAssetID(t, values, name, id)
	}
	values["worldId"] = w.worldID
	values["laneId"] = vmtest.ScriptInt(t, laneID)
	values["seqSupply"] = vmtest.ScriptInt(t, supply)
	values["treasury"] = w.publisher.program
	values["price"] = vmtest.ScriptInt(t, w.price)
	values["publisher"] = w.publisher.pub
	values["beaconGenesis"] = vmtest.ScriptInt(t, w.f.Beacon.Genesis)
	values["beaconPeriod"] = vmtest.ScriptInt(t, w.f.Beacon.Period)
	values["breedHash"] = arkade.ArkadeScriptHash(w.heroTree(t, base).Scripts["breed"])
	values["breedPrice"] = vmtest.ScriptInt(t, breedPrice)
	maps.Copy(values, w.offerPieces(t))
	vmtest.PutAssetID(t, values, "srcHero", src.hero)
	values["srcRetire"] = src.retire
	values["srcFloor"] = vmtest.ScriptInt(t, src.floor)
	values["srcCeil"] = vmtest.ScriptInt(t, src.ceil)
	return vmtest.Tree(t, art, values, w.server, w.emu.PubKey())
}

// offerPieces is Offer.summon either side of the funder's key and program.
func (w *world) offerPieces(t *testing.T) map[string][]byte {
	script := w.offer.Scripts["summon"]
	key, program := bytes.Index(script, w.buyer.pub), bytes.Index(script, w.buyer.program)
	if bytes.Count(script, w.buyer.pub) != 1 || bytes.Count(script, w.buyer.program) != 1 || key < 0 || program < key+32 {
		t.Fatal("Offer.summon must hold the funder's key, then the program, once each")
	}
	return map[string][]byte{"offerPre": script[:key], "offerMid": script[key+32 : program], "offerSuf": script[program+32:]}
}

func (w *world) due(round int64) int64 { return w.f.Beacon.Genesis + (round-1)*w.f.Beacon.Period }

func (w *world) run(ptx *psbt.Packet, vin int, clock, expiry int64, message string) error {
	options := []arkade.ExecuteOption{vmtest.WithClock(clock)}
	if expiry != 0 {
		options = append(options, arkade.WithExpiry(expiry))
	}
	if message != "" {
		options = append(options, arkade.WithIntentMessage(message))
	}
	return vmtest.Execute(ptx, w.emu.PubKey(), vin, options...)
}

func digest(kind byte, body ...[]byte) []byte {
	sum := sha256.Sum256(cat(append([][]byte{[]byte("arkade-heroes"), {kind}}, body...)...))
	return sum[:]
}

func (w *world) transferDigest(worldID []byte, serial int64, seq uint32, key, program []byte, notAfter int64) []byte {
	return digest(0, worldID, []byte{1}, le(serial, 8), le(int64(seq), 4), key, program, le(notAfter, 5))
}

func (w *world) card(t *testing.T, signer party, program []byte) []byte {
	return vmtest.SignBIP340(t, signer.priv, digest(2, w.worldID, program))
}

func sheet(serial int64, key, program, genome []byte, sire, dam int64, generation int64) []byte {
	return cat(le(serial, 8), key, program, genome, le(sire, 8), le(dam, 8), le(generation, 2))
}

func eggSheet(serial int64, key, program []byte) []byte {
	return sheet(serial, key, program, make([]byte, 32), 0, 0, 0)
}

func eggState(serial, round int64) []byte {
	return cat(le(serial, 8), make([]byte, 12), []byte{7}, make([]byte, 10), []byte{1}, le(round, 8), make([]byte, 71))
}

func genomeOf(sig []byte, serial int64) []byte {
	seed := sha256.Sum256(cat(sig, le(serial, 8)))
	genome := make([]byte, 32)
	for i, b := range seed {
		genome[i] = b % 52
	}
	return genome
}

func patch(record []byte, offset int, value ...byte) []byte {
	out := bytes.Clone(record)
	copy(out[offset:], value)
	return out
}

func packets(sheets, states, rolls [][]byte, bound ...[]byte) []extension.Packet {
	var out []extension.Packet
	for i, records := range [][][]byte{sheets, states, rolls, bound} {
		if records != nil {
			out = append(out, extension.UnknownPacket{PacketType: uint8(72 + i), Data: cat(records...)})
		}
	}
	return out
}

func entryBound(state []byte) int64 {
	return int64(binary.LittleEndian.Uint32(state[105:])) + maxSession + heroRenewWindow
}

func roll(serial int64, fill byte) []byte {
	return cat(le(serial, 8), []byte{0}, bytes.Repeat([]byte{fill}, 87))
}

func p2tr(program []byte) []byte { return append([]byte{0x51, 0x20}, program...) }

func le(v int64, n int) []byte {
	b := make([]byte, max(n, 8))
	binary.LittleEndian.PutUint64(b, uint64(v))
	return b[:n]
}

func cat(parts ...[]byte) []byte { return bytes.Join(parts, nil) }

func unhex(t *testing.T, s string) []byte {
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func num(t *testing.T, s string) int64 {
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func (w *world) assets(pairs ...any) []vmtest.Asset {
	var out []vmtest.Asset
	for i := 0; i < len(pairs); i += 2 {
		if amount := pairs[i+1].(int64); amount > 0 {
			out = append(out, vmtest.Asset{ID: pairs[i].(asset.AssetId), Amount: uint64(amount)})
		}
	}
	return out
}

var otherScript = p2tr(bytes.Repeat([]byte{7}, 32))

func (w *world) bags(n int) []vmtest.Asset {
	out := make([]vmtest.Asset, n)
	for i := range out {
		out[i] = vmtest.Asset{ID: asset.AssetId{Txid: w.bag.Txid, Index: uint16(i + 1)}, Amount: 10}
	}
	return out
}

// issue is a fresh issuance of amount units to vout.
func issue(vout uint16, amount uint64) asset.AssetGroup {
	return asset.AssetGroup{Outputs: []asset.AssetOutput{{Type: asset.AssetOutputTypeLocal, Vout: vout, Amount: amount}}}
}

// verdict is one input's expected outcome in a row: "" accepted, else the refusing statement.
type verdict struct {
	inst *vmtest.Instance
	fn   string
	vin  int
	want string
	vm   []string
}

func (w *world) check(t *testing.T, id string, ptx *psbt.Packet, clock, expiry int64, message string, verdicts ...verdict) {
	t.Helper()
	for _, v := range verdicts {
		t.Run(fmt.Sprintf("%s.%s@%d", v.inst.Contract.Name, v.fn, v.vin), func(t *testing.T) {
			err := w.run(ptx, v.vin, clock, expiry, message)
			outcome := "accepted"
			if err != nil {
				site, locateErr := vmtest.Locate(err, v.inst, v.fn)
				outcome = fmt.Sprint(site, " | ", err, locateErr)
				if locateErr == nil {
					fired[fmt.Sprintf("%s.%s#%d", v.inst.Contract.Name, v.fn, site.Index)] = true
				}
			}
			t.Logf("ROW %s | %s.%s vin %d | want %q | %s", id, v.inst.Contract.Name, v.fn, v.vin, v.want, outcome)
			if v.want == witnessWidth {
				vmtest.Require(t, err, "OP_EQUALVERIFY failed")
				_, locateErr := vmtest.Locate(err, v.inst, v.fn)
				if locateErr == nil || !strings.Contains(locateErr.Error(), "outside the source map") {
					t.Fatalf("wanted failure in the compiler's witness preamble: %v", err)
				}
				return
			}
			vmtest.RequireAt(t, err, v.inst, v.fn, v.want, v.vm...)
		})
	}
}

var fired = map[string]bool{}

// TestMain lists, under -v, every require no row made refuse; each inlined copy counts separately.
func TestMain(m *testing.M) {
	code := m.Run()
	if testing.Verbose() && shared != nil {
		for _, art := range []*vmtest.Artifact{shared.heroArt, shared.laneArt, shared.offerArt, shared.vaultArt, fundArt, shared.buyOfferArt} {
			if art == nil {
				continue
			}
			for _, function := range art.Functions {
				for _, site := range art.Statements(function.Name) {
					if site.Message != "" && !fired[fmt.Sprintf("%s.%s#%d", art.Name, function.Name, site.Index)] {
						fmt.Printf("UNFIRED %s.%s L%d %q\n", art.Name, function.Name, site.Line, site.Message)
					}
				}
			}
		}
	}
	os.Exit(code)
}
