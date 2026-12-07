# ROME, MEMIT, LEACE: full-text notes

Written 2026-12-07 as a follow-up to `docs/research/reading-list.md`, whose section 0 records that these three papers were read only in part. Each paper below was read from the arXiv PDF (converted to text with `pdftotext -layout`), every section and every appendix. Figures were read through their captions only; plotted values that are not stated in text or captions were not recovered.

Marking convention: "paper" statements cite a section, equation or appendix. "Inference" marks my own reasoning. "From memory" marks things I recall about the released code but did not check in this session; treat those as unverified.

---

## 1. Meng et al. 2022, ROME

**Citation.** Meng, K., Bau, D., Andonian, A., Belinkov, Y. *Locating and Editing Factual Associations in GPT.* 36th Conference on Neural Information Processing Systems (NeurIPS 2022). arXiv:2202.05262v5 (13 Jan 2023). https://arxiv.org/abs/2202.05262. Project page https://rome.baulab.info/. Front matter read, so authors and venue are now verified.

**Read.** All of it: abstract, sections 1, 2 (2.1-2.3), 3 (3.1-3.7), 4, 5, 6, references, appendices A, B (B.1-B.4), C, D, E (E.1-E.5), F, G (G.1-G.2), H, I, J, and the captions of Figures 1-30 and Tables 1-6.

### 1.1 Model notation (section 2, Eqn. 1)

Hidden state of token `i` after layer `l`: `h_i^(l) = h_i^(l-1) + a_i^(l) + m_i^(l)`, with `h_i^(0) = emb(x_i) + pos(i)`.

- `a_i^(l) = attn^(l)(h_1^(l-1), ..., h_i^(l-1))`
- `m_i^(l) = W_proj^(l) σ( W_fc^(l) γ( a_i^(l) + h_i^(l-1) ) )`

`σ` is the MLP nonlinearity, `γ` the normalisation (layer norm). Eqn. 1 is the GPT-2 layout, where the MLP reads the residual after attention has been added. Footnote 3 says the methods also apply to variants that run attention and MLP in parallel (GPT-J).

Appendix B.1: in by-layer results layers are numbered from 0 to `L-1`.

### 1.2 Causal tracing (section 2.1, appendix B)

Three kinds of run per prompt, for a fact `(s, r, o)`:

1. Clean run. Record every `h_i^(l)`.
2. Corrupted run. Right after embedding, set `h_i^(0) := h_i^(0) + ε` for every token `i` of the subject, `ε ~ N(0; ν)`. Record `h*_i^(l)`.
3. Corrupted-with-restoration run. Same noisy embeddings, but at one token `î` and layer `l̂` the hidden state is forced to its clean value. Everything downstream runs normally.

Quantities: total effect `TE = P[o] - P*[o]`; indirect effect of state `h_i^(l)`: `IE = P*,clean h_i^(l) [o] - P*[o]`. Averages over prompts give ATE and AIE. Footnote 5: the direct effect was also computed and found noisy and uninformative.

Settings stated in the paper:

- Noise level: `ν = 3σ_t`, where `σ_t` is the observed standard deviation of token embeddings "as sampled over a body of text" (footnote 4, B.1). The paper writes `N(0; ν)` and describes `ν` as three times the standard deviation, so `ν` is a standard deviation. The noise is spherical (caption of Figure 13).
- For GPT-NeoX `ν = 0.03` and for GPT-J `ν = 0.025`, set by hand "to match embedding magnitudes" (B.3).
- Each prompt is run 10 times with different noise samples (B.1).
- 1000 prompts that GPT-2 XL already answers correctly, chosen by greedy generation from CounterFact templates; the prompt is the text up to the object (B.1). Mean clean `P[o]` is 27.0%, mean corrupted is 8.47%.
- Single-state restoration is used for hidden states `h`. For MLP and attention contributions, restoring one layer's `m_i^(l)` or `a_i^(l)` had negligible effect, so a window of ten layers `[l-4, ..., l+5]` (clipped at the edges) is restored together and the result is plotted at the centre layer (B.2).
- Severed-MLP variant (section 2.2, Figure 3): when restoring a clean `h_i^(l)`, the MLP outputs at token `i` are held at their corrupted-run values, so only paths that avoid the MLPs carry the effect. The same is done for attention. The gap between normal and severed AIE is the evidence for the MLP's role at early layers.

Results stated in text: ATE 18.6%; peak single-state AIE 8.7% at layer 15, last subject token; MLP AIE peak 6.6% (window centred at layer 17 per B.2); attention at the last subject token 1.6%; attention peak centred at layer 32 at the last prompt token.

Robustness (B.4): also corrupting the token after the subject gives the same picture. Noise at `1σ_t` gives total effects too small to trace. Uniform noise in `±3σ` and noise drawn from `N(μ_t, Σ_t)` matching the empirical embedding distribution both work but give smaller effects than `3σ_t` spherical Gaussian. Integrated gradients (50 steps of Gauss-Legendre quadrature) do not reveal the same sites (Figure 16).

Autograd: none. Causal tracing is forward passes with three hook types: add noise to embedding outputs at given positions; record a state; overwrite a state (block output, MLP output or attention output) at a given layer and position with a stored tensor.

### 1.3 The rank-one edit (section 3.1, appendix A)

`W = W_proj^(l*)` is treated as a linear associative memory with `W K ≈ V`. Insert `(k*, v*)` by

`minimise ||Ŵ K - V||  subject to  Ŵ k* = v*`   (Eqn. 2)

Solution:

- `Ŵ = W + Λ (C^{-1} k*)ᵀ`
- `Λ = (v* - W k*) / ( (C^{-1} k*)ᵀ k* )`
- `C = K Kᵀ`

Derivation (appendix A, Eqns. 5-17): assume `W` is the least-squares solution for `(K, V)`, so it satisfies the normal equations `W K Kᵀ = V Kᵀ`. Form the Lagrangian `½||Ŵ K - V||²_F - Λᵀ(Ŵ k* - v*)`, set the derivative to zero to get `Ŵ K Kᵀ = V Kᵀ + Λ k*ᵀ`, subtract the normal equations to get `(Ŵ - W) C = Λ k*ᵀ`, and solve for `Λ` from the constraint. The derivation assumes `C` is nondegenerate and uses its symmetry. With `u = C^{-1} k*`, `Ŵ = W + Λ uᵀ` and `Λ = (v* - W k*) / (uᵀ k*)`.

Shapes: `k* ∈ R^D` (MLP hidden width), `v*, Λ ∈ R^H` (residual width), `C ∈ R^{D×D}`.

Inference: the update is invariant to the scale of `C` (scaling `C` by `c` scales `u` by `1/c` and `Λ` by `c`), which is consistent with the paper writing `C ∝ E[k kᵀ]` in E.5.

### 1.4 Covariance statistic (appendix E.5)

`C ∝ E[k kᵀ]`, uncentered. 100,000 sample vectors `k`. Source: random articles from the 2020-05-01 Wikipedia snapshot, sampled without replacement; each article's full text is run through the model up to the context length; the "fan-out MLP activations `k`" (input to `W_proj`, after the nonlinearity) for every token are collected at float32. Sampling is over all tokens, with no restriction to subject tokens. The process repeats until 100,000 vectors are collected.

Autograd: none. Needs a forward hook that captures the input of a named linear module at every position.

### 1.5 Key `k*` (section 3.1 step 1, Eqn. 3, appendix E.5)

`k* = (1/N) Σ_j k(x_j + s)`, with `k(x) = σ( W_fc^(l*) γ( a_[x],i^(l*) + h_[x],i^(l*-1) ) )`, read at the last subject token `i` at layer `l*`. `x_j` are random prefix texts generated by the model itself.

- Main text: 50 random token sequences of length 2 to 10.
- Appendix E.5: 20 texts, ten of length 5 and ten of length 10. E.5 also reports ablations on GPT-2 XL CounterFact score `S`: no prefix 86.1 against 89.2 with prefixes; adding ten of length 50 gives 89.3; thirty of each length gives 89.2.

Autograd: none.

### 1.6 Value `v*` (section 3.1 step 2, Eqn. 4, appendix E.5)

`v* = argmin_z L(z)`,

`L(z) = (1/N) Σ_j [ -log P_{G(m_i^(l*) := z)}[ o* | x_j + p ] ]  +  D_KL( P_{G(m_i'^(l*) := z)}[ x | p' ]  ||  P_G[ x | p' ] )`

- `G(m_i^(l*) := z)` means the MLP output at layer `l*` at the last subject token is replaced by `z`.
- `p` is the factual prompt; `p'` is "{subject} is a"; the KL term compares next-token distributions of the intervened and unmodified model on `p'` ("essence drift" control).
- The same random prefixes `x_j` are used as for `k*`.
- The optimisation changes no weights.

Optimiser (E.5): Adam, learning rate 0.5, weight decay `1.5e-3`, KL factor `λ = 1e2` (Eqn. 4 as printed has no `λ`; E.5 says the factor "denoted λ in Eqn. 4" is `1e2`), at most 20 steps, early stop when `L(z) ≤ 5e-2`.

Not stated in the paper: the initial value of `z`, what the weight decay acts on, and any norm clamp on the change. From memory, the released code optimises an additive `delta` initialised at zero and clamps its norm relative to the original activation; unverified here.

Autograd: required. Gradient of a scalar loss with respect to one injected vector `z`, through every layer from `l*` upward at all positions from the subject's last token on, for a batch of `N` prefixed prompts plus the KL prompt. No weight gradients are needed.

### 1.7 Insertion (section 3.1 step 3)

Apply Eqn. 2 to `W_proj^(l*)`. One edit takes about 2 s on an A6000 for GPT-2 XL (E.5).

### 1.8 Hyperparameters and defaults, collected

| Item | Value | Where |
|---|---|---|
| Edit layer `l*` | 18 (0-indexed), stated under the heading "[GPT-2 XL, GPT-J]" | E.5 |
| Edit site | `W_proj` of the MLP at `l*`; key read at the last subject token | 3.1 |
| `C` samples | 100,000 vectors, Wikipedia 2020-05-01, all tokens, float32, uncentered | E.5 |
| Prefixes | 20 (10 of length 5, 10 of length 10); main text says 50 of length 2-10 | E.5, 3.1 |
| `v*` optimiser | Adam, lr 0.5, weight decay 1.5e-3, max 20 steps, stop at loss 0.05 | E.5 |
| KL weight | 100 | E.5 |
| KL prompt | "{subject} is a" | 3.1 |
| Tracing noise | `3σ_t` (GPT-2 XL), 0.025 (GPT-J), 0.03 (GPT-NeoX); 10 noise draws per prompt | fn. 4, B.1, B.3 |
| Tracing window for MLP/attention | 10 layers, `[l-4, l+5]` | B.2 |

E.5 gives layer 18 without a separate GPT-J value. From memory the released GPT-J configuration uses a different, earlier layer; unverified. Section 3.4 and Figure 5 justify layer 18 for GPT-2 XL: generalisation of ROME edits peaks there, and E.5 says it is the centre of MLP causal effect and about where "MLP outputs begin to switch from acting as keys to values".

Baseline settings (E.1-E.4, appendix I), for completeness: FT uses Adam, lr `5e-4`, early stop at loss 0.03, editing `W_proj` at layer 1 (GPT-2 XL) or 21 (GPT-J). FT+L adds an `L∞` clamp of `ε = 5e-4` at layer 0 (GPT-2 XL), `5e-5` at layer 0 (GPT-J). AttnEdit (appendix I) is constrained fine-tuning of `W_Q, W_K, W_V` for all heads at layer 33 with `ε = 0.001`.

### 1.9 Evaluation, briefly

zsRE (10,000 records, Table 1): ROME efficacy 99.8, paraphrase 88.1, specificity 24.2; the paper says zsRE specificity "is not a sensitive measure of model damage". CounterFact (21,919 records; 7,500 used for GPT-2 XL and 2,000 for GPT-J, Table 4): ROME score `S` 89.2 (GPT-2 XL) and 91.5 (GPT-J), neighbourhood score 75.4 against 78.1 for the unedited GPT-2 XL. Metrics: ES/EM (efficacy), PS/PM (paraphrase), NS/NM (neighbourhood), GE (n-gram entropy fluency), RS (TF-IDF consistency), `S` = harmonic mean of ES, PS, NS. Appendix F repeats on GPT-2 Medium and Large.

### 1.10 Failure modes and limits stated by the paper

- One fact at a time; "not intended as a practical method for large-scale model training" (3.7, section 5).
- Edits are directional: "The Space Needle is in Seattle" and its inverse are stored separately (3.7).
- Human raters found ROME text less fluent than FT+L: 1.3 times less likely to be rated more fluent, a loss the entropy metric does not detect (3.6, appendix J).
- Neighbourhood score drops slightly after the edit (Table 4: 78.1 to 75.4 on GPT-2 XL, 83.0 to 78.9 on GPT-J), so some bleed-over to nearby subjects exists. (The numbers are the paper's; calling it bleed-over is my reading.)
- Essence drift: the edited subject can change category (appendix G.1, case 1741, Sonic Drift 2 described as office software). Repetition glitches ("pastoral pastoral", G.1).
- The edited model "will guess plausible new facts that have no basis in evidence" (3.7).
- The last subject token is not always the decisive position: for "Windows Media Player", "Mitsubishi Electric" and "Madame de Montesson" an earlier token carries the effect (Figures 11, 14). ROME still reads the key at the last subject token.
- Edits at early or late tokens, or at layers away from the middle, give poor generalisation or specificity (3.4, Figure 5). Editing late-layer attention produces regurgitation without generalisation (appendix I).
- Only factual associations were studied; "logical, spatial, or numerical knowledge" were not (3.7).
- The derivation assumes `W` already solves the least-squares problem for the old keys and that `C` is invertible (appendix A). The paper does not test these assumptions.

### 1.11 What `reading-list.md` section 11 gets wrong or leaves out

No statement in section 11 is contradicted outright. Refinements and omissions:

1. "Layer 18 for GPT-2 XL." E.5 states layer 18 under a heading that covers both GPT-2 XL and GPT-J, with 0-indexed layers (B.1). The paper gives no separate GPT-J layer.
2. "Causal tracing ... corrupted with one hidden state restored." True for hidden states only. For MLP and attention contributions the paper restores a window of ten consecutive layers because single-layer restoration had "generally negligible effects" (B.2). A tracing tool that restores one MLP output at a time will show almost nothing.
3. The noise level `3σ_t` is model-specific in practice: GPT-J and GPT-NeoX use hand-set constants 0.025 and 0.03 (B.3). Each prompt is traced with 10 noise draws (B.1). `1σ_t` is too little (B.4).
4. Missing: the severed-MLP path-specific experiment (2.2, Figure 3), which is the paper's actual argument that MLPs, as opposed to the residual states that carry their output, are responsible at early layers.
5. "`C`: ... estimated from 100,000 token positions of Wikipedia text, f32." Correct. Additions from E.5: `C ∝ E[k kᵀ]` (proportionality only), all tokens of whole articles, 2020-05-01 snapshot, articles truncated to the context length.
6. "`v*` ... `λ · KL`". The printed Eqn. 4 has no `λ`; the factor 100 comes only from E.5. The prefixes `x_j` are used in the `v*` loss as well as for `k*` (3.1).
7. "`C` can be ill-conditioned; solve `C u = k*` instead of inverting." That is our advice. The paper says only "assuming C is nondegenerate" (appendix A) and gives no regulariser.
8. Missing: the derivation's premise that `W` is least-squares optimal for the old keys (appendix A, Eqns. 5-6).
9. Missing: the limitations in 1.10, in particular the human-rated fluency loss (3.6) and the cases where the last subject token is not decisive (Figure 11).
10. Missing: `k*` prefix ablation numbers (E.5), which show prefixes are worth about 3 points of score and that more or longer prefixes add nothing.

---

## 2. Meng et al. 2023, MEMIT

**Citation.** Meng, K., Sen Sharma, A., Andonian, A., Belinkov, Y., Bau, D. *Mass-Editing Memory in a Transformer.* Published as a conference paper at ICLR 2023. arXiv:2210.07229v2 (1 Aug 2023). https://arxiv.org/abs/2210.07229. Project page memit.baulab.info. Front matter read, so authors and venue are verified.

**Read.** Abstract, sections 1-9 (including 4.1-4.3, Algorithm 1, 5.1-5.4), appendices A, B (B.1-B.4), C (C.1-C.2), D, E, F (F.1-F.3), and the captions of Figures 1-14 and Tables 1-2. The bibliography was read only as far as the entries on its first two pages; the rest of the reference list was skipped. The plots in Figures 5, 11, 12 and 13 carry the scaling and ablation numbers and are not recoverable from text, so only what the prose says about them is recorded.

### 2.1 Model notation (section 3, Eqns. 1-4)

`h_[t]^l = h_[t]^{l-1} + a_[t]^l + m_[t]^l`, with `a^l = attn^l(h_[1]^{l-1}, ..., h_[t]^{l-1})` and

`m_[t]^l = W_out^l σ( W_in^l γ( h_[t]^{l-1} ) )`.

Attention and MLP are written in parallel, both reading `h^{l-1}` (the GPT-J and GPT-NeoX layout). This differs from ROME's Eqn. 1, where the MLP reads `a + h^{l-1}`. `W_out` is ROME's `W_proj`; `W_in` is `W_fc`. All quantities are taken at the last subject token `S`: `h_i^l = h_[S]^l(p_i)`.

Edit requests `E = {(s_i, r_i, o_i)}` must contain no two requests with the same `(s, r)` and different `o` (Eqn. 5).

### 2.2 Choosing the layer range `R` (section 4.1, appendix A)

Causal tracing as in ROME, on GPT-J: 501 true statements that GPT-J predicts correctly, Gaussian noise with standard deviation `3σ` (`σ²` the empirical variance of embedding activations), 10 noise samples per statement, single-state restoration for `h`, runs of 10 layers for MLP outputs and attention outputs (appendix A).

`R` is chosen from the path-specific experiment: at the last subject token, compare the indirect effect of restoring `h^l` normally with the effect when the MLPs at that token are frozen in their corrupted state. "We select the layers where the gap is largest as the range R" (appendix A). For GPT-J the gap "diminishes after layer 8", giving `R = {3, 4, 5, 6, 7, 8}` (4.1). Freezing attention the same way does not shift the curve.

Note: appendix A here says `3σ` for GPT-J, while ROME's appendix B.3 says GPT-J tracing used `ν = 0.025`. The two papers do not reconcile these; they may be the same number.

### 2.3 Single-layer batch update (section 4.2, Eqns. 7-15)

`W_0 = W_out^l`. Assume `W_0` minimises `Σ_{i≤n} ||Ŵ k_i - m_i||²` over the old keys, so `W_0 K_0 K_0ᵀ = M_0 K_0ᵀ`. Define the new objective over old and new pairs (Eqn. 9):

`W_1 = argmin_Ŵ ( Σ_{i=1..n} ||Ŵ k_i - m_i||² + Σ_{i=n+1..n+u} ||Ŵ k_i - m_i||² )`

Normal equations in block form, then subtract the old ones (Eqns. 10-13):

`Δ (K_0 K_0ᵀ + K_1 K_1ᵀ) = M_1 K_1ᵀ - W_0 K_1 K_1ᵀ`

With `C_0 = K_0 K_0ᵀ` and `R = M_1 - W_0 K_1`:

`Δ = R K_1ᵀ (C_0 + K_1 K_1ᵀ)^{-1}`   (Eqn. 14)

`C_0 = λ · E_k[k kᵀ]`   (Eqn. 15)

`E_k[k kᵀ]` is the uncentered second moment of the layer's inputs (inputs to `W_out`, after the nonlinearity) over "an empirical sample of vector inputs to the layer". `λ` "balances the weighting of new v.s. old associations; a typical value is λ = 1.5 × 10⁴". The paper's justification for sampling: "We assume that the set of previously memorized keys can be modeled as a random sample of inputs."

Shapes: `K_1 ∈ R^{D×u}`, `R ∈ R^{H×u}`, `C_0 ∈ R^{D×D}`. The inverted matrix is `D × D` (MLP hidden width; 16,384 for GPT-J, my figure, not the paper's). Appendix B.4 says this inversion is the most expensive step of the update phase.

The difference from ROME: ROME enforces `Ŵ k* = v*` exactly; MEMIT minimises squared error on the new pairs, so new associations are stored approximately. Section 5.2.2 attributes ROME's better paraphrase generalisation at small `n` to "that method's hard equality constraint for weight updates, compared to MEMIT's soft error minimization".

### 2.4 Multi-layer algorithm (section 4.3, Eqns. 16-20, Algorithm 1)

`L = max(R)`.

Step (i), target vectors. For each edit `i`:

`z_i = h_i^L + argmin_{δ_i} (1/P) Σ_{j=1..P} -log P_{G(h_i^L += δ_i)}[ o_i | x_j ⊕ p(s_i, r_i) ]`   (Eqn. 16)

`δ_i` is added to the residual-stream hidden state `h^L` at the last subject token (ROME instead replaces the MLP output `m^{l*}`). `x_j` are random prefixes. As printed, Eqn. 16 has no KL term and no weight decay.

Step (ii), spreading. For `l ∈ R` in ascending order:

1. Run the model with the weights as updated so far and read the current `h_i^L` for every edit (Algorithm 1 line 6, Figure 4 "Re-collect").
2. Keys: `k_i^l = (1/P) Σ_j k(x_j + s_i)`, `k(x) = σ( W_in^l γ( h_i^{l-1}(x) ) )`   (Eqn. 19)
3. Residuals: `r_i^l = (z_i - h_i^L) / (L - l + 1)`   (Eqn. 20), so the target value is `m_i^l = W_out^l k_i^l + r_i^l` and the columns of `R^l` are the `r_i^l`.
4. `Δ^l = R^l K^lᵀ (C^l + K^l K^lᵀ)^{-1}`; `W_out^l ← W_out^l + Δ^l`.

The overall goal (Eqn. 17) is to choose `{Δ^l}` minimising `Σ_i ||z_i - ĥ_i^L||²`; the layer-by-layer procedure is a heuristic for it, motivated by keeping each layer's change small (the paper cites Zhu et al. 2020 for robustness under small parameter changes). At the last layer `l = L` the divisor is 1, so that layer takes whatever residual remains.

Each layer has its own cached `C^l`.

Typos in the paper to be aware of: section 4.3 says "token T" once where `S` is meant; Algorithm 1's data line calls the layer set `S` where `R` is meant; appendix B.4's GPT-NeoX sentence says "clamping `||h_i^L||` to `3/10 ||h_i^L||`", which must mean the norm of `δ_i` (inference from the parallel GPT-J sentence).

### 2.5 Hyperparameters (appendix B.4, section 4.2, section 9)

| Item | GPT-J (6B) | GPT-NeoX (20B) |
|---|---|---|
| Layers `R` | {3, 4, 5, 6, 7, 8} | {6, 7, 8, 9, 10} |
| `λ` | 15,000 | 20,000 |
| Covariance samples | 100,000, "Wikitext", collected and stored in fp32 | 50,000, "Wikitext", collected in fp16, stored in fp32 |
| `δ_i` optimisation steps | 25 | 20 |
| `δ_i` learning rate | 0.5 | 0.5 |
| Clamp on `||δ_i||₂` | less than 3/4 of `||h_i^L||` | 3/10 of `||h_i^L||` (see typo note) |
| Model precision | not stated (fits one 48 GB A6000) | float16, plus a second GPU for the edit |

Not stated in the paper: the optimiser for `δ_i` (ROME uses Adam; from memory MEMIT's code does too, unverified), the number of prefixes `P` and their lengths for MEMIT, the initial `δ_i` (zero is the natural reading of Eqn. 16, unverified), and whether a KL or weight-decay term is used in practice (from memory the released code has both; unverified).

ROME settings as run on GPT-J in this paper (appendix B.3): layer 5, 20 steps, weight decay 0.5, KL factor 0.0625, learning rate 0.5, 10 prefixes of length 5 and 10 of length 10, covariance from 100,000 samples of "Wikitext" in fp32. These differ from the ROME paper's appendix E.5 (layer 18, weight decay `1.5e-3`, KL factor 100), which therefore describe GPT-2 XL only.

Ablation of `λ` (appendix F.3, Figure 13): specificity and fluency rise monotonically with `λ`; efficacy and generalisation fall; the aggregate score peaks "around ≈ 10⁴".

Ablation of layers (F.1, Figure 11): five configurations of `R`; "using more layers yields higher efficacy and generalization while also improving specificity"; late-layer MLPs are "considerably worse". Attention-module edits, early or late, are "considerably worse" than MLP edits (F.2).

### 2.6 Hooks, gradients, cost

- Covariance `C^l` for each `l ∈ R`: forward only, capture input of `W_out^l` at all positions, accumulate `k kᵀ`.
- Causal tracing to pick `R`: forward only, with add-noise, record and overwrite hooks, plus the "freeze MLP outputs at one token to corrupted values" variant.
- `z_i`: **autograd required.** Gradient of the loss with respect to a vector added to the block output at layer `L`, one position, batch of `P` prefixed prompts. No weight gradients. Per-step clamp of `||δ||`.
- Keys and current `h^L`: forward only, repeated once per layer in `R` after the previous layer's weights change (so `|R|` extra passes over all edits and prefixes).
- Update: one `D × D` linear solve per layer. Inference: `C^l + K Kᵀ` is symmetric positive definite when `C^l` is, so a Cholesky solve of `(C + K Kᵀ) Xᵀ = K Rᵀ` gives `Δ = X` without forming an inverse; the paper itself says "inverting".

Runtime for 10,000 edits on GPT-J (B.4, 5.2.2): `z_i` computation 23,546.65 s (6.54 h), done serially although "embarrassingly parallel"; the layer updates 3,226.35 s (0.90 h); total 7.44 h. ROME sequential: 12.29 h (about 4 s per edit). MEND 98 s; FT-W 0.48 h.

### 2.7 Results stated in text and tables

- zsRE, 10,000 edits, GPT-J (Table 1): MEMIT efficacy 96.7, paraphrase 89.7, specificity 26.6 (unedited 27.0). Sequential ROME collapses: specificity 0.9.
- CounterFact, 10,000 edits (Table 2): GPT-J MEMIT `S` 85.8, ES 98.9, PS 88.6, NS 73.7 (unedited 83.5), GE 619.9 (unedited 622.4), RS 40.1. GPT-NeoX MEMIT `S` 82.0, NS 70.8 (unedited 81.6), GE 606.4 (unedited 620.4). Sequential ROME: `S` 50.3, GE 589.6, RS 3.3.
- Scaling (5.2.2): "ROME performs well up to n = 10 but degrades starting at n = 32."
- Demonstrations (appendix E): 2022 US election results inserted with 100% ES and 94% PS; 289 star-constellation facts raise accuracy from 53% to 86%.

### 2.8 Failure modes and limits stated by the paper

- Specificity falls with scale: about 10 points of neighbourhood success lost at 10,000 edits on both models (Table 2). Fluency drops measurably on GPT-NeoX.
- Some relations are hard for every method, in particular P641 (athlete plays sport) and P127 (owned by company), where MEMIT shows a generalisation/specificity trade-off (5.3).
- At small `n`, ROME generalises better than MEMIT (5.2.2).
- Only directional `(s, r, o)` facts; no "spatial or temporal reasoning, mathematical knowledge, linguistic knowledge, procedural knowledge, or even symmetric relations" (section 6).
- Editing late MLP layers or attention modules performs much worse (F.1, F.2), so the method depends on locating `R` first.
- `λ` trades efficacy against preservation and must be tuned per model (F.3, B.4).
- The derivation assumes pretraining left `W_0` at the least-squares optimum for its keys and that those keys are distributed like a random sample of layer inputs (4.2). Neither is tested.
- The paper does not study applying MEMIT repeatedly (several batches in sequence).

### 2.9 What `reading-list.md` section 12 gets wrong or leaves out

Nothing in section 12 is contradicted. The formulas for `Δ`, `C₀`, `z_i`, `r_i^l` and the ascending-layer loop match section 4 and Algorithm 1. Additions:

1. "Optimiser settings for `δ` and the covariance sample size are in appendix B, not read: unverified here." Now read (B.4): values in the table in 2.5. The paper still does not name the optimiser or the number of prefixes for MEMIT.
2. The norm clamp on `δ_i` (3/4 of `||h_i^L||` for GPT-J) is missing from the reading list and is part of the method as run (B.4).
3. "Typical `λ = 1.5e4`": that is the GPT-J value; GPT-NeoX uses `2e4` (B.4), and the score peaks near `1e4` in the ablation (F.3).
4. Covariance sample size differs by model: 100,000 for GPT-J, 50,000 for GPT-NeoX collected in fp16 (B.4). The paper says "Wikitext" where ROME says Wikipedia.
5. How `R` is chosen is missing: the layers where severing the MLP at the last subject token most reduces the indirect effect (4.1, appendix A).
6. "Its closed form is the general least-squares weight edit with a preservation term, of which a ridge-regularised behaviour edit is a special case." The paper does not say this; it is our reading. The paper's framing is Eqn. 9, a joint least-squares fit over old and new key-value pairs under the assumption that `W_0` is optimal for the old ones.
7. Reading-list section 11 (ROME) records optimiser settings that this paper's B.3 shows are GPT-2 XL settings; the GPT-J ROME defaults are layer 5, weight decay 0.5, KL factor 0.0625.
8. The MLP layout differs from ROME's notation: here the MLP input is `γ(h^{l-1})` (Eqn. 4). The key is still the input to `W_out`.
9. Missing cost facts: `z_i` optimisation dominates runtime (6.54 h of 7.44 h for 10,000 edits) and is independent per edit; the `D × D` inversion dominates the update phase (B.4).

