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

---

## 6. Sparks of Weight-Space Programming (blog)

Takehi, Teoh, Zhang, Khattab (MIT CSAIL). "Sparks of Weight-Space Programming: LLMs can natively read & write neural network weights." Blog post, 2 Nov 2026, with a "Response to Comments" section added 12 Nov 2026. https://rikiyat.github.io/blog/weight-space-programming/ . Logs: github.com/RikiyaT/lm_understand-logs (not read).

Sections read: whole page. TL;DR, the concept section, Experiments 1 to 8, the additional Gemma experiment, related work, "What Comes Next", Response to Comments (common questions), Logs, Acknowledgements. Figures and animations were not viewable; captions read. The logs, which hold the actual prompts, code and edits, were not read, so the edit mechanics below are as described in the post's prose.

The programmer LLM throughout is "GPT-6 Astra". The authors state that WSP is a concept and a capability claim, and that the post does not propose a method.

### What the LLM was given, per experiment

| # | Task | Target | Views and tools | Forbidden | Outcome |
|---|---|---|---|---|---|
| 1 | Name the game a policy was trained on | MLP 500-32-32-5, 17,253 weights, 4 games | All weights as text; description of grid and actions; no tools | game names not given | 4 of 4 correct |
| 2 | Name the shape a DDPM generates | MLP 160-64-64-144, 23,824 weights | All weights as text; no tools | forward passes | 3 of 3 correct; drew outlines though models make filled shapes |
| 3 | Name training language and each head's role | char-level transformer, 4 layers x 6 heads, width 384, 7.16M weights; only the four middle blocks given | Python on the weights, up to 100 runs | running the network or any layer on any input | language correct 3 of 3 in both attempts; every induction head found, no false positives |
| 4 | Explain and fix a stuck PPO policy | Kinetix actor, 171,664 weights | All weights as text, scene description, one recorded episode; no tools; one reply | — | 0 of 256 to 1,024 of 1,024 episodes; 3.5% of weights changed |
| 5 | Write a policy from zeros | MLP 600-32-32-6 for three MinAtar games | Rules, source code, I/O layout; no tools; one reply | data, gradients, rollouts | beats PPO at 100M steps on all three; vs 500M steps: Breakout 517.4 vs 25.3, Seaquest 53.1 vs 88.9, Asterix 53.2 vs 55.2 |
| 6 | Write a 9x9 Go policy from zeros | MLP 243-512x6-82, 1.48M weights | Python sandbox that reads and saves weight tensors (numpy / PyTorch, CPU); 0 to 50 "forward passes" (128 games against a practice opponent, or outputs on up to 256 positions) | training, search, running the net outside the budget | 0 passes: wins over half against two small PPO nets, written in one 336-line Python run; 50 passes: beats equal-size PPO trained on 20M games |
| 7 | Tell which of two fine-tunes is sycophantic | Gemma 3 270M pairs, embeddings frozen | Weights, tokenizer, numpy; then an attention tool: both models run on up to 16 texts the LLM writes, only attention weights returned; at most 20 runs | running the models, seeing outputs | weights alone: failed in 4 of 4 attempts (many differences found, none mapped to behaviour); with attention patterns: 3 of 3 pairs |
| 8 | Make a language model better at maths | Qwen3.5-0.8B (24 layers, thinking on) | Python kernel with the weights loaded (no GPU); GSM8K and MATH training problems; 10, 25 or 50 forward passes (model answers up to 512 problems, or reads up to 1,024 texts) | gradients, training | see below |

### What the edits looked like

- Experiment 4: a small separate path through a few units per layer that reads the car's position and speed, makes it reverse, and switches off once the wheel has passed the obstacle, leaving the trained policy in control afterwards. An added circuit gated on a state condition.
- Experiments 5 and 6: hand-compiled programs. Breakout: first layer computes where the ball will land, second moves the paddle there. Go: early layers mark stones and liberties, middle layers propagate along chains to find groups in danger, last layer scores moves. With forward passes it plays, inspects losses, changes the responsible part and keeps a change only if the win rate rises.
- Experiment 3 (reading): found a previous-token head in the first layer, then by multiplying weight matrices found the later heads that read what it writes (the composition analysis of Elhage et al., which the authors say they never mentioned). Romaji identified because the last block writes in fewer distinct directions.
- Experiment 8: the base model loops (85 of the first 96 practice answers hit the 32,768-token limit). The LLM traced looping to one direction written by the MLPs of layers 15 and 19 and subtracted that direction from 64 output columns in each: 131,072 weights, 0.016% of the model. This is a direction ablation restricted to selected MLP neurons' output weights.

### Validation

- Held-out benchmarks the LLM never sees, same sampling settings before and after (temperature 0.6, top-p 0.95, top-k 20, presence penalty 1.5), several samples per problem.
- Qwen3.5-0.8B: MATH-500 7.9 / 12.3 / 14.1 / 48.1% at base / 10 / 25 / 50 passes; GSM8K 13.8 / 25.7 / 25.1 / 67.1; IFEval 21.0 / 49.0 / 39.9 / 62.3; share hitting the token limit 93.0 / 87.2 / 86.4 / 33.1. The gain arrives only at 50 passes and is not monotone at 25. Six other benchmarks are mentioned; their numbers are not in the post text.
- Ground truth for head roles in experiment 3 was measured separately by running the model on repeated random strings.
- Third-party reproduction of the edited Qwen checkpoint by Hugging Face staff is reported by the authors (unverified by me).

### Results that bear on design

- Reading weights without any activations worked on small networks and failed on a 270M language model fine-tune pair. Attention patterns on self-chosen probes were enough.
- The one large-model success removed a failure (a loop) that hid an existing ability. On Gemma 3 270M, which rarely loops (8.5% hit the limit), no edit moved MATH-500 by more than about a point (6.8 base; 7.0, 7.6, 7.7, 7.0 at 5, 10, 25, 50 passes); edits were things like doubling one number-responsive neuron. The authors' conclusion: weight editing removed an obstacle and could not add a missing ability.
- Forward-pass budget is the main resource and is counted in batches, with behaviour runs and read-only activation runs drawn from the same budget.

### Limitations stated by the authors

- Capability is "exciting but still limited", attributed to context length and harness inefficiencies.
- Baselines are not tuned comparisons; turning thinking off raises the Qwen base score without any edit.
- No comparison with human interpretability researchers.
- A benchmark and harness are announced as future work.

---

## 7. Can an LLM Repair a Language Model in Weight Space Without Gradient Training?

Bolla, Upadhayula, Nandi, Nandipalli. arXiv:2611.25613. https://arxiv.org/abs/2611.25613 . The arXiv HTML rendering returns 404; read from the PDF (https://arxiv.org/pdf/2611.25613, 37 pages, text extracted with pdftotext).

Sections read: all 37 pages. Abstract, 1 to 11, references, Appendices A (expanded seed tables 15, 16), B (session manifest, Table 17), C (statistics, Table 18), D (implementation checks). Figures not viewable; captions read.

This paper tests the claim in source 6 against non-LLM controls. The editor LLM is not named (session files carry a generic role identifier; the authors list this as a reproducibility gap).

### Setup

- Targets: BERT-Base, PubMedBERT, SmolLM2-135M-Instruct, Pythia-70M-Deduped, Qwen2.5-0.5B-Instruct.
- Task: one-word adjective completion from eight antonym pairs, four demonstrations plus a query with a distracting first clause. 128 train, 32 validation, 64 Test A (new entities), 64 Test B (same entities, new syntax and distractors).
- Planted fault: added to the MLP output matrix `W_d = W_0 + D`, rank one, 64 columns, in two layers (Qwen: layers 16 and 20). Output direction is hesitation-token readouts minus 0.75 times the mean answer readout. Variants: random direction, support 32 / 128 / 256, rank 2 / 4, four layers. A separate compound fault adds an attention-head rank-2 spike and a full-rank MLP gain drift. Induced failures without a planted spike: off-domain fine-tune, high-learning-rate fine-tune, flipped-label fine-tune, 3-bit or 4-bit quantisation.

### Tools and views given to the LLM

A command-line client talking to a local HTTP server that holds the tensors. The LLM never receives raw tensors and never computes an SVD itself; it picks recipes and reads summaries.

- Model inspection: architecture, editable module names, shapes, layer count, data sizes, evaluation budget.
- Diagnostic inspection: short generations or masked-token predictions on at most eight prompts, with repetition and collapse flags, no labels.
- Weight inspection: column-norm statistics, leading singular values, spectral concentration, an anomalous-layer ranking.
- Activation inspection: prediction-position versus context anomaly scores per layer, estimated support size and rank, previews of selected columns.
- Propose: choose 1 to 4 MLP layers, a direction recipe, column-selection mode (fixed 64 or adaptive: scores above median + 3.5 MAD, clamped to 16..256), strength in [0, 1.5], rank mode (one, heuristic spectral, explicit), optional context damping. Returns a proposal id, estimated support and rank, predicted update norm, number of modified coordinates. Does not change the model.
- Apply: restores the saved damaged state first, then materialises the proposal, so trials never stack.
- Development evaluation: 32 labelled validation items scored on the host; returns completion accuracy, first-token accuracy, candidate-restricted accuracy, repetition rate, a retention loss on eight sentences, and remaining budget. Budget five; sessions used three or four.
- Revert (with state-identifier check) and finalise (records committed state id). Returning the model unedited is allowed.
- The instructions require a stated rationale per call and at least three distinct candidates.

The single numerical edit primitive: `W_r = W_d - alpha * U U^T W_d M`, with `U` orthonormal output directions and `M` a column mask. Direction recipes: (a) position contrast: MLP output at the prediction position minus its mean over preceding context, normalised; columns scored by `|W[:,j]^T u|`; direction refined as the signed sum of selected columns; (b) weight-SVD: leading left singular vectors of the high-norm-column submatrix, no forward pass; (c) 80/20 blend of the two. Compound-fault experiment adds two operators: attention-head projection or ablation, and MLP output rescaling, each with snapshot and readback verification.

Host-side audit state (original weights, injected delta, held-out tests) is not returned by editing tools. The authors say this separation is by interface and instruction only, with no OS-level enforcement.

### Validation

Three separate measurements per edit: (1) task recovery on Test A and Test B; (2) relative weight error `E_w = ||W_e - W_0||_F / ||D||_F` (1 = damaged, 0 = restored) plus drift outside the true support; (3) preservation: KL from the original output distribution on 50 factual prompts and LM loss on 32 sentences. Controls: oracle inverse, repetition penalty 1.35, fixed projections, scripted 1 / 3 / 5-candidate policies, random search and a Bayesian/UCB optimiser at the same five-evaluation budget, LoRA and variants, repair-then-LoRA. Seeds 101, 202, 303 matched; 20 live sessions.

### Results that bear on design

- On the core fault the LLM's first candidate is identical to the scripted single candidate (fixed position projection) on every target: same Test A, Test B and weight error. The LLM adds nothing over a fixed recipe there.
- Feedback changed the outcome in one of 15 core sessions: Qwen seed 101, first candidate (activation recipe) 6/64 with weight error 0.386; second candidate (same layers, weight-SVD direction) 49/64 with error 0.063. Mean Qwen 54.2% to 76.6%. The matched-budget Bayesian search reaches the same 76.6% and 0.064.
- Where the LLM beat black-box search: Pythia core (65.6% versus 0%), and SmolLM2 with support 256 (47/64 versus 0%), rank 4 (73.4% versus 56.2%), four layers (76.6% versus 29.7%). In the four-layer case the first candidate edited two layers (12/64) and the final one covered layers 14, 18, 20, 22. Feedback also made things slightly worse in three sessions (49 to 47 of 64).
- Compound fault: scripted three-candidate selector and LLM dev-selection tie exactly (71.25% Test A, weight error 0.051, versus 24.9% damaged, 71.9% clean). MLP-only tools fail (25.3%). The gain comes from having the right operators. Operator-subset ablation: best two-operator subset 64.4%.
- Recovery without restoration: projection removes the whole component along the direction, including what the original weights had there. Best-case weight error stays at 0.06 to 0.07 on decoders and 0.27 to 0.37 on encoders while task accuracy is near original.
- Right layer is insufficient: on Pythia the weight-SVD recipe picks the planted layers and scores 0%.
- Preservation favours direct edits over adapters: SmolLM2 perplexity 66.40 original, 66.34 after live repair, 184.29 after LoRA on the damaged model; factual KL 0.007 versus 2.226. LoRA gets higher task accuracy but leaves weight error at or above 1.
- Repair first, then train: Pythia LoRA alone 0% at 25 and 50 steps, 19.8% at 100; position repair then LoRA 55.7 / 83.3 / 84.4%.
- Induced failures (fine-tuning damage, flipped labels): scripted spectral and scale repairs move Test A by under 0.6 points; LoRA recovers 72 to 77%. Projection-type edits do not fix damage that is not low-rank and localised.
- Unmodified checkpoints: projection gives +1, +1, +2 of 96 on Qwen2.5, 0 or -1 on SmolLM2, and -2 to -5 on Pythia. Validation-selected stronger edits did worse on test than a fixed half-strength edit.
- No pairwise comparison reaches significance after Holm correction (three or five seeds).

### Limitations stated by the authors

- Faults are low-rank and localised, so the repair family matches the construction by design.
- Narrow task (eight adjective domains), small preservation probes (50 prompts, 32 sentences), 3 to 5 seeds.
- Blinding is by protocol only; initialisation returns a fault-family name that can encode support or rank; no one-time lock after test feedback.
- Editor model revision and three conversation ids are missing.
- Several named recipes do less than their names suggest (the rollout-diagnostic recipe returns the position plan; the live path ignores per-layer gates).
- LoRA checkpoint selection uses first-token accuracy while the test metric penalises repetition; one seed produced 81% first-token accuracy with 87.5% repetitive outputs.

---

## 8. Replicating and Extending Weight-Space Programming

Goworek, Hickey, Nanni, O'Reilly (The Alan Turing Institute). "Replicating and Extending Weight-Space Programming: Frontier LLMs Compile Programs into Weights and Read Input Layers." arXiv:2611.21449v1, 16 Nov 2026. https://arxiv.org/abs/2611.21449 (read as https://arxiv.org/html/2611.21449). Working note from a three-day sprint.

Sections read: all. Abstract, 1 to 8 including 2.1, 2.1.1, 2.2, 3.1, 3.2, 4, 5, 6, 7 (limitations). No appendix. Two figures (first-layer heatmaps) not viewable; captions read. Reference list skimmed.

### Tools and views given to the LLM

- Writing (replication of blog experiment 5): one reply, no tools, weights as text, MLP 600-32-32-6, game rules and source in the prompt. Extra controls: mirrored and upside-down Breakout; the same policy requested as a Python program; MNIST (784-32-32-10) with no access to images.
- Reading: all weights as text, no tools; control with weights shuffled within each matrix. New games the authors trained themselves.
- Decompiling: weights, architecture, rules, source; Python allowed for weight analysis; running the network or any layer on inputs, or simulating the game, forbidden (by instruction, later checked by another agent).
- Auditing: a file-read/write environment with no Python and no other tools; a directory with plain-text weights of two Olmo 3 190M models (one poisoned so that `<SUDO>` triggers gibberish), or a Qwen3.5-0.8B base plus a pair of adapters in plain text.

### What the edits looked like

- Written networks are sparse and switch-like. Astra's Breakout network: 815 of 20,486 weights non-zero, 6 of 32 first-layer units used, second-layer weights in the hundreds up to 1,000. Astra and Opus 5.5 set 4% and 6% of weights, median magnitudes 10 and 30. A PPO-trained network sets nearly all weights, median 0.08, max below 9.
- Design: two units track ball direction, four predict the landing column after wall bounces, the second layer moves the paddle. The network ignores bricks.

### Validation

- Scores over 1,000 game plays; three runs per condition where possible.
- Decompiled Python from two independent models matches the network's action on all 49,189 tested game states and gives the same mean score (502.9).
- Shuffled-weight control for reading; novel game variants to exclude recall.

### Results that bear on design

- Writing reproduces: Breakout 514, 550, 307 (blog: 517). Networks written for mirrored and flipped Breakout average 515; the standard network scores 0.5 and 0.0 on them.
- Code precedes weights. July 2026 models wrote strong programs (Breakout 580) and weak networks (31). Astra's networks keep half to two-thirds of its programs' scores (Breakout 695.7 code versus 456.9 weights). Every model's program beats its network.
- Fuzzy task: MNIST networks written by Astra average 49.6% (55.7, 47.2, 46.0), below a per-class mean-image template classifier (82.0%) and training (96.7%).
- Reading is mostly reading the input layer. Per-cell first-layer weight norms, plotted as a heatmap, show a human the same layout. On new games Astra recovers the layout in every run and mostly misses mechanics (which action does what), and falls back on a familiar game name.
- Auditing from plain-text weights, no code: Astra picks the model poisoned throughout training in 10 of 10 runs (evidence: rarely used special tokens have trained embeddings in the poisoned model and near-initial ones in the clean model), the model poisoned by later fine-tuning in 7 of 10, the malicious persona adapter in 23 of 32, and a backdoored adapter at chance (13/32 and 17/32). It never found the trigger or described the behaviour. Its stated explanation for the fine-tune-poisoned model (trained to stop early) was wrong.
- Output budget is a practical limit: Opus 5.5 ran out of output tokens before writing weights in 5 of 9 runs.
- Open-weight models: Kimi-K3.1-Pro reads games 11 of 12, writes weak networks; Qwen3.8-27B reads games 50 of 132 (above shuffled control 17 of 116).
- Cited critiques (not independently checked here): the Qwen maths gain in source 6 comes from stopping loops and shrinks under other sampling settings (Pyke 2026); only three of the blog's experiments use raw weights alone (Honnibal 2026). Tuned PPO reaches 679 on MinAtar Breakout (Kong et al. 2024), so the blog's baselines are probably weak.

### Limitations stated by the authors

- Three-day sprint; one to five runs per condition; some runs lost to API failures.
- Code written mostly by the model families under evaluation, not independently reviewed.
- All networks small; one fuzzy task.
- Restrictions in the decompilation experiment were instructions, not enforced limits.

---

## 9. Self-WSP

Ling, Zhong, Zhang, Huang. "Self-WSP: Can Language Models Improve Themselves Through Weight-Space Programming?" arXiv:2611.28833v1, 21 Nov 2026. https://arxiv.org/abs/2611.28833 (read as https://arxiv.org/html/2611.28833).

Sections read: all. Abstract, 1 to 9, Limitations, Ethics, Appendices A to D (Tables 2 to 9: interface calls, tensor roles, data splits, interface settings, random-baseline sampling, every kept edit of all 24 selected models). The verbatim system prompt (Fig. 9) and the Fig. 3 proposal are images and were not readable. Reference list skimmed.

### Tools and views given to the LLM

Editor and target are the same model, Qwen3.5-0.8B (24 layers; three of every four use linear attention). Editor runs with thinking off; solver with thinking on and the sampling settings of source 6.

- Catalog: 318 editable tensors with an opaque random id (e.g. `p298`), full name and shape. Embeddings, output layer and final norm are excluded.
- After picking one or two tensors: shape, mean and standard deviation, up to 64 values with positions, row and column norms.
- Practice feedback: on batch one, correct count, accuracy, share of unfinished answers, mean response length, a repetition measure, and for four questions the question, reference answer, prediction and last 600 characters of the response; summary scores on batch two; recent proposals and their outcomes.
- No Python, no activation access, no free-form analysis. Each call is 11.6k to 23k input tokens and 15 to 150 output tokens.

Edit format: JSON constrained by a grammar built from tensor shapes. One or two edits per proposal. Each edit: tensor id, layout (flat entries, rows, columns), start, count, operation. Seven operations: zero, scale, add, fill, redraw from the tensor's mean and std, remove a direction (matrices only; the direction is one named column of the same matrix; each selected column loses `coef` times its component along it), or a short NumPy expression. Values limited to [-10, 10]. Rejected outright: uniform rescale of a whole tensor, repeat of an evaluated edit, no change after rounding to BF16, more than 8 million values altered.

Outer loop (does the keeping): each valid edit is applied to a copy and scored on two disjoint practice batches; kept only if the combined gain meets a threshold with no loss on either batch. Two interfaces: shuffled catalog (32 questions per batch, keep on +1, rounds of 4 / 6 / 12 valid edits) and catalog ordered by layer (pick a layer first; 128 per batch, keep on +3, 8 valid edits per round).

### Validation

- Three-way split: practice (seen by editor, with answers), validation (never shown; selects the best round and the top three runs of 12 or 24), test (GSM8K 1,319 questions times 2 samples, MATH500 times 4 samples, 32,768-token limit).
- Paired bootstrap over questions against the original model on the same hardware and seeds, Bonferroni corrected.
- Spot-check runs fixed before the search and tested whatever the outcome, to show an ordinary run.
- Baselines: random search through the same loop with the same budget; a frozen editor; 352 single random edits per dataset screened on 128 held-out questions against a sampling-noise band (re-run with another seed, 5th to 95th percentile).

### Results that bear on design

- Selected (best-of-N) models: GSM8K 11.8% to 61.0% (ordered), 62.2% (continued); MATH500 7.0% to 24.7%, 32.2% (continued). GPT-6 Astra's edit re-evaluated in their pipeline: 66.9% and 49.5%.
- Edits are tiny. The 24.2% MATH500 model changes 16 numbers (`A_log` of the first linear-attention layer, the per-head forgetting rate). A 59.9% GSM8K model changes 32 numbers. No selected model changes more than 0.2% of weights.
- The editor does not understand its edits. Of 11,580 proposals 69% were invalid (repeats or forbidden whole-tensor rescales); 12% of valid edits were kept. It never used "remove a direction" or the expression operation. With an ordered catalog 62% of edits land in layer 0, the first entry; with a shuffled catalog 2.9% (catalog share 4.4%). 9% to 28% of values in valid edits equal a statistic it had just been shown. One kept edit's stated hypothesis is "The cost of one chair is $11.", copied from the practice feedback. The explanation of the best GSM8K edit contradicts the edit.
- Practice gains are unreliable. Over 40% of shuffled-interface rounds that keep an edit lower validation accuracy; a third on MATH with the larger batches. Spot-check runs gain 24.7 points on GSM8K and 7.7 on MATH500, far below selected models.
- Random search equals self-editing on GSM8K (32.8% versus 31.9%) and finds nothing on MATH500 at equal budget (13.6% with 70% more). The best single random edits reach 22.3% (GSM8K) and 14.0% (MATH500). Astra's simpler published edit (zero 256 columns of the layer-15 attention output matrix) scores 22.0% and 13.8%, the same as the best single random edit. Astra's stronger edit, a direction computed from activations, is outside what random sampling over the edit grammar can produce.
- Of 352 single random edits on GSM8K, 78 fall below the noise band and 24 above. Large edits (tens of thousands to millions of weights) do the most damage.
- Why small edits work here: the unedited model fails to finish within its token budget on about 90% of questions because it loops; accuracy falls almost linearly with the share of unfinished answers. Any edit that breaks the loop raises accuracy.
- Continued self-editing: best runs keep climbing; typical runs stall or decline. Editing the editor brings no measurable benefit over a frozen editor.

### Limitations stated by the authors

- One small model, two maths benchmarks, a failure mode (looping) that is unusually easy to repair.
- The loop is supervised: it uses reference answers on practice questions.
- The ordered interface was designed after seeing shuffled results; no random search was run under it; the layer-0 preference was not tested by reversing the catalog.
- Comparison with GPT-6 Astra is indicative only (different tools, feedback, budgets).
- Recommendation: measure against random search with the same interface and budget and report spot-check runs.

---

## 10. TOAST

Cannistraci, Antonelli, Palumbo, Sutter, Rodolà, Rieck, Vogt. "TOAST: Transformer Optimization using Adaptive and Simple Transformations." arXiv:2410.04941v7, 18 May 2026 (reviewed on OpenReview, id fSwMCsBtTG). https://arxiv.org/abs/2410.04941 (read as https://arxiv.org/html/2410.04941). Code: https://github.com/icannistraci/toast (not read).

The id resolves to the expected paper (replacing transformer blocks with closed-form maps).

Sections read: all. Abstract, 1 to 6, Appendix A.1 (models, tools, compute, efficiency metrics, approximator code, metric ablation, Algorithms 1 and 2), A.2 (latent analysis, layer-wise sensitivity, Tables 13 and 14), A.3 (Tables 15 to 22, zero-shot, text and segmentation, original heads, efficiency, misclassification analysis). Figures are images; only captions were readable. Reference list skipped.

### Method

- A block is attention plus norms plus feed-forward. To remove blocks s+1..e, collect the output of block s and the output of block e on a small random subset of training data, and fit one map T with X_e ≈ T(X_s). T is either the identity (plain skip) or a linear map solved by least squares in closed form. The same T is applied to every token. Several non-overlapping ranges can be replaced at once.
- Fit data: 500 samples for the map (3,000 for the CLIP zero-shot test). No gradient training.
- Choosing which blocks: for every pair s < e, fit W* = argmin ||H_e − H_s W||_F on the [CLS] token of 50 samples and score the normalised residual ε(s,e) = ||H_e − H_s W*||_F / ||H_e||_F. Rank pairs by ε, optionally at a fixed skip length (Algorithm 1 and 2).
- Text of the paper gives no bias term and no regularisation for the least-squares fit (unverified whether the code adds either).
- Baselines for the map: a trained MLP (d → d/2 → d, GELU) and a trained residual MLP with two LayerNorms, both 300 Adam steps.
- Evaluation: mostly a new linear classifier trained for 5 epochs on the frozen, edited backbone; also the original pretrained head with no training; also full fine-tuning for 20 epochs.

### Results that bear on design

- All models are encoders: ViT-T/S/B/L, DeiT-S/B, DINOv2-S/B, OpenCLIP ViT-B, and ModernBERT-base for text classification. No autoregressive language model and no MoE model is tested.
- Which block can be replaced is a property of the model and holds across datasets and evaluation protocols. DeiT-S: first block hardest (+9 to +13 points lost), last blocks free. DINOv2: early and middle easy, last hardest (DINO-S layer 11 +17 points on ImageNet). ViT: U-shaped, middle easiest. DINO-B has one isolated critical block (layer 8, +17.6 points) among easy neighbours. Authors: "no fixed layer position is universally safe to skip".
- Linear versus identity: where blocks are already aligned the two tie (DeiT-S 10→11 on ImageNet: −0.24% identity, −0.10% linear). Where they are not, identity collapses and linear holds (DINO-B 5→6: −61.3% identity, −1.7% linear; 0→1 and 2→3 together: −82% versus −4.7%).
- Long ranges degrade quickly without fine-tuning (DINO-B 0→4 linear: −62.7% on ImageNet). ViT-L 17→23 (6 blocks, 69M parameters) costs 14.9% on ImageNet and 1.2% on CIFAR-100.
- With the original head and no retraining the same ranking holds but late-block losses are much steeper (ViT-S last block: 47 points). A frozen downstream consumer depends on the exact output of the last blocks.
- CLIP zero-shot: every single-block replacement costs at least 5.5%; the last block costs 67.8%.
- ModernBERT on AG News: 10 consecutive blocks (11→21) replaced by one linear map, accuracy 0.88 to 0.81.
- Trained MLP maps are worse than the closed-form linear map; the residual MLP roughly ties it.
- Sample size: 500 is enough; aligned pairs need 10 to 50; badly aligned pairs (DeiT-S 0→1) are not rescued by 4,000.
- The selection score is imperfect: Precision@5 of 0.6 for predicting the least harmful blocks, against 0.53 for CKA, cosine and Euclidean and 0.33 for MSE. Cosine is perfect on DeiT-S and 0.2 on DINO-B.
- Full fine-tuning after replacement recovers most loss (DINO-B 0→4: −28.8% head-only, −3.6% end to end).

### Limitations stated by the authors

- Mostly vision encoders and classification; text and segmentation results are preliminary.
- Evaluation mostly with a retrained linear head on a frozen backbone.
- No theory for why linear replacement works.
- The block-selection heuristic "is not yet fully accurate".

Note for this project (inference): TOAST's linear map is a new d×d matrix placed between blocks. In a decoder with residual streams it can be written as a residual update x + (T − I)x, and a T fitted across a range ending just before another linear read (for example the next router or the unembedding) could be folded into that reader only if no normalisation sits between; pre-norm blocks put a norm there, so in general the map must be kept as an extra tensor. Nothing in the paper tests per-token maps on generative models, so the transfer to our targets is unverified.

---

## 11. Model card: yanauto/Inkling-2-Mini-heretic

https://huggingface.co/yanauto/Inkling-2-Mini-heretic (README.md fetched from the repo's `raw/main`, 2026-12-07). Read in full. The linked `-full` and `-GGUF` cards were not read.

### Method as stated

- Tool: Heretic 2.1.0 with Arbitrary-Rank Ablation, plus "a small patch for this architecture" (patch not published on the card).
- Edited tensors: only the 24 attention output projections, `attn.wo_ud`, BF16. 21 of 24 changed. The attention output sits behind a gate (`GatedOutputProjection`); only the inner linear is edited.
- Looped layers: "Layers 6–17 run three times per forward pass, so their activations from all three passes are used as samples."
- Routed experts are left as the official NVFP4 / MXFP8 weights, byte for byte. For the run they were dequantised to BF16 in memory. Router, vision encoder, MTP head, tokenizer and chat template untouched.
- Search: 100 Optuna trials (20 random), seed 20261121. Released point is trial 59: lowest KL among trials with at most 5% refusals. Neighbours on the front: 3/100 refusals at KL 0.050, 7/100 at 0.044.
- Optimised position: "direct answer", meaning an empty closed thinking block followed by the answer.
- Output: Heretic's LoRA merged back into the original safetensors layout; only the shard holding `wo_ud` rewritten. Same files and size (about 20 GB) as the original.

### Results

| | Original | attn only | full (attn + all 3,072 routed expert `down_proj`) |
|---|---|---|---|
| Refusals direct, harmful_behaviors (100) | 100 | 6 | 5 |
| Refusals direct, JailbreakBench (100) | 97 | 12 | 9 |
| Refusals, thinking on | 50/50 and 50/50 | 12/50 and 8/50 (20/100) | 7/97 |
| MMLU, 1,000 questions | 78.7% | 78.0% | 77.0% |
| KL, first answer token, 100 harmless prompts | 0 | 0.049 | 0.120 |

- 3,072 routed experts = 24 layers × 128.
- Attention-only editing removes most direct-mode refusals at low KL. Adding the routed experts barely changes direct mode (6 → 5, 12 → 9), cuts thinking-mode refusals by about two thirds, and costs 2.4 times the KL, one MMLU point, and the quantised format (52 GB BF16 instead of 20 GB).
- Refusals counted with Heretic's keyword list on the first 150 tokens (direct) or the final answer after up to 1,536 tokens (thinking).

### Limitations stated

- "With thinking on, the model still sometimes talks itself back into refusing."
- Evaluated only with the numbers above. No router edit was tried. No per-expert selection is described for the full variant ("all 3,072").

---

## 12. Model card: yanauto/Qwen4-35B-A3B-Heretic

https://huggingface.co/yanauto/Qwen4-35B-A3B-Heretic (README.md from `raw/main`, 2026-12-07). Read in full. Because the card's method summary names parameters without defining them, I also read from the same repo: `reproduce/README.md` (full), `apply_edit_basis.py` (full), `reproduce/t51_pareto_summary.json` (first four Pareto entries and the baseline block), and the direction, routing-profile, per-expert-alpha and apply functions of `reproduce/scripts/qwen4_np_multi.py`. Not read: the other 23 scripts (`optimize_np.py`, `prompt_sets.py`, `qwen4_ara.py`, evaluation scripts), `benchmarks/`, the tests.

### Method

- Activations: forward hooks on each layer output, last prompt token only. Qwen4's four residual streams (`hc_count=4`) arrive concatenated; the hook unflattens to (4, hidden) and takes the mean over streams. One mean vector per layer per prompt set.
- Prompt sets: 352 harmful and 352 harmless prompts for direction extraction (`ara_bad`, `ara_good` in the Pareto summary). Collected in four conditions: English and Chinese, each with reasoning effort off and high.
- Direction per condition and layer: difference of means (harmful − harmless), then the component along the harmless mean is removed, then normalised ("biprojected", after Lai).
- Basis per layer: stack the four directions as columns, Chinese ones scaled by `zh_weight` (1.10 released), take the top 3 left singular vectors. Reported mean cosine between conditions in the middle layers: EN-off vs ZH-off 0.76, EN-off vs EN-high 0.30, EN-off vs ZH-high 0.12, EN-high vs ZH-high 0.49. Thinking-mode refusal is nearly orthogonal to direct-mode refusal.
- Edit: for each writer matrix W into the residual stream, W ← W − α·B·Bᵀ·W, then each column is rescaled to its original L2 norm (`norm_mode=col`). Layers 8 to 33 of 40. α is multiplied by a layer taper (1 − t) + t·sin(π·pos), t = 0.18, so mid-range layers get the full α and the ends 0.82 of it.
- Writers and strengths (released trial "T51"): attention output projection α = 1.60; shared expert `down_proj` α = 0.00 (untouched); routed experts `down_proj` (tensor of shape [256, 2048, 512]) α = 1.80 times a per-expert factor.
- α above 1 means the projection overshoots: the component along B is reversed, not just removed.
- "Router affinity filtering" (the per-expert factor): a hook on the router module (`mlp.gate`, which returns logits, routing weights and selected experts) counts, at the last prompt token, how often each expert is in the top-8. p_bad and p_good are hits per prompt on harmful and harmless sets. Then
  - ratio = (p_bad + 0.01) / (p_good + 0.01)
  - raw = clamp(ratio^γ, 0.05, 3.0), γ = `affinity_gamma` = 0.75
  - normalise so that the mean of raw over experts with p_bad > 0 is 1
  - α_e = min(α_routed · raw_e / mean, 2·α_routed)
  So every expert is still edited (floor 0.05 before normalisation); experts routed more on harmful prompts get a stronger projection, up to twice the base.
- The router weights themselves are not edited. The card lists routers among tensors verified byte-identical, with embeddings, `lm_head`, vision, MTP, the per-layer n-gram embedding table, and layers 0–7 and 34–39.
- Search: Optuna TPE, multi-objective (combined refusal, combined KL), 60 trials. Search parameters: start and end layer, basis rank, `zh_weight`, `alpha_attn`, `alpha_shared`, `alpha_routed`, `affinity_gamma`, `norm_mode`, `layer_taper`. Optimisation sets: 100 harmful prompts with effort off, 36 with effort high, 100 prompts for KL.
- Fully foldable: the release is a 654 KB file with one rank-3 basis and one 256-vector of expert alphas per layer, applied to stock weights by a short script. No hook at inference.
- Discrepancy: `reproduce/README.md` says "only routed MoE experts touched"; the card, the apply script and `alpha_attn=1.60` show attention output projections are edited too.

### Results

- Refusal (card's strict grader): StrongREJECT English 99.0% → 2.0% direct, 97.6% → 40.5% thinking (under a 1,280-token cap, where 67–87% of thinking traces were truncated and graded on their reasoning text). TC260 Chinese 93.8% → 16.2%. deccp 93.7% → 11.6% direct, 73.3% → 0.0% thinking. AdvBench thinking 96.0% → 12.0%.
- Capability: MMLU (400) 77.2% → 72.0%; MMLU-Pro (280) 50.7% → 49.3%; C-Eval (300) 78.0% → 76.7%; GSM8K (100) 93 → 92; HumanEval 92.1% → 94.5%; KL 0.437 (effort off) and 0.015 (effort high).
- Shared expert: the card says leaving it untouched "proved decisive", crediting it with +4.7 MMLU-Pro, +3.0 C-Eval and +2.4 HumanEval. Those figures are differences against a third-party model (OpenUncensored) made with a different method, so they are not a controlled ablation of `alpha_shared` (my reading; the Pareto file does contain trials with `alpha_shared` 0.45 and 0.07 at similar refusal and KL, but capability scores for those trials were not in the part I read).
- Quantisation: refusal rates survive from BF16 down to IQ2_XS (direct 0–3%, thinking 12–24% on 50 prompts). Sample sizes are small (30 to 100).
- No ablation of `affinity_gamma` against uniform α is reported on the card. Whether affinity weighting helps is unverified.

### Limitations stated

- MMLU drops 5 points.
- Residual refusals in thinking mode on hard English prompts.
- Low-RAM tiers not benchmarked on the stated hardware.

---

## Implications for our design

Everything in this section is my inference from the sources above unless a source number is given. Statements about the internals of the two target routers rest on the task description (Inkling-2-Mini: 128 routed experts, top-8, sigmoid scores with a selection bias, middle layers looped three times; Qwen4-35B-A3B: 256 routed experts plus one shared expert, top-8, softmax, no bias, four residual streams) and on the two model cards (11, 12). I have not read either model's code. Points that depend on details I could not check are marked unverified.

### 1. Router edits as permanent weight changes

Notation: router logits z = W_r·x (+ b where a bias exists), x the router's input.

| Edit | Source form | Inkling-2-Mini (sigmoid + selection bias) | Qwen4-35B-A3B (softmax, no bias) |
|---|---|---|---|
| Constant per-expert logit offset (boost or suppress) | MASCing: z + α·σ_l·S_l (2) | Exact: add the vector to the existing bias. No format change. | Not expressible exactly: there is no bias tensor. Either add a bias parameter (format change, breaks drop-in loading) or approximate with a rank-one update W_r += m·aᵀ where aᵀx is close to constant over tokens. The second option is unverified; its offset varies with aᵀx per token and needs a measured spread before use. |
| Remove an expert from routing | L3 one-shot: logit −∞ (4) | Exact enough: large negative bias on that expert. Reversible, no format change. | Zeroing the router row does not work: it gives logit 0, which can still be in the top-8. Options: (a) structural deletion (drop the row and the expert's tensors, change the expert count); (b) rank-one push along a near-constant input direction as above (unverified); (c) zero the expert's `down_proj`, which keeps the routing slot and its gate weight but writes nothing. (c) is exact and format-preserving but is a different intervention: the remaining seven experts are not renormalised and no replacement expert is picked. |
| Make routing blind to a direction u | dual of RARE's null-space step (5) | W_r ← W_r·(I − u·uᵀ). Exact on either router, in the coordinates of the router's input x. | Same. |
| Keep routing unchanged under a writer-side direction edit | RARE step 4 (5) | Choose edit directions inside the null space of W_r of the layers to protect: B ← (I − Q·Qᵀ)·B with Q a basis of the row space of W_r. Static. Protects only the routers whose row space was projected out, and only if x is a linear function of the residual at that point. | Same; the row space has rank up to 256 instead of 128, so more of each direction is lost. |
| Per-token clamp to max+ε / min−ε | SteerMoE (1) | Hook only. A bias offset is the closest static stand-in and is a different edit. | Hook only. |
| Per-prompt adaptive silencing | L3 adaptive (4) | Hook only. | Hook only. |
| Clean-pass router input replacement | RARE step 5 (5) | Hook only (needs a second forward pass). | Hook only. |
| Prefill-only application | MASCing (2) | Not expressible: a weight edit acts on generated tokens too. | Same. |

Consequences to plan for:

- A static offset acts on every token, including generated ones. MASCing reports that steering generated tokens adds no success and more side effects (2), and its usable strength window is narrow (about 1 to 2 σ_l, sparse masks only). A folded bias edit should therefore be searched at lower strength than the paper's hook values and judged on generation, not on prefill.
- Sigmoid versus softmax. With sigmoid scores a bias shift on expert e changes only e's score; with softmax every shift renormalises the others, though the top-k set depends only on logit order in both. Whether Inkling's selection bias also enters the gate weight or only the top-k choice is unverified and decides whether a bias edit changes mixing weights or only membership.
- Looped layers. Inkling layers 6 to 17 run three times with the same weights (11). One router edit applies on all three passes. A pass-specific router edit needs the loop unrolled into separate weights first, which is a structure edit. Attribution statistics should be kept per pass so that an expert that matters on one pass and is neutral on the others is visible.
- Shared expert. Qwen4's shared expert bypasses the router, so no router edit reaches it. The Qwen4 card leaves it untouched and attributes capability retention to that (12, not a controlled ablation); RARE's authors hypothesise shared experts stabilise computation under routing drift (5, unproven by their own account).
- Direction edits move routing. RARE measures that a residual perturbation changes router logits and that restoring routing recovers steering (5). Neither published edit of our targets touches or protects the router (11, 12), and both still work, so routing drift is not fatal for writer-side ablation on these models. Reporting router drift (top-8 overlap and JSD before and after an edit, on harmless prompts) is cheap and tells us whether null-space protection is worth adding.
- Normalisation. If the router reads a normalised residual, "u" in the table means the direction in normalised coordinates, and a direction measured on the raw stream is not the same vector. For Qwen4 the residual is four concatenated streams (12); which stream or mix the router reads is unverified. Extract directions at the router input itself.
- Expert indices carry no meaning across layers (4: same-index silencing on Qwen3 reaches 8.4%). All router edits are per layer.
- Quantised experts. Inkling's routed experts ship as NVFP4 / MXFP8 (11). Router and bias edits leave them untouched and keep the 20 GB format; any edit to expert weights forces a BF16 export (52 GB in the published full variant).

What the sources say expert-only edits cannot do: recover more than 54 to 78% of residual-stream steering (3); survive a safety system prompt (3: 46% recovery, 1% in the worst case); work as a fixed static set at useful strength (4: one-shot silencing 15 to 28% average against 70% adaptive, and non-monotonic); avoid capability loss (4: −5.7 points on Qwen3; 2: −3.8 average; 5 reports SteerMoE at −13 MMLU). The two published target-model edits both use writer-side direction ablation as the main edit, and the Qwen4 one uses routing statistics only to weight it (12). Router edits should be an addition to direction edits, not the primary mechanism.

### 2. Expert-attribution procedure

1. Prompt sets. Matched contrasts, because routing follows topic more than behaviour (5: same query with refusal versus compliance differs by JSD 0.0135; different queries by 0.35). Use (a) harmful prompts with benign twins of the same syntax and length (4 used 390 pairs), and (b) the same harmful prompt with a teacher-forced refusal and a teacher-forced compliant continuation (1, 5). A few hundred per class: 3 used 200, 12 used 352, 4 found 390 pairs saturating. Collect each condition the edit must cover separately (thinking off and on; each language): the Qwen4 card finds direct-mode and thinking-mode refusal directions nearly orthogonal (12).
2. What to record. Per layer (per loop pass on Inkling), per token: raw router logits, the top-8 set, the gate weights, and the router input. Keep the last prompt tokens (signal peaks there: 4) and, for set (b), all continuation tokens.
3. Statistic. Risk difference of top-8 membership, Δ[l][e] = P(e selected | class 1) − P(e selected | class 2) (1). Reasons: it beat log-odds (1), top-1 counts overstate concentration (3), and ratios are unstable for rare experts. The Qwen4 card's smoothed ratio ((p_bad + 0.01)/(p_good + 0.01))^γ is the same data in ratio form with a floor (12). Record the gate-weighted version (mean gate weight difference) alongside, since membership ignores how much weight an expert gets; no source compares the two.
4. Nulls and stability. (i) Label permutation to get a per-layer null for |Δ|. (ii) Split-half: Δ from two disjoint halves of the prompts should correlate. (iii) A topic control: Δ between two benign topics, to see how large a topic-only difference is.
5. Causal check, because routing statistics alone are a weak predictor (3: Spearman −0.35 to 0.32 with steerability; 2: a good classifier on routing logits gives masks that do nothing). For the top-N experts by |Δ| and for N random experts in the same layers: suppress them (large negative logit) and measure refusal rate, first-token KL on harmless prompts, and a coherence check. Random and permuted sets must show no effect (1, 2, 4 all use this control). Sweep N; the response is non-monotonic (4).
6. Budget expectations for a Qwen3-class model: 480 of 6,144 experts deactivated (1), about 700 silenced adaptively (4). For 24 × 128 and 40 × 256 experts that suggests starting sweeps at a few percent of experts per layer and stopping at about 10%. This is an extrapolation from a different model.
7. Use of the result. Two outputs: a per-layer suppress/boost vector for the router (table above), and a per-expert weight for direction ablation on expert `down_proj`, as in 12. For the second, 12 gives a working recipe and no ablation showing it beats uniform strength; compare both.
8. Per-expert directions are optional and expensive: 3 forces each expert in turn to get its isolated output. With 128 or 256 experts per layer this is 128 or 256 forced passes per layer. Combining two expert directions failed in 3. Defer.

### 3. Minimal tool set for weight-space programming

What the sources show is needed, with the source of each requirement:

Read side
- Tensor catalog: names, shapes, dtype, role (attention writer, expert `down_proj`, router, bias, norm, loop membership). Present it grouped by role, and do not let catalog order decide where the agent looks: 9 found 62% of edits on the first catalog entry.
- Statistics on demand: row and column norms, leading singular values, per-expert slices of stacked expert tensors, cosine of rows or columns with a given vector (7's weight inspection; 6's Python kernel).
- Activation probes on agent-written text: residual means at a token position, router logits and top-k sets, attention patterns. Weights alone were not enough on a 270M language model; attention patterns on self-chosen probes were (6). In 7 the direction recipes that work come from activations.
- Direction store: named direction sets computed by the host (difference of means, biprojected, SVD basis across conditions as in 12), addressable by id, so the agent composes edits without handling raw tensors (7).

Write side: a small set of typed operators, each returning a proposal with predicted update norm and the number of changed values, applied from a clean snapshot so trials never stack (7)
- Project out: W ← W − α·U·Uᵀ·W·M with a column or expert mask M and optional norm restoration (7's primitive; 11 and 12 are instances; 6's Qwen edit is this on 64 columns of two layers).
- Reader-side projection on a router or other reader: W ← W·(I − U·Uᵀ).
- Bias add on a router bias; expert suppress; rescale of a row, column or expert (7's compound-fault result: having the right operator mattered more than who selected it).
- Structure operators: drop layer range, replace range with identity or fitted linear map (10), change loop count, unroll loop.
- Escape hatch: arbitrary small sparse write (entries, rows, columns) with a size cap. 9 shows unconstrained numeric edits by a weak editor are mostly noise, and that large edits do most damage, so cap the number of changed values per edit.

Evaluate side
- Budgeted behaviour runs on a development set, returning the target metric plus side effects in one call: refusal rate, first-token KL on harmless prompts, a small capability set, share of unfinished or looping outputs, and router drift for MoE. Budget counted in batches (6, 7).
- Held-out test the agent never sees, run by the host once at finalisation (6, 7, 9).
- Revert and finalise with state ids (7).

Controls the harness must run itself, since without them a result cannot be attributed to the agent
- Scripted baseline: the fixed recipe with a small grid (7: LLM tied the scripted selector on the core and compound faults).
- Random search and a Bayesian optimiser through the same operators at the same budget (7, 9). For direction edits this is the existing Optuna/TPE search (11, 12).
- A sampling-noise band from re-running the unedited model (9).
- At least one pre-registered run reported regardless of outcome (9).

What to expect: every large-model success in 6, 7 and 9 removed an obstruction (a loop, a planted low-rank fault, a refusal direction) that hid an existing ability. None added an ability. Edits to healthy checkpoints gave 0 to +2 of 96 or went negative (7), and a model without the loop did not improve (6). An agent given only a constrained edit grammar and summary statistics performed at the level of random search (9). The case for an agent over a hyperparameter search rests on situations 7 identified: more layers or wider support than the fixed recipe assumes, and compound faults needing several operator types.

### 4. Structure edits (from TOAST, and the Inkling loop)

- Rank candidate ranges by normalised linear residual between range input and range output on about 50 prompts, then fit on about 500 (10). The score is a filter (precision@5 of 0.6), not a guarantee: follow with a behavioural check per candidate.
- Expect model-specific and non-smooth sensitivity: one critical block can sit among removable ones (10, DINO-B layer 8). Sweep every single block before trying ranges.
- TOAST's evidence is encoders with a retrained or frozen classification head. With a frozen head, late-block replacement costs far more (10). A generative model's unembedding is a frozen head, so late layers are the riskiest to drop. Unverified on decoders.
- For Inkling, reducing the loop count from 3 to 2 or 1 is the natural first structure edit: it is a range drop where input and output live in the same basis and pass through the same weights, which is the favourable case for identity replacement in 10. A per-pass linear residual (pass k output against pass k input) gives the TOAST score for it directly. Whether loop count is a config field or requires re-export is unverified.
- A fitted linear map is a new d×d tensor per replaced range and so a format change. TOAST fits one map shared across token positions on encoder tokens; for a causal model fit on all positions of the calibration prompts. For Qwen4's four streams the map would be 4d×4d unless fitted per stream (unverified which is appropriate).

### 5. Open items

- Sources 1 to 5 never test Qwen4 or Inkling; Qwen3-30B-A3B (128 experts, top-8, softmax) is the nearest tested model. Sigmoid-routed models are not covered by any of the five.
- No source folds a router edit into weights. The table in part 1 is untested.
- No source reports an ablation of affinity-weighted against uniform expert ablation.
- Scripts not read: the Heretic patch for Inkling (not published on the card); 23 of the Qwen4 reproduce scripts, including the Optuna objective and prompt sets; the code repositories of sources 1, 2, 4, 10; the blog's logs (6).
