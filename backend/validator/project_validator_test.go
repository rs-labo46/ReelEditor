package validator

import (
	"strings"
	"testing"
)

func TestProjectValidator(t *testing.T) {
	v := NewProjectValidator()
	for _, tc := range []struct {
		name, value string
		want        bool
	}{
		{"empty", "", false}, {"one", "旅", true}, {"50 runes", strings.Repeat("旅", 50), true}, {"51 runes", strings.Repeat("旅", 51), false}, {"control", "a\nb", false}, {"nul", "a\x00b", false},
	} {
		t.Run("name/"+tc.name, func(t *testing.T) {
			if v.Name(tc.value) != tc.want {
				t.Fatalf("Name(%q) want %v", tc.value, tc.want)
			}
		})
	}
	for _, tc := range []struct {
		name, value string
		want        bool
	}{
		{"empty", "", false}, {"7", strings.Repeat("a", 7), false}, {"8", "aB0_-xyz", true}, {"128", strings.Repeat("A", 128), true}, {"129", strings.Repeat("A", 129), false}, {"space", "a123456 ", false}, {"slash", "a123456/", false}, {"unicode", "a123456旅", false}, {"newline", "abcdefgh\n", false},
	} {
		t.Run("key/"+tc.name, func(t *testing.T) {
			if v.Key(tc.value) != tc.want {
				t.Fatalf("Key(%q) want %v", tc.value, tc.want)
			}
		})
	}
}
