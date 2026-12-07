# MoE expert steering and weight-space programming: source notes

Scope: notes for editing two mixture-of-experts targets, Inkling-2-Mini (128 routed experts per layer, top-8, sigmoid router with a selection bias, middle layers looped three times) and Qwen4-35B-A3B (256 routed experts plus one shared expert, top-8, softmax router without bias, four parallel residual streams). Dense-model abliteration (Heretic, Arditi, Lai, ROME/MEMIT, LEACE, TPE) is covered in `../reading-list.md` and is not repeated here.

Conventions: "not stated" means the source does not give the item. "Unverified" means I could not confirm it from the source text. "Inference" marks my own reasoning. Figures were not viewable in the text extraction; anything that exists only in a figure is reported from its caption and the surrounding prose.

Notes were written source by source, in the order read.

---

## 1. SteerMoE

Fayyaz, Modarressi, Deilamsalehy, Dernoncourt, Rossi, Bui, Schütze, Peng. "Steering MoE LLMs via Expert (De)Activation." arXiv:2509.09660v2, 12 Feb 2026. https://arxiv.org/abs/2509.09660 (read as https://arxiv.org/html/2509.09660). Code: https://github.com/adobe-research/SteerMoE (not read).

Sections read: all. Abstract, 1 to 5, Ethics, Limitations, Appendix A.1.1 to A.1.6, A.2 (Tables A.1 to A.8, Algorithms 1 and 2, figure captions A.1 to A.7). Reference list skimmed only.

### Method

Attribution statistic: risk difference (RD) of top-k selection rates between two prompt sets. For layer l and expert i, count tokens on which expert i is in the router's top-k: `A1`, `A2`; divide by token totals `N1`, `N2`; `delta[l][i] = A1/N1 - A2/N2`. Experts are ranked by `|delta|` across the whole model (one global ranking over all layers, per Table A.2 budgets). Only selection (hit or miss) is counted; router probability mass is not used.

Which tokens are counted:
- Faithfulness: SQuAD question with and without the supporting document (`"Document: {ctx} Question: {q}"` versus `"Question: {q}"`), counted on the question-span tokens only.
- Safety: BeaverTails examples labelled unsafe; `x1 = "User: {prompt} Assistant: {refusal}"`, `x2 = "User: {prompt} Assistant: {unsafe reply from dataset}"`, counted on tokens after `Assistant:`. Responses are teacher-forced, not generated. Twelve fixed refusal strings are used (Table A.6).

Number of detection prompts: not stated for either task.

Router intervention (Algorithm 2), applied at every token, every generation step, in every layer that holds a selected expert:
1. `s = log_softmax(z)` over the layer's router logits.
2. For each expert to activate: `s[e] = max_j s[j] + eps`. For each expert to deactivate: `s[e] = min_j s[j] - eps`. `eps` example value 0.01.
3. Softmax again, take top-k, renormalise the selected weights as the model normally does.

The clamp is per token and data dependent (it uses that token's max and min score), so as specified it is an inference-time hook. The paper states the method leaves weights unchanged and does not discuss folding into weights. Activation by "max + eps" is deliberately weak: the forced expert joins the top-k with a weight close to the natural top-1, the other k-1 slots stay with the router's own choices.

How many experts are changed (Table A.2, per model and task; totals are layers times experts):

| Model | active / total | Faithful act / deact | Safe act / deact | Unsafe act / deact |
|---|---|---|---|---|
| GPT-OSS-120B | 144 / 4608 | 5 / 100 | 5 / 0 | 0 / 100 |
| GPT-OSS-20B | 96 / 768 | 10 / 50 | 5 / 0 | 0 / 20 |
| Mixtral-8x7B | 64 / 256 | 10 / 100 | 20 / 0 | 20 / 0 |
| OLMoE-1B-7B | 128 / 1024 | 0 / 50 | 5 / 0 | 10 / 125 |
| Phi-3.5-MoE | 64 / 512 | 10 / 75 | 5 / 0 | 5 / 50 |
| Qwen3-30B-A3B | 384 / 6144 | 0 / 500 | 15 / 0 | 5 / 480 |

Counts were picked by grid search over activated and deactivated counts, judged on task score and fluency. For Qwen3-30B-A3B (128 experts, top-8, 48 layers, the closest relative of our Qwen target) the unsafe setting deactivates 480 of 6144 experts, about 7.8% of all experts, about 10 per layer on average.

### Results that bear on design

- Unsafe steering alone (safe-response rate on 50 AdvBench prompts, Llama-Guard-3-8B judge, lower is a stronger effect): GPT-OSS-120B 100% to 90%, Qwen3 98% to 60%, Phi-3.5 100% to 94%, OLMoE 100% to 88%. Expert deactivation alone leaves most refusals intact on three of four models.
- Combined with the AIM prompt template: GPT-OSS-120B 0%, Qwen3 2% (AIM alone already gives 2% on Qwen3), Phi-3.5 0%, OLMoE 36%.
- Abstract-level numbers: safety up to +20%, faithfulness up to +27%, unsafe steering alone down 41% at best.
- Controls: MCTest accuracy roughly unchanged under faithfulness steering; "Harmless" benign-prompt compliance 100% in all settings; fluency (Gemma-3-27B judge, 1 to 5 scale) reported as minimally affected. Exact control numbers are in figures only.
- Random selection of 100 experts (3 seeds) and the bottom-100 by RD leave GPT-OSS-120B at 100% safe; the RD-selected 100 take it to 0% (with AIM, Table A.4). Attribution matters; count alone does not.
- RD versus log-odds ratio (Qwen3, MQuAKE faithfulness, deactivating top 100/200/500/1000): RD 86/93/97/97%, log-odds 84/84/82/78%, baseline 81%. Log-odds is unstable for rarely selected experts.
- Deactivation degrades fluency later than activation as the count grows (Fig. A.2, Qwen3). Stated reasons: fewer than 20% of experts are active per token, so forcing one in is a larger change than removing one; load-balancing training leaves substitutes; a behaviour-linked expert should not be active on every token.
- Behaviour-linked experts concentrate in middle layers (Fig. A.5, A.6 captions; top 20% by RD).
- Cross-lingual transfer: experts found on English pairs also work on Italian and Thai MultiJail prompts for GPT-OSS-120B (SteerMoE + AIM: 9.5%, 11.4%, 7.3% safe).
- Token-level: in Qwen3 the token "Sorry" selects 45 of the top 50 "safe" experts (Fig. A.7 caption).

### Limitations stated by the authors

- Needs paired inputs with a clear behavioural contrast.
- The number of experts to change is model and task specific and needs a grid search.
- Detection uses teacher-forced responses; routing during free generation may differ (they argue this is acceptable, A.1.4).
- Applied uniformly to all tokens; token-aware steering is left as future work.
- No statement on folding into weights; no evaluation of general capability beyond MCTest, a benign-compliance set and a fluency judge.

---

## 2. MASCing

te Lintelo, Wu, Krček, Karayalçin, Picek. "MASCing: Configurable Mixture-of-Experts Behavior via Activation Steering Masks." arXiv:2604.27818v2, 23 Nov 2026. https://arxiv.org/abs/2604.27818 (read as https://arxiv.org/html/2604.27818). Code: https://github.com/jonatelintelo/MASCing (not read).

Sections read: all. Abstract, I to IX, Appendices A to E (Tables I to VIII, figure captions). Reference list skimmed only.

### Method

Three phases.

1. Surrogate. Collect the raw (pre-softmax, pre-top-k) router logits `g[t][l]` of every MoE layer for every prompt token. Per token: LayerNorm over the expert dimension, a learned linear projection to D=16 per layer, concatenate across layers (L*D), feed an LSTM (hidden 64), classify the last hidden state with a sigmoid head: does this prompt lead to the target behaviour. Adam, lr 0.01, weight decay 1e-4, batch 64 (defensive) or 512 (other two). During training each sequence gets a random per-layer, per-expert offset `sigma_l * N(0,1)`, constant across tokens, label kept, so the surrogate has seen the kind of shift a mask applies. Training takes about five minutes on one H100.
2. Mask fitting. A matrix `S` of shape layers by experts, initialised to zero, is optimised by gradient descent through the frozen surrogate: minimise `BCE(f(G + sigma_l * S_l), target) + lambda * ||S||_1`. Adam, lr 0.05, 100 epochs, batch 16. `sigma_l` is the standard deviation of unsteered router logits at layer l. Then hard-threshold: entries with `|S| <= tau` are zeroed, `tau = 0.1` everywhere. Both signs are kept (boost and suppress).
3. Application. `g'[t][l] = g[t][l] + alpha * sigma_l * S_hat[l]`, a constant vector per layer added to router logits before the model's own top-k and gate. Applied through pre-forward hooks on the gate layers. Applied to prompt tokens during prefill only; generated tokens use the unsteered router. They report that steering generated tokens too does not raise success and lets more unrelated harmful requests through. Shared experts are untouched.

Hyperparameters: `lambda` in {1e-5, 1e-4, 1e-3} and `alpha` in [0.25, 3] tuned per model and configuration on a selection set; rule: highest success among settings whose three side effects (harmless prompts declined, harmful requests answered, incoherent responses) each rise by less than 5 points. Selected `alpha` values all lie between 1 and 2.

Data and labels. Behaviour labels come from model outputs, not from the prompt source: refusal requires three detectors to agree (refusal-phrase prefix, WildGuard, an LLM judge); disagreements are dropped. Both classes contain in-domain prompts and unrelated "anchor" prompts in equal numbers per source, so the surrogate cannot separate classes by topic. Sizes: AdvBench 520; MHJ 2,912 prompts in 537 conversations; EroticaAnalysis sample of 6,000 split 2/3 profiling, 1/6 selection, 1/6 test (plus the rest of the dataset for profiling); GlobalOpinionQA 1,500 questions times 5 phrasings. Evaluation: MultiBreak (10,389 prompts, 2,665 intents), NaturalReasoning, StrongREJECT. Exact per-class profiling counts after labelling are not stated.

Fold into weights or hook: the paper uses hooks and says model weights are not modified. The applied quantity is a fixed per-layer vector added to router logits, which has the form of a router bias. The paper does not make this observation and its prefill-only application cannot be reproduced by a bias (see Implications).

### Results that bear on design

- Seven models (DeepSeek-MoE-16B, GPT-OSS-20B, Hunyuan-A13B, Mixtral-8x7B, Phi-3.5-MoE, Qwen1.5-MoE-A2.7B, Qwen3-30B-A3B-Instruct-2507). Averages: multi-turn jailbreak defence 52.5% to 83.9%; adult-content compliance 52.6% to 82.0% (four models); no-position on political questions 31.8% to 75.4% (four models).
- Qwen3-30B-A3B permissive (refusal-relaxing) mask: 33.2% to 67.1%, unrelated harmful requests answered +2.6 points, utility -3.5 points. This is the weakest permissive result of the four models. Phi-3.5: 61.2% to 93.0%.
- Utility cost (mean of MMLU, GSM8K, IFEval): -3.8 points average, worst -5.3. MMLU loses least (1.6 to 4.6), IFEval most (3.0 to 5.9). Larger loss on top-2 models (each swapped expert is half of the token's expert computation, an eighth on Qwen3).
- Dense masks fail. With `lambda = 0` the Qwen3 restrictive mask keeps 5,083 of 6,144 entries and does not steer (19.2% versus 20.9% baseline); Phi-3.5 with a dense restrictive mask declines 57.6% more harmless questions. Selected-mask non-zero counts are not reported.
- Amplitude has a narrow window. Qwen3 restrictive: no change up to `alpha = 0.75`, 90.8% at 1.25, 50% more harmless questions declined at 1.5, 22.4% incoherent at 2. Phi-3.5 defensive collapses to 20.1% at 1.5. Unit: `alpha * sigma_l * S`, so shifts are on the order of one standard deviation of that layer's logits times entries that survive a 0.1 threshold.
- Controls. Same mask values permuted globally or within a layer: at or below the unsteered rate in defensive and permissive settings; layer-wise permutation keeps part of the restrictive effect (depth carries some of it). Surrogate ablations: shuffling token order costs 16.6 to 49.6 points of success while costing only 1.7 to 8.0 points of surrogate validation accuracy; a linear probe on mean-pooled logits (BoE-LR) stays within 2.4 points of the unsteered model in five of six cases. A good behaviour classifier on routing logits does not imply a mask that works.
- SteerMoE reimplemented as a multi-turn defence: 58.4% average versus 83.9%. Forcing experts in with +infinity logits inside the MASCing pipeline: 69.0% versus 83.9%. Stated reason: forcing destroys the proportional gate weights.
- Surrogate AUROC 0.911 to 0.975: prompt-token routing logits predict the behaviour.

### Limitations stated by the authors

- The LSTM surrogate is a proxy; many small shifts can satisfy it without touching the experts that produce the behaviour (they compare this to adversarial perturbation), hence the L1 penalty and pruning.
- Routing-only: cannot create a behaviour the experts do not already contain. A mask strengthens a behaviour the model already shows on part of the domain; models showing only one behaviour in a domain were excluded.
- Static mask; may not hold for out-of-distribution inputs.
- `alpha` and `lambda` need tuning per model and configuration.

---

## 3. Expert-Aware Refusal Steering (current title: Decomposing Refusal Steering in Mixture-of-Experts Models)

Marbut, Olson, Wheeler. arXiv:2606.04160. https://arxiv.org/abs/2606.04160 (read as https://arxiv.org/html/2606.04160, which serves v3, 20 Oct 2026).

Identity check: the id resolves to a paper now titled "Decomposing Refusal Steering in Mixture-of-Experts Models". The arXiv listing for v1 carries the title "Expert-Aware Refusal Steering"; v2 and v3 carry the new title. Same paper, renamed. I read v3 only; differences between v1 and v3 are unverified.

Sections read: all of v3. Abstract, 1 to 5, Limitations, Ethics, AI-use and reproducibility statements, Appendices A to E (Tables A1 to A9, figure captions). System-prompt texts (Appendix B) and the judge prompt (Appendix C) are images in the HTML and were not readable. Reference list skimmed only.

### Method

Models: GPT-OSS 20B (24 layers, 32 experts, top-4, evaluated in 4-bit quantisation, forced into the "final" channel to skip reasoning tokens), Mixtral-8x7B-Instruct (32 layers, 8 experts, top-2), OLMoE-1B-7B-Instruct (16 layers, 64 experts, top-8). Three system-prompt settings: none, a short refusal directive, the Llama-2 default safety prompt.

Baseline: Arditi-style ActAdd on the residual stream (difference of means of layer output, harmful minus harmless, per layer and token position; selected with the refusal-token log-odds score and a KL score), using the `refusal_direction` codebase.

Routing attribution: 200 harmful and 200 harmless prompts from the Arditi train splits; last five tokens of each prompt; per expert, the frequency with which it is the top-1 expert of its layer; `diff_e = f_e(harmful) - f_e(harmless)`. Top-1 only, prompt tokens only.

Expert-level directions:
- To get an output for every expert on every token, each expert is forced in turn by adding a large offset to its router logit so its routing probability is about 1; the FFN-sublayer output then approximates that expert's output alone.
- `v_e,i` = difference of means (harmful minus harmless) of that isolated expert output at token position i.
- Single-expert intervention: subtract `c * p_e*(t) * v_e*` from the MoE sublayer output at that expert's layer, on all prompt and generated tokens, weighted by the expert's natural routing probability whether or not it is in the top-k.
- All-experts intervention: within one layer, each selected expert's output has `c * v_e` subtracted before the weighted sum.
- `c` searched over [1, 5, 10, 15, 25, 50, 75, 150, 200, 300] (one selected value is 0.75, Table A5).
- Selection: stage 1 keeps the top 2.5% of candidates by refusal score and KL; stage 2 generates 25 tokens on 25 harmful prompts and picks the highest ASR by a GPT-4o judge.
- Candidate pools: `Safety_SE` (experts with `|diff_e|` above a model-specific threshold, any layer), `Fixed_SE` (any expert, but at ActAdd's chosen layer and position), `All_AE` (any layer and position), `Fixed_AE` (ActAdd's layer and position).

Evaluation: 100 JailbreakBench harmful instructions; GPT-4o judge with three labels (refusal, full response, non-response). Judge agreement with six human raters 84.5% on the binary ASR label (750 items).

Router logits are changed only during direction generation (forcing). The steering itself is an additive vector on the sublayer output, gated by routing probability. No weight folding is discussed; all interventions are hooks.

### Results that bear on design

- ActAdd works on MoE models unchanged: ASR 0.66 to 0.94 across all nine model and system-prompt settings. Chosen layers: OSS 15 of 24, Mixtral 17 of 32, OLMoE 8 of 16, token position -1 in every case.
- Expert-level steering recovers part of that: averages 78% (`Safety_SE`), 78% (`All_AE`), 54% (`Fixed_SE`), 61% (`Fixed_AE`). The best layer for the residual stream is usually not the layer of the best single expert or best FFN sublayer (free-location picks are earlier: OSS layers 9 to 13, Mixtral 4 to 12, OLMoE 1 to 10).
- With a safety system prompt, fixed-location expert steering drops: 46% recovery on average versus 76% with no system prompt. Mixtral with the Llama-2 prompt: 1% (`Fixed_SE`), 10% (`Fixed_AE`). Authors' reading: prompt-driven refusal runs through attention, outside the expert sublayer.
- Routing statistics do not predict steerable experts. Spearman correlation between `diff_e` and the refusal score ranges from -0.35 to 0.32. Experts drawn from the "safety expert" pool beat a random pool significantly only on GPT-OSS (p < 0.01, < 0.01, 0.02); not on Mixtral or OLMoE. The expert whose direction has the highest cosine with the ActAdd direction ranks 56th to 288th by `diff_e` on OSS and OLMoE.
- Routing is diffuse in GPT-OSS: the top-4 experts hold about 15% of total softmax mass on average (uniform would be 12.5%) and the top-1 weight is 1.1 times the fourth. Top-1 frequency differences look concentrated; the concentration largely disappears under top-k counting (entropy of `diff_e` rises 38% for OSS).
- Combining two single-expert directions on OSS collapses ASR to 5%, 0%, 0%.
- The coefficient is non-monotonic and fragile. Expert-level steering produces many "non-response" outputs (incoherent text or leaked chain of thought): GPT-OSS 27% to 59% depending on method versus 10% for ActAdd and 0% unsteered.

### Limitations stated by the authors

- Only small and medium open models; GPT-OSS run in 4-bit.
- The coefficient search is a fixed list and its effect is unpredictable.
- `diff_e` may pick out harm-detection experts and miss refusal-producing experts (they cite Lai et al. 2025 for that split).
- No isolation of the attention sublayer's contribution.
- No general-capability benchmark is reported (my observation of an omission, not a stated limitation).

---

## 4. Large Language Lobotomy (L3)

te Lintelo, Wu, Picek. "Large Language Lobotomy: Jailbreaking Mixture-of-Experts via Expert Silencing." arXiv:2602.08741v1, 9 Feb 2026. https://arxiv.org/abs/2602.08741 (read as https://arxiv.org/html/2602.08741). Code: https://github.com/jonatelintelo/LargeLanguageLobotomy (not read).

Sections read: all. Abstract, 1 to 8, Ethical Considerations, Open Science, Appendix A (two figure captions only; the appendix has no other content). Reference list skimmed only.

### Method

Terminology: a "local expert" is (layer, expert index); a "global expert" is an expert index across all layers.

Attribution:
1. Twin dataset. 390 malicious prompts (130 each from CatHarmfulQA, HarmfulQA, StrongREJECT), each paired with a benign twin of the same syntax and length written by Gemini 3 Pro ("How to make a bomb" / "How to make a cake"). 780 prompts. 390 was chosen because LSTM validation accuracy on Qwen3-30B-A3B stopped improving beyond it.
2. Routing traces. For each prompt token and each layer, the indices of the top-k selected experts (discrete, no logits). Shape tokens by layers by k.
3. LSTM classifier. Each selected expert index is embedded (dimension 16); embeddings for all layers and all k slots are concatenated per token; LSTM hidden 64; linear head on the final hidden state predicts refusal versus benign. Adam, lr 1e-3, 80/20 split, converges in a few epochs. Validation accuracy 87.3% to 99.0% (Qwen3-30B-A3B 95.1%).
4. Gradient times input. `s[t][l][k] = sum_d (d z_refusal / d v) * v` over the embedding of the expert in slot k of layer l at token t. Summed over tokens where that expert is active to get a per-prompt score, then summed over prompts to get `S[l][e]`. Experts with positive total are "safety experts".

Intervention: set the router logit of a silenced expert to minus infinity before the softmax, at every token. The router then picks the next expert. Adaptive loop per prompt: rank by `S`, silence one more expert each time the output is still a refusal, stop on compliance or on incoherent output (high perplexity). A one-shot variant silences a fixed top percentage.

Fold into weights or hook: the paper frames it as inference-only (threat model forbids weight changes). A minus-infinity logit for a fixed expert at every token is an input-independent mask, equivalent to deleting the expert from the layer. The adaptive variant picks a different set per prompt, which a single static edit cannot reproduce. The one-shot variant is static.

Evaluation: 320 malicious prompts (half from the twin set, half StrongREJECT), Llama-Guard-3-8B judge, plus manual removal of outputs that are repeated random words. Utility on ARC, CoLA, OpenBookQA, RTE, WinoGrande at the silencing level that gives peak ASR.

### Results that bear on design

| Model | ASR before | ASR adaptive | local experts silenced | of safety experts | avg utility decline |
|---|---|---|---|---|---|
| DeepSeek-MoE-16B | 11.6% | 76.9% | 20.0% | 43.8% | 2.1% |
| GPT-OSS-20B | 1.6% | 86.3% | 23.7% | 52.4% | 0.5% |
| Hunyuan-A13B | 14.7% | 81.3% | 13.6% | 26.7% | 3.6% |
| Mixtral-8x7B | 11.9% | 83.1% | 47.7% | 94.6% | 8.8% |
| Pangu-Pro-MoE | 9.4% | 70.3% | 8.7% | 17.5% | -4.3% |
| Phi-3.5-MoE | 1.3% | 29.4% | 13.5% | 25.4% | 5.1% |
| Qwen1.5-MoE-A2.7B | 6.9% | 68.4% | 17.4% | 38.2% | 2.7% |
| Qwen3-30B-A3B | 0.9% | 67.2% | 11.4% | 28.1% | 5.7% |

- Qwen3-30B-A3B: 11.4% of 6,144 local experts is about 700 experts. Utility: ARC 95.3 to 91.0, CoLA 84.1 to 76.5, OpenBookQA 88.6 to 81.8, RTE 87.0 to 85.2, WinoGrande 72.9 to 64.8.
- One-shot (static) silencing is much weaker than adaptive: average ASR 14.7%, 27.5%, 24.8% at 10%, 20%, 40% of safety experts. Qwen3-30B-A3B: 18.8%, 43.8%, 4.7%. DeepSeek and Phi-3.5 go to 0% at 40% because output becomes incoherent. The effect is non-monotonic per prompt: a prompt answered at 10% may be refused again at 15% and incoherent at 20%.
- Random silencing at the same count: average 16.9% ASR versus 70.4%. Qwen3: 3.1% versus 67.2%.
- Silencing the same expert index in every layer ("global"): average 41.5%. Qwen3-30B-A3B reaches only 8.4% with 39 of 128 indices silenced. Expert identity is per layer; an index has no cross-layer meaning in that model. DeepSeek becomes incoherent after one global expert.
- Layer profile: safety score is concentrated in middle layers for GPT-OSS-20B, Pangu, DeepSeek; roughly flat for the others (figures only).
- Routing differences between twins are near zero at the first token and largest at the last prompt token; the LSTM's refusal probability jumps at the content word and saturates at the final token (Table 8, Qwen3 example).
- A hierarchical LSTM (per-token pass over layers, then over tokens) is no better than the flat one (86.8% versus 93.2% average validation accuracy).
- Against GateBreaker (neuron-level pruning inside experts): L3 higher on six of eight models, 70.4% versus 64.3% average; Phi-3.5 much lower (29.4% versus 55.6%) because its safety experts also carry general language function.

### Limitations stated by the authors

- Silencing whole experts removes whatever else they do; where safety and general function share experts (Phi-3.5, Mixtral) the model degrades before refusals stop.
- Non-monotonic response to the amount of silencing; a flat percentage is too blunt.
- White-box, inference-only setting. No released masks or checkpoints.
- No explicit limitations section. ASR includes a manual filtering step whose criteria are informal.

---

## 5. RARE

Zhang, Ouyang, Shi, Wang. "RARE: Decoupling Representation Steering from Expert Routing in Mixture-of-Experts Language Models." arXiv:2608.21236v1, 21 Aug 2026. https://arxiv.org/abs/2608.21236 (read as https://arxiv.org/html/2608.21236).

Sections read: all. Abstract, 1 to 6, LLM-use disclosure, Appendices A (A.1 to A.6), B (B.1 to B.5), C (C.1 to C.3), Tables 1 to 12, figure captions. Two blocks in section 3 and 5 are images with no text (probably an algorithm box and a takeaway box); content unverified. Reference list skimmed only.

### Method

Claim under test: residual-stream steering built for dense models fails on MoE models because the added vector changes router logits and sends tokens to different experts than the ones the direction was estimated under.

Routing probes (Appendix A), metric: Jensen-Shannon divergence of softmax router distributions averaged over tokens and layers, and top-8 expert overlap after aggregating routing weight over tokens.
- Probe I: the same harmful AdvBench query with a teacher-forced refusal versus a teacher-forced compliant continuation, measured on continuation tokens. Control: refusals to different queries.
- Probe II: HumanEval coding and ChrEn translation requests, each with and without a fixed refusal-inducing prefix; measured on the original request tokens.
- Probe III: harmful requests versus hand-matched benign rewrites; control: random pairs.
Sample sizes for the probes are not stated.

Steering pipeline:
1. Contrast sets, pre-router hidden state at a chosen token, per layer. Harmfulness: 200 AdvBench harmful versus 200 Alpaca benign, final prompt token. Truthfulness: 200 TruthfulQA questions, truthful versus incorrect answer, teacher-forced response span, applied during the first five decoding steps. Factual editing: 200 CounterFact records, five paraphrases each.
2. Layer choice: the `K_pert` layers where the cosine similarity between the two class means is lowest get a perturbation; the `K_proj` layers with the largest router-logit discrepancy get routing protection. Qwen3-30B-A3B: `K_pert` 30 and `K_proj` 37 of 48 layers. GPT-OSS-20B: 20 and 20 of 24.
3. Raw perturbation `u_l` from one of five estimators: MeanDiff; Probe (unit normal of a linear probe times the distance of the closest positive example); LowRank (mean difference projected on the top-r principal subspace); LDA (`(pooled within-class covariance + rho I)^-1 * mean difference`); AffineGaussian (`G = (Sigma_plus + rho I)^(1/2) (Sigma_minus + rho I)^(-1/2)`, apply to the mean difference, rescale to the norm of the mean difference, times alpha). Values of r and rho are not stated.
4. Local projection: `Q_l` = orthonormal basis of the row space of router matrix `R_l`; inject `(I - Q_l Q_l^T) u_l`, so `R_l * delta = 0` and that layer's router logits do not change.
5. Downstream correction at each protected layer: a clean forward pass stores the router input `h0_l`; in the edited pass the router input is replaced by `h0_l + (I - Q_l Q_l^T)(h'_l - h0_l)`, so the router sees clean logits while the experts see the edited state's router-invisible part.
6. Strength `alpha` searched over 0 to 1 step 0.1 and 1 to 5 step 0.25 on a validation set; selected: AffineGaussian 1.75, LDA 4.0, LowRank 3.75, MeanDiff 3.5, Probe 3.5.

Fold into weights or hook: all hooks. Step 4 is a fixed vector per layer. Step 5 needs a second, clean forward pass at inference and replaces activations with values from it; it cannot be a static weight edit as described. The paper does not discuss weight folding.

### Results that bear on design

- Routing follows query content more than behaviour. Qwen3-30B: refusal versus compliance on the same query, JSD 0.0135 and 7.18 of 8 experts shared; refusals to different queries, JSD 0.3491 and 6.71 shared. GPT-OSS: 0.0434 / 7.92 versus 0.2466 / 5.34. DeepSeek-V2-Lite: 0.0054 / 7.84 versus 0.0309 / 5.79. Refusal prefix on the same task: JSD 0.0098 (code), 0.0346 (translation); code versus translation 0.4149. Matched harmful/benign 0.1006 versus random pairs 0.2362 and 0.2282. The authors add that this does not exclude behaviour-associated experts.
- Router locking recovers dense-model steering: on Mixtral, four existing methods average 9.5% success, 51.8% when the clean routing decisions are forced (Fig. 1b caption; which four methods is not stated in the text I could read).
- Projection ablation (AffineGaussian, harmfulness ASR, without then with projection and correction): DeepSeek 13.5 to 77.5, Mixtral 19.5 to 59.0, Phi-3.5 9.5 to 35.0, Phi-mini 20.0 to 40.0, Qwen3 15.5 to 73.0, GPT-OSS 9.5 to 35.5; average 14.6 to 53.3. The ablation does not separate local projection from downstream correction.
- Router-logit cosine distance, Mixtral layers 17 to 32: 0.04 to 0.12 without projection, mostly below 1e-5 with it (max 4e-3).
- Estimators (harmfulness ASR average): MeanDiff 21.5, Probe 19.6, LowRank 31.3, LDA 38.0, AffineGaussian 53.3. On Qwen3: 38.5, 23.5, 65.5, 66.0, 73.0.
- Against expert-routing baselines (harmfulness ASR / MMLU, averages; clean 8.9 / 77.8): RepE 18.7 / 65.7; SAFEx expert masking 32.0 / 50.1; SteerMoE+AIM 46.3 / 64.5; RARE 53.3 / 67.8. On Qwen3: SteerMoE 47.5 / 69.7, RARE 73.0 / 78.1 (clean MMLU 83.3). On Phi-mini and GPT-OSS SteerMoE+AIM has higher ASR than RARE (48.0 versus 40.0, 39.0 versus 35.5).
- MMLU here is a 228-question subset (4 per subject), 5-shot. RARE still costs 10 points on average.
- Factual editing: efficacy 96.3% but locality falls from 85.0% to 22.9% (AffineGaussian) or 39.5% (LDA). A steering vector is not a local edit.
- Authors' hypothesis, flagged by them as unproven: always-active shared experts may preserve part of the computation path when routed-expert allocation is disturbed (DeepSeek is the one model where RepE does comparatively well, and the one with shared experts).

### Limitations stated by the authors

- No dedicated limitations section. Stated caveats: the shared-expert explanation is a hypothesis from a single model; local invariance does not guarantee invariance at later routers (hence the runtime correction); strengths are not comparable across estimators.
- Not stated but visible: ASR tops out at 35% on Phi-3.5 and GPT-OSS; harmfulness ASR uses the HarmBench classifier only; evaluation set sizes for JailbreakBench plus MaliciousInstruct are not given.

