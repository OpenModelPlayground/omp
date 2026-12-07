import omp_stack as s
import pytest

TEXT = """
version = 1
model = "inkling-2-mini"

[[edit]]
id = "e1"
type = "direction"
probe = "gallery:refusal"
mode = "remove"
strength = 1.0
layers = [8, 14]

[[edit]]
id = "e2"
type = "structure"
on = false
loop_passes = 2

[[edit]]
id = "e3"
type = "merge"
with = "caveling-2-mini"
ratio = 0.3
"""


def test_round_trip():
    doc = s.parse(TEXT)
    assert s.parse(s.dump(doc)) == doc
    assert [e["type"] for e in doc["edit"]] == ["merge", "direction", "structure"]
    assert [e["on"] for e in doc["edit"]] == [True, True, False]


def test_fingerprint_ignores_ids_and_disabled_edits():
    doc = s.parse(TEXT)
    other = s.parse(TEXT.replace('"e1"', '"zz"').replace("loop_passes = 2", "loop_passes = 1"))
    assert s.fingerprint(doc) == s.fingerprint(other)
    assert s.fingerprint(doc) != s.fingerprint(s.parse(TEXT.replace("1.0", "0.5")))
    assert s.fingerprint(doc, {"gallery:refusal": "a"}) != s.fingerprint(doc)


@pytest.mark.parametrize(
    "old,new",
    [
        ('mode = "remove"', 'mode = "erase"'),
        ("strength = 1.0", "strength = 3"),
        ("layers = [8, 14]", "layers = [14, 8]"),
        ('with = "caveling-2-mini"', 'with = "inkling-2-mini"'),
        ('id = "e2"', 'id = "e1"'),
        ("loop_passes = 2", "loops = 2"),
    ],
)
def test_rejects(old, new):
    with pytest.raises(s.StackError):
        s.parse(TEXT.replace(old, new))


def test_empty_and_probes():
    assert s.parse(s.empty("inkling-2-mini"))["edit"] == []
    assert s.probes(s.parse(TEXT)) == ["gallery:refusal"]
