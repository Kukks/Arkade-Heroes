package vmtest

import (
	"errors"
	"fmt"
	"sort"
	"strings"
	"testing"

	"github.com/arkade-os/emulator/pkg/arkade"
)

type sourceEntry struct {
	ASM     [2]int `json:"asm"`
	Start   [2]int `json:"start"`
	Message string `json:"message"`
}

// Site is the source statement whose Arkade Script range holds the opcode a run failed at.
type Site struct {
	Index     int // the entry's position in the function's source map
	Line      int
	Message   string // the require's message, if it has one
	Statement string // the statement's first source line, trimmed
	Opcode    string
	Err       error
}

func (s Site) String() string {
	if s.Message != "" {
		return fmt.Sprintf("L%d %q at %s", s.Line, s.Message, s.Opcode)
	}
	return fmt.Sprintf("L%d `%s` at %s", s.Line, s.Statement, s.Opcode)
}

// Locate maps err, from running function on in, to the statement that refused. It fails
// unless err is a VM execution error with a script position.
func Locate(err error, in *Instance, function string) (Site, error) {
	var failure *arkade.ExecutionError
	if !errors.As(err, &failure) {
		return Site{}, fmt.Errorf("not a located VM refusal: %v", err)
	}
	offsets, entries := in.offsets[function], in.Contract.sourceMap(function)
	if len(offsets) == 0 || len(entries) == 0 {
		return Site{}, fmt.Errorf("%s.%s has no source map", in.Contract.Name, function)
	}
	token := sort.Search(len(offsets), func(i int) bool { return offsets[i] > failure.Position }) - 1
	best := -1
	for i, e := range entries {
		if e.ASM[0] <= token && token < e.ASM[1] && (best < 0 || e.ASM[1]-e.ASM[0] < entries[best].ASM[1]-entries[best].ASM[0]) {
			best = i
		}
	}
	// A false left by the last statement surfaces at the trailing stack cleanup, which no statement owns.
	if best < 0 && strings.Contains(err.Error(), "false stack entry at end of script") {
		for i, e := range entries {
			if e.ASM[0] <= token && (best < 0 || e.ASM[0] > entries[best].ASM[0]) {
				best = i
			}
		}
	}
	if best < 0 {
		return Site{}, fmt.Errorf("token %d of %s.%s is outside the source map: %v", token, in.Contract.Name, function, err)
	}
	site := in.Contract.Statements(function)[best]
	site.Opcode, site.Err = failure.Opcode, err
	return site, nil
}

// sourceMap is the source map of name, a function or a tapscript leaf grouped under one, which runs that function's Arkade Script.
func (a *Artifact) sourceMap(name string) []sourceEntry {
	for _, function := range a.Functions {
		for _, leaf := range function.Leaves {
			if leaf.Name == name {
				return a.debug[function.Name]
			}
		}
	}
	return a.debug[name]
}

// Statements lists function's source-map entries in order; an inlined helper appears once per call.
func (a *Artifact) Statements(function string) []Site {
	lines := strings.Split(strings.ReplaceAll(a.Source.Files[a.Source.Entry], "\r\n", "\n"), "\n")
	entries := a.sourceMap(function)
	sites := make([]Site, len(entries))
	for i, e := range entries {
		sites[i] = Site{Index: i, Line: e.Start[0], Message: e.Message}
		if e.Start[0] >= 1 && e.Start[0] <= len(lines) {
			sites[i].Statement = strings.TrimSpace(lines[e.Start[0]-1])
		}
	}
	return sites
}

// RequireAt fails tb unless err is nil (want "") or the VM refused at the statement whose
// require message is want, or whose source starts with want. vmText, if set, must appear in err.
func RequireAt(tb testing.TB, err error, in *Instance, function, want string, vmText ...string) Site {
	tb.Helper()

	if want == "" {
		if err != nil {
			site, locateErr := Locate(err, in, function)
			if locateErr != nil {
				tb.Fatalf("%s.%s refused, wanted accepted: %v", in.Contract.Name, function, locateErr)
			}
			tb.Fatalf("%s.%s refused at %s, wanted accepted: %v", in.Contract.Name, function, site, err)
		}
		return Site{}
	}
	if err == nil {
		tb.Fatalf("%s.%s accepted, wanted refused at %q", in.Contract.Name, function, want)
	}
	site, locateErr := Locate(err, in, function)
	if locateErr != nil {
		tb.Fatalf("%s.%s, wanted refused at %q: %v", in.Contract.Name, function, want, locateErr)
	}
	if site.Message != want && !strings.HasPrefix(site.Statement, want) {
		tb.Fatalf("%s.%s refused at %s, wanted %q: %v", in.Contract.Name, function, site, want, err)
	}
	for _, text := range vmText {
		if !strings.Contains(err.Error(), text) {
			tb.Fatalf("%s.%s refused at %s without %q: %v", in.Contract.Name, function, site, text, err)
		}
	}
	return site
}
