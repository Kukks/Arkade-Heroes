// Package vmtest compiles Arkade contracts with arkadec and runs their Arkade Script
// functions on the emulator's VM, so contract rules can be tested without an operator.
package vmtest

import (
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math/big"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

	arklib "github.com/arkade-os/arkd/pkg/ark-lib"
	"github.com/arkade-os/arkd/pkg/ark-lib/script"
	"github.com/arkade-os/emulator/pkg/arkade"
	"github.com/btcsuite/btcd/btcec/v2"
	"github.com/btcsuite/btcd/btcec/v2/schnorr"
	"github.com/btcsuite/btcd/psbt/v2"
	"github.com/btcsuite/btcd/txscript/v2"
	"github.com/btcsuite/btcd/wire/v2"
)

type Artifact struct {
	Name              string             `json:"contractName"`
	Structs           []StructDefinition `json:"structs"`
	ConstructorInputs []ABIInput         `json:"constructorInputs"`
	Functions         []Function         `json:"functions"`
	Warnings          []string           `json:"warnings"`
	Source            struct {
		Entry string            `json:"entry"`
		Files map[string]string `json:"files"`
	} `json:"source"`
	debug map[string][]sourceEntry
}

type StructDefinition struct {
	Name   string     `json:"name"`
	Fields []ABIInput `json:"fields"`
}

type ABIInput struct {
	Name string `json:"name"`
	Type string `json:"type"`
}

type Function struct {
	Name   string    `json:"name"`
	Arkade *Assembly `json:"arkade"`
	Leaves []Leaf    `json:"leaves"`
}

type Assembly struct {
	Inputs []ABIInput `json:"inputs"`
	ASM    []string   `json:"asm"`
}

type Leaf struct {
	Name string   `json:"name"`
	ASM  []string `json:"asm"`
}

// Instance is a contract deployed under one taproot tree with a leaf per instantiated function.
type Instance struct {
	Contract    *Artifact
	PkScript    []byte
	Scripts     map[string][]byte
	Leaves      map[string]*psbt.TaprootTapLeafScript
	InternalKey *btcec.PublicKey
	OutputKey   *btcec.PublicKey
	offsets     map[string][]int
}

// ExitDelay fills <OPERATOR_EXIT_DELAY> unless the values passed to Instantiate set it.
var ExitDelay = arklib.RelativeLocktime{Type: arklib.LocktimeTypeSecond, Value: 512 * 168}

// Compile runs $ARKADEC (else arkadec on PATH) on source and decodes the artifact.
func Compile(tb testing.TB, source string) *Artifact {
	tb.Helper()

	compiler := os.Getenv("ARKADEC")
	if compiler == "" {
		var err error
		if compiler, err = exec.LookPath("arkadec"); err != nil {
			tb.Fatalf("compiler unavailable; set ARKADEC or put arkadec on PATH: %v", err)
		}
	}
	output := filepath.Join(tb.TempDir(), "artifact.json")
	if combined, err := exec.Command(compiler, source, "-o", output, "--debug").CombinedOutput(); err != nil {
		tb.Fatalf("compile %s: %v\n%s", source, err, combined)
	}

	data, err := os.ReadFile(output)
	if err != nil {
		tb.Fatalf("read artifact: %v", err)
	}
	var contract Artifact
	if err := json.Unmarshal(data, &contract); err != nil {
		tb.Fatalf("decode artifact: %v", err)
	}
	var debug struct {
		Functions map[string]struct {
			SourceMap []sourceEntry `json:"sourceMap"`
		} `json:"functions"`
	}
	if data, err = os.ReadFile(strings.TrimSuffix(output, ".json") + ".debug.json"); err != nil {
		tb.Fatalf("read debug map: %v", err)
	}
	if err := json.Unmarshal(data, &debug); err != nil {
		tb.Fatalf("decode debug map: %v", err)
	}
	contract.debug = map[string][]sourceEntry{}
	for name, function := range debug.Functions {
		contract.debug[name] = function.SourceMap
	}
	if len(contract.Warnings) > 0 {
		tb.Logf("compile %s returned warnings: %v", source, contract.Warnings)
	}
	return &contract
}

// Function returns the named function that has an Arkade Script.
func (a *Artifact) Function(tb testing.TB, name string) *Function {
	tb.Helper()

	for i := range a.Functions {
		if a.Functions[i].Name == name && a.Functions[i].Arkade != nil {
			return &a.Functions[i]
		}
	}
	tb.Fatalf("%s.%s Arkade Script not found", a.Name, name)
	return nil
}

// Instantiate builds one taproot tree over the named leaves, binding values to the
// constructor placeholders, and checks that arkd accepts every leaf. A tapscript-only
// function is its own leaf, with <OPERATOR_KEY> and <OPERATOR_EXIT_DELAY> filled in; a
// tapscript leaf grouped under a function is named by its own name.
func Instantiate(
	tb testing.TB,
	contract *Artifact,
	functions []string,
	values map[string][]byte,
	serverKey, emulatorKey *btcec.PublicKey,
) *Instance {
	tb.Helper()

	instance := &Instance{
		Contract: contract, Scripts: map[string][]byte{}, Leaves: map[string]*psbt.TaprootTapLeafScript{},
		InternalKey: FixedPublicKey(3), offsets: map[string][]int{},
	}
	tapLeaves := make([]txscript.TapLeaf, 0, len(functions))
	for _, name := range functions {
		group, leaf := contract.leaf(tb, name)

		leafValues := make(map[string][]byte, len(values)+3)
		for key, value := range values {
			leafValues[key] = value
		}
		leafValues["OPERATOR_KEY"] = schnorr.SerializePubKey(serverKey)
		if _, ok := leafValues["OPERATOR_EXIT_DELAY"]; !ok {
			sequence, err := arklib.BIP68Sequence(ExitDelay)
			if err != nil {
				tb.Fatalf("exit delay: %v", err)
			}
			leafValues["OPERATOR_EXIT_DELAY"] = ScriptInt(tb, int64(sequence))
		}
		tokens := leaf.ASM
		if group.Arkade != nil {
			arkadeScript := Assemble(tb, group.Arkade.ASM, values)
			instance.Scripts[name] = arkadeScript
			instance.offsets[name] = tokenOffsets(tb, group.Arkade.ASM, values, len(arkadeScript))
			leafValues["EMULATOR_KEY:"+group.Name] = schnorr.SerializePubKey(
				arkade.ComputeArkadeScriptPublicKey(emulatorKey, arkade.ArkadeScriptHash(arkadeScript)),
			)
			tokens = legacyOperatorLeaf(leaf.ASM)
		}
		leafScript := Assemble(tb, tokens, leafValues)
		vtxoScript := &script.TapscriptsVtxoScript{}
		if err := vtxoScript.Decode([]string{hex.EncodeToString(leafScript)}); err != nil {
			tb.Fatalf("decode %s.%s leaf: %v", contract.Name, name, err)
		}
		if err := vtxoScript.Validate(serverKey, arklib.RelativeLocktime{}, true); err != nil {
			tb.Fatalf("arkd rejects %s.%s leaf: %v", contract.Name, name, err)
		}
		tapLeaves = append(tapLeaves, txscript.NewBaseTapLeaf(leafScript))
	}

	tree := txscript.AssembleTaprootScriptTree(tapLeaves...)
	rootHash := tree.RootNode.TapHash()
	instance.OutputKey = txscript.ComputeTaprootOutputKey(instance.InternalKey, rootHash[:])
	pkScript, err := txscript.PayToTaprootScript(instance.OutputKey)
	if err != nil {
		tb.Fatalf("taproot output: %v", err)
	}
	instance.PkScript = pkScript
	for i, name := range functions {
		proof := tree.LeafMerkleProofs[tree.LeafProofIndex[tapLeaves[i].TapHash()]]
		block := proof.ToControlBlock(instance.InternalKey)
		controlBlock, err := block.ToBytes()
		if err != nil {
			tb.Fatalf("control block: %v", err)
		}
		instance.Leaves[name] = &psbt.TaprootTapLeafScript{
			ControlBlock: controlBlock,
			Script:       tapLeaves[i].Script,
			LeafVersion:  txscript.BaseLeafVersion,
		}
	}
	return instance
}

// Tree instantiates every compiled leaf of contract, tapscript leaves included, in artifact order.
func Tree(tb testing.TB, contract *Artifact, values map[string][]byte, serverKey, emulatorKey *btcec.PublicKey) *Instance {
	tb.Helper()

	names := make([]string, 0, len(contract.Functions))
	for _, function := range contract.Functions {
		for _, leaf := range function.Leaves {
			names = append(names, leaf.Name)
		}
	}
	return Instantiate(tb, contract, names, values, serverKey, emulatorKey)
}

// MerklePath is the concatenated sibling hashes from leaf name up to the root.
func (in *Instance) MerklePath(tb testing.TB, name string) []byte {
	tb.Helper()

	leaf, ok := in.Leaves[name]
	if !ok {
		tb.Fatalf("leaf %q not instantiated", name)
	}
	return slices.Clone(leaf.ControlBlock[33:])
}

// Parity is the output key's compressed-encoding prefix, 0x02 or 0x03.
func (in *Instance) Parity() byte {
	return in.OutputKey.SerializeCompressed()[0]
}

func (a *Artifact) leaf(tb testing.TB, name string) (*Function, *Leaf) {
	tb.Helper()

	for i := range a.Functions {
		for j := range a.Functions[i].Leaves {
			if a.Functions[i].Leaves[j].Name == name {
				return &a.Functions[i], &a.Functions[i].Leaves[j]
			}
		}
	}
	tb.Fatalf("%s.%s leaf not found", a.Name, name)
	return nil, nil
}

func tokenOffsets(tb testing.TB, tokens []string, values map[string][]byte, size int) []int {
	tb.Helper()

	offsets := make([]int, len(tokens))
	position := 0
	for i, token := range tokens {
		offsets[i] = position
		position += len(Assemble(tb, []string{token}, values))
	}
	if position != size {
		tb.Fatalf("token offsets sum to %d bytes, script is %d", position, size)
	}
	return offsets
}

// Today's arkd wants the plain server key in every non-CSV leaf, so there a combined operator
// key placeholder becomes a server-key check followed by the emulator key tweaked for f. As in
// the SDK, a CSV leaf or one that already names the server key gets the tweaked key alone.
func legacyOperatorLeaf(tokens []string) []string {
	server := []string{"<OPERATOR_KEY>", "OP_CHECKSIGVERIFY"}
	if slices.Contains(tokens, "OP_CHECKSEQUENCEVERIFY") || slices.Contains(tokens, "<OPERATOR_KEY>") {
		server = nil
	}
	expanded := make([]string, 0, len(tokens)+2)
	for _, token := range tokens {
		if function, ok := strings.CutPrefix(token, "<OPERATOR_KEY:"); ok {
			expanded = append(append(expanded, server...), "<EMULATOR_KEY:"+function)
			continue
		}
		expanded = append(expanded, token)
	}
	return expanded
}

func arrayTypeParts(typeStr string) (string, int) {
	open := strings.IndexByte(typeStr, '[')
	end := strings.IndexByte(typeStr, ']')
	if open < 0 || end < open || !strings.HasSuffix(typeStr, "]") {
		return typeStr, 0
	}
	length, err := strconv.Atoi(typeStr[open+1 : end])
	if err != nil || length <= 0 {
		return typeStr, 0
	}
	return typeStr[:open] + typeStr[end+1:], length
}

func flattenInput(name, typeName string, structs []StructDefinition) []string {
	switch typeName {
	case "AssetId":
		return []string{name + ".txid", name + ".gidx"}
	case "ScriptPubKey":
		return []string{name + ".program", name + ".version"}
	case "Outpoint":
		return []string{name + ".txid", name + ".vout"}
	case "ECPoint":
		return []string{name + ".x", name + ".y"}
	case "G2Point":
		return []string{name + ".xC1", name + ".xC0", name + ".yC1", name + ".yC0"}
	}
	for _, definition := range structs {
		if definition.Name != typeName {
			continue
		}
		var names []string
		for _, field := range definition.Fields {
			names = append(names, flattenInput(name+"."+field.Name, field.Type, structs)...)
		}
		return names
	}

	element, length := arrayTypeParts(typeName)
	if length == 0 {
		return []string{name}
	}
	names := make([]string, 0, length)
	for index := range length {
		names = append(names, flattenInput(fmt.Sprintf("%s.%d", name, index), element, structs)...)
	}
	return names
}

// Witness encodes the Arkade Script witness of function from named values, last parameter
// first; composite parameters take "name.field" or "name.index" keys.
func (a *Artifact) Witness(tb testing.TB, function string, values map[string][]byte) wire.TxWitness {
	tb.Helper()

	inputs := a.Function(tb, function).Arkade.Inputs
	witness := make(wire.TxWitness, 0, len(inputs))
	for i := len(inputs) - 1; i >= 0; i-- {
		names := flattenInput(inputs[i].Name, inputs[i].Type, a.Structs)
		slices.Reverse(names)
		for _, name := range names {
			value, ok := values[name]
			if !ok {
				tb.Fatalf("missing witness value for Arkade Script input %q", name)
			}
			witness = append(witness, value)
		}
	}
	return witness
}

// Assemble turns artifact ASM into a script, resolving <placeholders> from values.
func Assemble(tb testing.TB, tokens []string, values map[string][]byte) []byte {
	tb.Helper()

	builder := txscript.NewScriptBuilder()
	for index, token := range tokens {
		if opcode, ok := arkade.OpcodeByName[token]; ok {
			builder.AddOp(opcode)
			continue
		}
		var data []byte
		if strings.HasPrefix(token, "<") && strings.HasSuffix(token, ">") {
			name := token[1 : len(token)-1]
			var ok bool
			data, ok = values[name]
			if !ok {
				tb.Fatalf("ASM token %d: unresolved placeholder %s", index, token)
			}
		} else if strings.HasPrefix(token, "0x") {
			var err error
			data, err = hex.DecodeString(token[2:])
			if err != nil {
				tb.Fatalf("ASM token %d: invalid byte literal %q: %v", index, token, err)
			}
		} else {
			number, ok := new(big.Int).SetString(token, 10)
			if !ok {
				tb.Fatalf("ASM token %d: unsupported token %q", index, token)
			}
			if number.IsInt64() {
				builder.AddInt64(number.Int64())
				continue
			}
			data = ScriptBigInt(tb, number)
		}
		// AddData would turn a lone zero byte into an empty push.
		if len(data) == 1 && data[0] == 0 {
			builder.AddOps([]byte{txscript.OP_DATA_1, 0})
		} else {
			builder.AddData(data)
		}
	}

	assembled, err := builder.Script()
	if err != nil {
		tb.Fatalf("assemble %v: %v", tokens, err)
	}
	return assembled
}
