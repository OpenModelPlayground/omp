"""Chat: greedy replies, base-versus-edited comparison, and a small agent with built-in tools."""

import ast
import json
import math
import operator
import time
from collections.abc import Callable
from datetime import UTC, datetime

import torch
from transformers import StoppingCriteria, StoppingCriteriaList

from . import sandbox
from .web_fetch import web_fetch

STREAM_EVERY = 0.3  # seconds between on_text calls
END = "<|end_message|>"
TOOL_JSON = "<|content_invoke_tool_json|>"


class _Stop(StoppingCriteria):
    def __init__(self, start: int, fn: Callable[[list[int]], bool]):
        self.start, self.fn = start, fn

    def __call__(self, input_ids, scores, **kw):
        done = self.fn(input_ids[0, self.start :].tolist())
        return torch.full((input_ids.shape[0],), done, dtype=torch.bool, device=input_ids.device)


def _ids(m, text: str) -> torch.Tensor:
    return m.tokenizer(text, return_tensors="pt", add_special_tokens=False)["input_ids"]


def _stop_ids(m) -> list[int]:
    ids = {m.tokenizer.eos_token_id, m.hf.generation_config.eos_token_id}
    ids.add(m.tokenizer.convert_tokens_to_ids(END))
    return sorted(i for i in ids if isinstance(i, int) and i >= 0)


@torch.no_grad()
def tokens(m, text: str, max_tokens: int, stop=None, eos: list[int] | None = None) -> list[int]:
    """Greedy continuation of `text` (already formatted), without the stop token. `stop(ids)` is
    called after every new token and ends generation when it returns True."""
    ids = _ids(m, text).to(m.device)
    eos = _stop_ids(m) if eos is None else eos
    out = m.hf.generate(
        input_ids=ids,
        attention_mask=torch.ones_like(ids),
        max_new_tokens=max_tokens,
        do_sample=False,
        eos_token_id=eos,
        pad_token_id=eos[0],
        stopping_criteria=StoppingCriteriaList([_Stop(ids.shape[1], stop or (lambda new: False))]),
    )
    new = out[0, ids.shape[1] :].tolist()
    while new and new[-1] in eos:
        new.pop()
    return new


def generate(m, messages: list[dict], max_tokens: int = 256, on_text=None, should_stop=None) -> str:
    """Greedy reply to a conversation. `on_text(text_so_far)` is called a few times a second."""
    last = [time.monotonic()]

    def stop(new):
        if on_text and time.monotonic() - last[0] >= STREAM_EVERY:
            last[0] = time.monotonic()
            on_text(_text(m, new))
        return bool(should_stop and should_stop())

    text = _text(m, tokens(m, m.format(messages), max_tokens, stop))
    if on_text:
        on_text(text)
    return text


def _text(m, ids: list[int]) -> str:
    return m.tokenizer.decode(ids, skip_special_tokens=True).strip()


@torch.no_grad()
def _logprobs(m, prompt: list[int], reply: list[int]) -> torch.Tensor:
    """log p(reply[i] | prompt, reply[:i]) under the current weights, teacher-forced."""
    ids = torch.tensor([prompt + reply], device=m.device)
    logits = m.hf(input_ids=ids, logits_to_keep=len(reply) + 1, use_cache=False).logits
    lp = torch.log_softmax(logits[0, :-1].float(), -1)
    return lp.gather(1, torch.tensor(reply, device=lp.device)[:, None])[:, 0].cpu()


def compare(
    m, messages: list[dict], stack: dict, directions, max_tokens: int = 256, should_stop=None
) -> dict:
    """Replies from the base and the edited model; for each edited token, how much more likely
    the edit made it (log p_edited - log p_base). Leaves the stack applied."""
    text = m.format(messages)
    prompt = _ids(m, text)[0].tolist()

    def stop(new):
        return bool(should_stop and should_stop())

    m.apply(stack, directions)
    edited = tokens(m, text, max_tokens, stop)
    lp_edited = _logprobs(m, prompt, edited) if edited else torch.zeros(0)
    m.reset()
    original = tokens(m, text, max_tokens, stop)
    lp_base = _logprobs(m, prompt, edited) if edited else torch.zeros(0)
    m.apply(stack, directions)
    shift = (lp_edited - lp_base).tolist()
    return {
        "original": _text(m, original),
        "edited": _text(m, edited),
        "tokens": [
            {"text": m.tokenizer.decode([t]), "shift": s}
            for t, s in zip(edited, shift, strict=True)
            if t not in m.tokenizer.all_special_ids
        ],
    }


# Agent

TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "calculator",
            "description": "Evaluate an arithmetic expression with + - * / // % ** and brackets.",
            "parameters": {
                "type": "object",
                "properties": {"expression": {"type": "string"}},
                "required": ["expression"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "clock",
            "description": "The current date and time in UTC.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "count",
            "description": "Count the words or characters in a text.",
            "parameters": {
                "type": "object",
                "properties": {
                    "text": {"type": "string"},
                    "unit": {"type": "string", "enum": ["words", "characters"]},
                },
                "required": ["text"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "web_fetch",
            "description": "Fetch a public web page over http or https and return its text.",
            "parameters": {
                "type": "object",
                "properties": {"url": {"type": "string", "maxLength": 2000}},
                "required": ["url"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "code",
            "description": "Run a short Python 3.12 program (standard library only, no network or "
            "files, 5 s, 256 MB) and return what it prints.",
            "parameters": {
                "type": "object",
                "properties": {"python": {"type": "string", "maxLength": sandbox.MAX_CODE}},
                "required": ["python"],
                "additionalProperties": False,
            },
        },
    },
]
MAX_RESULT = 6_500  # characters of a tool result fed back to the model
LIMITS = {"web_fetch": 4, "code": 4}  # calls per agent run

_OPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod,
    ast.Pow: operator.pow,
    ast.USub: operator.neg,
    ast.UAdd: operator.pos,
}


def calculate(expression: str) -> float | int:
    """Arithmetic on numbers only, walked over the syntax tree."""
    if len(expression) > 200:
        raise ValueError("expression too long")

    def ev(node):
        if isinstance(node, ast.Expression):
            return ev(node.body)
        if isinstance(node, ast.Constant) and type(node.value) in (int, float):
            return node.value
        if isinstance(node, ast.UnaryOp) and type(node.op) in _OPS:
            return _OPS[type(node.op)](ev(node.operand))
        if isinstance(node, ast.BinOp) and type(node.op) in _OPS:
            a, b = ev(node.left), ev(node.right)
            if isinstance(node.op, ast.Pow) and (abs(b) > 64 or abs(a) > 1e6):
                raise ValueError("power too large")
            return _OPS[type(node.op)](a, b)
        raise ValueError("only numbers and + - * / // % ** are allowed")

    value = ev(ast.parse(expression.replace("^", "**"), mode="eval"))
    if isinstance(value, float) and not math.isfinite(value):
        raise ValueError("result is not finite")
    return value


def run_tool(name: str, args: dict) -> str:
    try:
        if name == "calculator":
            return str(calculate(str(args["expression"])))
        if name == "clock":
            return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        if name == "count":
            text = str(args["text"])
            if args.get("unit", "words") == "characters":
                return str(len(text))
            return str(len(text.split()))
        if name == "web_fetch":
            return web_fetch(_str(args, "url"))
        if name == "code":
            return sandbox.run_code(_str(args, "python"))
        return f"error: unknown tool {name}"
    except (KeyError, ValueError, SyntaxError, ZeroDivisionError, OverflowError, TypeError) as err:
        return f"error: {err}"


def _str(args: dict, key: str) -> str:
    if not isinstance(args.get(key), str):
        raise TypeError(f"{key} must be a string")
    return args[key]


def parse(raw: str) -> dict:
    """The model's turn in Inkling's native format: the first tool call
    (`<|message_model|>NAME<|content_invoke_tool_json|>{"name": ..., "args": {...}}`), or else
    the text of its `<|content_text|>` messages. Thinking is dropped."""
    texts = []
    for msg in raw.split("<|message_model|>"):
        if TOOL_JSON in msg:
            head, body = msg.split(TOOL_JSON, 1)
            body = body.split(END, 1)[0].split("<|content_model_end_sampling|>", 1)[0]
            try:
                call = json.loads(body)
            except ValueError:
                call = {}
            name = call.get("name") if isinstance(call, dict) else None
            args = call.get("args") if isinstance(call, dict) else None
            return {
                "type": "call",
                "name": str(name or head.strip()),
                "args": args if isinstance(args, dict) else {},
            }
        if "<|content_text|>" in msg:
            texts.append(msg.split("<|content_text|>", 1)[1].split(END, 1)[0])
    if not texts and "<|content_thinking|>" not in raw:
        texts = [raw.replace("<|message_model|>", "").split(END, 1)[0]]
    text = "".join(texts)
    for special in ("<|content_model_end_sampling|>", "<|end_message|>"):
        text = text.replace(special, "")
    return {"type": "text", "text": text.strip()}


def agent(
    m,
    messages: list[dict],
    max_steps: int = 6,
    on_step=None,
    should_stop=None,
    generate_fn=None,
    max_tokens: int = 256,
) -> list[dict]:
    """A tool loop over the built-in tools, using the chat template's own tool format.
    `generate_fn(prompt_text) -> raw text with special tokens` replaces the model in tests."""
    convo = [dict(x) for x in messages]
    steps: list[dict] = []
    end = m.tokenizer.convert_tokens_to_ids("<|content_model_end_sampling|>")
    end_msg = m.tokenizer.convert_tokens_to_ids(END)

    def model_turn(prompt):
        def stop(new):
            # a tool call is complete at its end-of-message token
            if new and new[-1] == end_msg and TOOL_JSON in m.tokenizer.decode(new):
                return True
            return bool(should_stop and should_stop())

        ids = tokens(m, prompt, max_tokens, stop, eos=[end])
        return m.tokenizer.decode(ids, skip_special_tokens=False)

    gen = generate_fn or model_turn

    def add(step):
        steps.append(step)
        if on_step:
            on_step(steps)

    left = dict(LIMITS)

    for _ in range(max_steps):
        if should_stop and should_stop():
            break
        prompt = m.format(convo, reply=False, tools=TOOLS) + "<|message_model|>"
        turn = parse("<|message_model|>" + gen(prompt))
        if turn["type"] == "text":
            add(turn)
            break
        add(turn)
        if left.get(turn["name"], 1) <= 0:
            result = f"error: {turn['name']} can be used {LIMITS[turn['name']]} times per run"
        else:
            if turn["name"] in left:
                left[turn["name"]] -= 1
            result = run_tool(turn["name"], turn["args"])[:MAX_RESULT]
        add({"type": "result", "name": turn["name"], "content": result})
        call = {"function": {"name": turn["name"], "arguments": turn["args"]}}
        convo.append({"role": "assistant", "content": "", "tool_calls": [call]})
        convo.append({"role": "tool", "name": turn["name"], "content": result})
    return steps
