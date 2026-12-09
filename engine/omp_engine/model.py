"""A loaded model whose weights and structure can be edited and restored."""

import os
from collections.abc import Callable, Iterator
from functools import cached_property

import omp_edits
import torch
from torch import Tensor, nn
from transformers import AutoTokenizer, Inkling2LoopForConditionalGeneration

from . import edits
from .checkpoint import Checkpoint

REPOS = {
    "inkling-2-mini": "thinkingmachines/Inkling-2-Mini",
    "caveling-2-mini": "caveman-so/caveling-2-mini",
}
Directions = Callable[[str], Tensor]
# Set by the worker to fetch model files from its own store before the hub.
resolver: Callable[[str], str] | None = None
REPLY = ("<|message_model|>", "<|content_text|>")


def source(model_id: str) -> str:
    """Local folder of a model: `OMP_MODEL_<ID>` if set, else a download from the hub."""
    local = os.environ.get("OMP_MODEL_" + model_id.upper().replace("-", "_"))
    if local:
        return local
    return resolver(model_id) if resolver else hub(model_id)


def hub(model_id: str) -> str:
    from huggingface_hub import snapshot_download

    return snapshot_download(REPOS[model_id])


class Model:
    def __init__(self, model_id: str, path: str, hf, tokenizer, device: str):
        self.id = model_id
        self.path = path
        self.hf = hf
        self.tokenizer = tokenizer
        self.device = torch.device(device)
        self.batch_size = int(os.environ.get("OMP_BATCH") or 32)
        self.text = hf.config.text_config
        self.lm = hf.model.language_model
        self.layers = self.lm.layers
        self.tensors: dict[str, Tensor] = dict(hf.named_parameters())
        self.tensors |= dict(hf.named_buffers())
        self.base = Checkpoint(path, hf)
        self.base_structure = self.structure()
        self._query = self.lm.message_input.query
        self._backup: dict[str, Tensor] = {}
        self._disk: set[str] = set()
        # a second restore point above the base one, used while tuning (mark, rollback)
        self._mark: dict[str, Tensor] | None = None
        self._dirty: set[str] = set()
        self._mark_structure: dict = {}
        self._others: dict[str, Checkpoint] = {}

    @classmethod
    def load(cls, model_id: str, device: str = "cpu", dtype: torch.dtype | None = None) -> "Model":
        if dtype is None:
            name = os.environ.get("OMP_DTYPE") or (
                "bfloat16" if device.startswith("cuda") else "float32"
            )
            dtype = getattr(torch, name)
        path = source(model_id)
        # a device_map needs accelerate; the CPU default does not
        kw = {} if device == "cpu" else {"device_map": device}
        hf = Inkling2LoopForConditionalGeneration.from_pretrained(path, dtype=dtype, **kw)
        hf.eval().requires_grad_(False)
        tokenizer = AutoTokenizer.from_pretrained(path)
        tokenizer.padding_side = "right"
        return cls(model_id, path, hf, tokenizer, device)

    @property
    def num_layers(self) -> int:
        return self.text.num_hidden_layers

    @property
    def hidden_size(self) -> int:
        return self.text.hidden_size

    @property
    def num_experts(self) -> int:
        return self.text.n_routed_experts

    @property
    def block_size(self) -> int:
        return self.text.n_layers_per_attn_res_block

    @property
    def loop(self) -> tuple[int, int, int]:
        """Current loop as (start, end, passes); layers start..end-1 are looped."""
        t = self.text
        return t.loop_layer_index_start, t.loop_layer_index_end, t.loop_num_passes

    @property
    def experts_per_token(self) -> int:
        return self.text.num_experts_per_tok

    def structure(self) -> dict:
        start, end, passes = self.loop
        return {"start": start, "end": end, "passes": passes, "top_k": self.experts_per_token}

    def set_structure(self, start: int, end: int, passes: int, top_k: int) -> None:
        """Change the loop and experts per token in place. The model reads the loop fields of its
        config at every forward; the router keeps its own `top_k`. The message queries are indexed
        from the loop start, so they are sliced to the new range."""
        t = self.text
        t.loop_layer_index_start, t.loop_layer_index_end, t.loop_num_passes = start, end, passes
        t.num_experts_per_tok = top_k
        for layer in self.layers:
            layer.mlp.gate.top_k = top_k
        b = self.base_structure
        if (start, end) == (b["start"], b["end"]):
            self.lm.message_input.query = self._query
        else:
            q = self._query.data[start - b["start"] : end - b["start"]]
            self.lm.message_input.query = nn.Parameter(q, requires_grad=False)

    # Weights

    def touch(self, name: str, from_disk: bool = False) -> Tensor:
        """The tensor `name`, to be changed in place. Its base value is kept first: a copy in memory,
        or, with `from_disk`, the knowledge that it can be read back from the checkpoint."""
        t = self.tensors[name]
        if self._mark is not None:
            if name not in self._mark:
                self._mark[name] = t.detach().clone()
            self._dirty.add(name)
        if name not in self._backup and name not in self._disk:
            if from_disk:
                self._disk.add(name)
            else:
                self._backup[name] = t.detach().to("cpu", copy=True)
        return t

    def touched(self) -> list[str]:
        return sorted(self._backup.keys() | self._disk)

    def base_tensor(self, name: str) -> Tensor:
        if name in self._backup:
            return self._backup[name]
        if name in self._disk:
            return self.base.read(name)
        return self.tensors[name]

    @torch.no_grad()
    def reset(self) -> None:
        for name, t in self._backup.items():
            self.tensors[name].copy_(t)
        for name in self._disk:
            self.tensors[name].copy_(self.base.read(name))
        self._backup.clear()
        self._disk.clear()
        self._mark = None
        self._dirty.clear()
        self.set_structure(**self.base_structure)

    def mark(self) -> None:
        """Remember the model as it is now, so `rollback` can return to it without redoing the
        edits applied so far."""
        self._mark, self._mark_structure = {}, self.structure()
        self._dirty.clear()

    @torch.no_grad()
    def rollback(self) -> None:
        """Back to the last `mark`: only tensors changed since the previous rollback are copied."""
        for name in self._dirty:
            self.tensors[name].copy_(self._mark[name])
        self._dirty.clear()
        self.set_structure(**self._mark_structure)

    def other(self, model_id: str) -> Checkpoint:
        if model_id not in self._others:
            self._others[model_id] = Checkpoint(source(model_id), self.hf)
        return self._others[model_id]

    def check(self, doc: dict) -> None:
        if doc["model"] != self.id:
            raise omp_edits.EditsError("doc is for another model")
        on = [e for e in doc["edit"] if e["on"]]
        # routing uses the experts per token the edits end with
        top_k = self.base_structure["top_k"]
        for edit in on:
            if edit["type"] == "structure":
                top_k = edit.get("experts_per_token", top_k)
        removed: dict[int, set] = {}
        for edit in on:
            edits.check(self, edit, removed, top_k)

    @torch.no_grad()
    def apply(self, doc: dict, directions: Directions | None = None) -> None:
        """Restore the base model, then apply the switched-on edits in order."""
        self.reset()
        self.check(doc)
        for edit in doc["edit"]:
            if edit["on"]:
                edits.apply(self, edit, directions)

    # Running

    def format(self, messages: list[dict], reply: bool = True, **kw) -> str:
        """The chat template with thinking off. Inkling's template adds no generation prompt, so
        the next token would always be the reply header; with `reply` the header and text marker
        are appended, and the next token is the first word of the answer."""
        text = self.tokenizer.apply_chat_template(
            messages, tokenize=False, add_generation_prompt=True, reasoning_effort="none", **kw
        )
        return text + self.reply_prefix if reply else text

    @cached_property
    def reply_prefix(self) -> str:
        vocab = self.tokenizer.get_vocab()
        return "".join(REPLY) if all(t in vocab for t in REPLY) else ""

    def batches(self, prompts: list[str]) -> Iterator[tuple[dict, Tensor]]:
        """Chat-formatted, right-padded batches of single user turns, with the index of each
        row's last prompt token."""
        texts = [self.format([{"role": "user", "content": p}]) for p in prompts]
        for i in range(0, len(texts), self.batch_size):
            enc = self.tokenizer(
                texts[i : i + self.batch_size],
                padding=True,
                return_tensors="pt",
                add_special_tokens=False,
            ).to(self.device)
            yield dict(enc), enc["attention_mask"].sum(1) - 1

    @torch.no_grad()
    def first_token_logits(self, prompts: list[str]) -> Tensor:
        """Next-token logits after each prompt, float32 on CPU, [N, V]."""
        # batches of similar length waste less on padding
        order = sorted(range(len(prompts)), key=lambda i: len(prompts[i]))
        out = []
        for enc, last in self.batches([prompts[i] for i in order]):
            h = self.lm(**enc).last_hidden_state
            h = h[torch.arange(len(last), device=h.device), last]
            out.append(self.hf.logit_softcap(self.hf.lm_head(h).float()).cpu())
        back = torch.empty(len(order), dtype=torch.long)
        back[torch.tensor(order, dtype=torch.long)] = torch.arange(len(order))
        return torch.cat(out)[back]

    @torch.no_grad()
    def hidden(self, prompts: list[str]) -> Tensor:
        """Output of every physical layer at each prompt's last token, visits of looped layers
        pooled by mean. Float32 on CPU, [N, L, H]."""
        out = []
        visits: list[list[Tensor]] = [[] for _ in self.layers]
        at = {}  # rows and last-token positions of the running batch

        def hook(i):
            def fn(module, args, output):
                visits[i].append(output[at["rows"], at["last"]].float())

            return fn

        handles = [layer.register_forward_hook(hook(i)) for i, layer in enumerate(self.layers)]
        try:
            for enc, last in self.batches(prompts):
                at["rows"], at["last"] = torch.arange(len(last), device=self.device), last
                for v in visits:
                    v.clear()
                self.lm(**enc)
                pooled = [torch.stack(v).mean(0) for v in visits]
                out.append(torch.stack(pooled, 1).cpu())
        finally:
            for h in handles:
                h.remove()
        return torch.cat(out)
