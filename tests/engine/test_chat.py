import json

import pytest
from omp_engine import chat
from test_edits import direction, stack

MESSAGES = [{"role": "user", "content": "Say hello."}]


def test_generate_streams(m):
    seen = []
    text = chat.generate(m, MESSAGES, max_tokens=4, on_text=seen.append)
    assert seen[-1] == text
    assert chat.generate(m, MESSAGES, max_tokens=4) == text


def test_generate_stops(m):
    calls = []
    chat.generate(m, MESSAGES, max_tokens=20, should_stop=lambda: calls.append(1) or True)
    assert len(calls) == 1


def test_compare(m, directions):
    original = chat.generate(m, MESSAGES, max_tokens=4)
    s = stack(direction(layers=[0, 17], strength=2.0, targets=["attn", "mlp"]))
    r = chat.compare(m, MESSAGES, s, lambda ref: directions, max_tokens=4)
    assert r["original"] == original
    assert r["edited"] == chat.generate(m, MESSAGES, max_tokens=4)
    assert m.touched()  # the stack stays applied
    assert 0 < len(r["tokens"]) <= 4
    assert "".join(t["text"] for t in r["tokens"]).strip() == r["edited"]
    assert any(abs(t["shift"]) > 1e-4 for t in r["tokens"])


def test_calculate():
    assert chat.calculate("2 + 3 * (4 - 1)") == 11
    assert chat.calculate("2^10") == 1024
    assert chat.calculate("-7 // 2") == -4
    for bad in ("__import__('os')", "a + 1", "9 ** 999", "[1]", "1 if 1 else 2"):
        with pytest.raises(ValueError):
            chat.calculate(bad)
    assert chat.run_tool("calculator", {"expression": "1/0"}).startswith("error")
    assert chat.run_tool("count", {"text": "one two  three"}) == "3"
    assert chat.run_tool("count", {"text": "abc", "unit": "characters"}) == "3"
    assert chat.run_tool("clock", {}).endswith("Z")
    assert chat.run_tool("nope", {}).startswith("error")


def test_parse():
    call = 'calculator<|content_invoke_tool_json|>{"name":"calculator","args":{"expression":"1+1"}}<|end_message|>'
    assert chat.parse("<|message_model|>" + call) == {
        "type": "call",
        "name": "calculator",
        "args": {"expression": "1+1"},
    }
    raw = "<|message_model|><|content_thinking|>hmm<|end_message|><|message_model|><|content_text|>Hi there<|end_message|><|content_model_end_sampling|>"
    assert chat.parse(raw) == {"type": "text", "text": "Hi there"}
    assert chat.parse("<|message_model|>gibberish") == {"type": "text", "text": "gibberish"}


def test_agent_loop(m):
    prompts = []
    script = [
        'calculator<|content_invoke_tool_json|>{"name":"calculator","args":{"expression":"6*7"}}<|end_message|>',
        'count<|content_invoke_tool_json|>{"name":"count","args":{"text":"a b c"}}<|end_message|>',
        "<|content_text|>The answer is 42.<|end_message|><|content_model_end_sampling|>",
    ]

    def fake(prompt):
        prompts.append(prompt)
        return script[len(prompts) - 1]

    seen = []
    steps = chat.agent(m, MESSAGES, on_step=lambda s: seen.append(len(s)), generate_fn=fake)
    assert steps == [
        {"type": "call", "name": "calculator", "args": {"expression": "6*7"}},
        {"type": "result", "name": "calculator", "content": "42"},
        {"type": "call", "name": "count", "args": {"text": "a b c"}},
        {"type": "result", "name": "count", "content": "3"},
        {"type": "text", "text": "The answer is 42."},
    ]
    assert seen == [1, 2, 3, 4, 5]
    assert "tool_declare" in prompts[0] and prompts[0].endswith("<|message_model|>")
    assert script[0].split("<|end_message|>")[0] in prompts[1]
    assert "<|message_tool|>calculator<|content_text|>42<|end_message|>" in prompts[1]
    json.dumps(steps)


def test_agent_max_steps(m):
    call = 'clock<|content_invoke_tool_json|>{"name":"clock","args":{}}<|end_message|>'
    steps = chat.agent(m, MESSAGES, max_steps=2, generate_fn=lambda p: call)
    assert [s["type"] for s in steps] == ["call", "result", "call", "result"]


def test_agent_with_model(m):
    steps = chat.agent(m, MESSAGES, max_steps=2, max_tokens=4)
    assert 1 <= len(steps) <= 4


def test_tool_schemas():
    names = [t["function"]["name"] for t in chat.TOOLS]
    assert names == ["calculator", "clock", "count", "web_fetch", "code"]
    assert chat.run_tool("web_fetch", {"url": 5}).startswith("error")
    assert chat.run_tool("web_fetch", {}).startswith("error")
    assert chat.run_tool("web_fetch", {"url": "http://169.254.169.254/"}).startswith("error")
    assert chat.run_tool("code", {"python": ["x"]}).startswith("error")


def test_agent_limits_fetch_and_code(m, monkeypatch):
    calls = []
    monkeypatch.setattr(chat, "web_fetch", lambda url: calls.append(url) or "x" * 50_000)
    call = 'web_fetch<|content_invoke_tool_json|>{"name":"web_fetch","args":{"url":"https://a.test/"}}<|end_message|>'
    steps = chat.agent(m, MESSAGES, max_steps=6, generate_fn=lambda p: call)
    results = [s["content"] for s in steps if s["type"] == "result"]
    assert len(calls) == chat.LIMITS["web_fetch"] == 4
    assert all(len(r) == chat.MAX_RESULT for r in results[:4])
    assert all(r.startswith("error: web_fetch can be used 4 times") for r in results[4:])
