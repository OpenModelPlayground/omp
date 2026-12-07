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

---

## 3. Belrose et al. 2023, LEACE

**Citation.** Belrose, N., Schneider-Joseph, D., Ravfogel, S., Cotterell, R., Raff, E., Biderman, S. *LEACE: Perfect linear concept erasure in closed form.* 37th Conference on Neural Information Processing Systems (NeurIPS 2023). arXiv:2306.03819v4 (3 Apr 2025). https://arxiv.org/abs/2306.03819. Code: https://github.com/EleutherAI/concept-erasure. Front matter read, so authors and venue are verified.

**Read.** Abstract, sections 1-8 (2 with Definitions 2.1-2.3; 3.1-3.3 with proofs; 4, 4.1-4.3; 5.1-5.3; 6, 6.1-6.2, Algorithm 1, Table 1; 7), appendices A, B, C, D, E (E.1, E.2), F, G, H, I, J, and the trailing page of corrected figures. Of the bibliography, entries [1]-[31] and [41]-[44] were read; [32]-[40] were skipped.

### 3.1 Theory (sections 2-3, appendices B, C, G)

Setting: `X ∈ R^d` with finite first moment, `Z` one-hot over `k` classes with every `P(Z = j) > 0`. `X` linearly guards `Z` (Definition 2.3) when no linear predictor `η(x) = b + W x` beats the best constant predictor under any convex loss. The paper proves five conditions equivalent (section 3):

1. `X` linearly guards `Z`.
2. For every convex loss the trivially attainable (constant-predictor) loss is optimal.
3. Every class-conditional mean equals the global mean: `E[X | Z = i] = E[X]`.
4. `Σ_XZ = 0`, where `Σ_XZ ∈ R^{d×k}` has entries `Cov(X_i, Z_j)`.
5. Every linear predictor shows statistical parity with respect to `Z` (appendix C).

The step from 3 to 4 (Theorem 3.4) rests on the identity

`Cov(X_i, Z_j) = P(Z = j) · ( E[X_i | Z = j] - E[X_i] )`,

so column `j` of `Σ_XZ` is the class-`j` mean offset scaled by the class probability. Appendix D uses this to state that for binary `Z`, Mean Projection (orthogonal projection away from `E[X|Z=1] - E[X|Z=0]`) is "mathematically equivalent to SAL".

Theorem 4.1: for affine `r(x) = P x + b`, `r(X)` linearly guards `Z` if and only if `P Σ_XZ = 0`, that is `ker(P) ⊇ colsp(Σ_XZ)`. The bias plays no part in guardedness.

Consequence stated in 4.2: guardedness constrains only the null space of `P`. The range is free, and LEACE chooses it to minimise the edit.

### 3.2 The LEACE formula (section 4.1, Theorems 4.2-4.3, Eqn. 1)

Objective: `min_{P,b} E||P X + b - X||²_M` subject to `Cov(P X + b, Z) = 0`, for a p.s.d. matrix `M` (possibly singular).

Solution, the same for every `M`:

- `W = (Σ_XX^{1/2})⁺` (whitening; p.s.d. square root, then Moore-Penrose pseudoinverse)
- `P_{WΣ_XZ} = (W Σ_XZ)(W Σ_XZ)⁺` (orthogonal projector onto `colsp(W Σ_XZ)`)
- `P* = I - W⁺ P_{WΣ_XZ} W`
- `b* = E[X] - P* E[X]`
- `r_LEACE(x) = x - W⁺ P_{WΣ_XZ} W (x - E[X])`   (Eqn. 1)

`Σ_XX` is the centered covariance of `X`; `Σ_XZ` the centered cross-covariance. `P*` is idempotent and in general not symmetric: an oblique projection (4.2). It is symmetric only when `P_{WΣ_XZ}` and `W` commute. The solution is unique except on components of `X` with zero variance and on zero-weight directions of `M` (E.1). The choice made there (`B = I`) leaves zero-variance components of `X` untouched.

Proof sketch (E.1): in a basis diagonalising `M` each row of `P` is a separate problem and the weights drop out. Write each `X_i` as a combination of the unit-variance, mutually uncorrelated components of `W X`; the constraint forces zero coefficients on the components that correlate with `Z`; the least-squares optimum keeps the original coefficients on the rest. E.2 gives a second proof by orthogonal projection of covectors under the covariance inner product.

Worked example (appendix F): `X_1, Z` independent uniform on `{-1, +1}`, `X_2 = X_1 + Z`. The orthogonal eraser `[[1,0],[0,0]]` has mean squared edit 2; the oblique eraser `[[1,0],[1,0]]` has mean squared edit 1. Both erase `Z`.

Continuous `Z` (4.3): the same eraser applies for `Z ∈ R^k` when guardedness is defined against ordinary least-squares regression.

Oracle LEACE (appendix I, Theorem I.1): when the label `z` of each point is known at application time, the minimal edit with `Cov(X', Z) = 0` is the OLS residual plus the mean:

`x' = x - Σ_XZ Σ_ZZ⁺ (z - E[Z])`.

Reductions that are my algebra, not statements in the paper (inference):

- If `Σ = Σ_XX` is invertible, `W⁺ P_{WΣ_XZ} W = Σ_XZ (Σ_XZᵀ Σ^{-1} Σ_XZ)⁺ Σ_XZᵀ Σ^{-1}`. No matrix square root is needed; one solve `Σ^{-1} Σ_XZ` suffices.
- For a single direction `δ` (binary label, `δ = μ₁ - μ₀`): `P* = I - δ (Σ^{-1} δ)ᵀ / (δᵀ Σ^{-1} δ)`. The reading list's reduction is correct. Read it as: the vector subtracted from `x` is always a multiple of `δ`, the same direction abliteration subtracts; what differs is the coefficient, `(Σ^{-1} δ)ᵀ (x - μ) / (δᵀ Σ^{-1} δ)` in place of `δ̂ᵀ x`.
- Rank: with one-hot `Z` over `k` classes the columns of `Σ_XZ` sum to zero, so the erased subspace has dimension at most `k - 1`. The paper reports rank 1 for binary gender (Figure 2 caption) and a rank reduction of 17 for 18 part-of-speech classes (5.3), consistent with this.

### 3.3 Streaming form

The paper says only that "the covariance statistics it relies on can be computed in a streaming fashion, without ever storing all the hidden states in memory or on disk" (section 6). It gives no update equations, no batch-size guidance and no numerical tolerances. The released library implements this; I did not read it in this session.

A streaming fit therefore has to be derived by us. Inference, standard running-moment algebra:

- Keep `n`, `μ_x ∈ R^d`, `μ_z ∈ R^k`, `S_xx ∈ R^{d×d}`, `S_xz ∈ R^{d×k}`.
- For a batch `X_b` (rows), `Z_b`: `n ← n + n_b`; `Δ_x = X_b - μ_x` (old mean); `μ_x ← μ_x + Σ_rows Δ_x / n`; `Δ'_x = X_b - μ_x` (new mean); `S_xx ← S_xx + Δ_xᵀ Δ'_x`. Same pattern for `μ_z` and `S_xz ← S_xz + Δ_xᵀ Δ'_z`.
- At the end `Σ_XX = S_xx / n`, `Σ_XZ = S_xz / n` (the eraser is unchanged by using `n - 1`, provided both use the same divisor; inference).
- For categorical labels it is enough to keep per-class counts and per-class sums of `x`, since column `j` of `Σ_XZ` is `p_j (μ_j - μ)` (Theorem 3.4's identity).
- Then eigendecompose `Σ_XX = V Λ Vᵀ`, set `W = V Λ₊^{-1/2} Vᵀ`, `W⁺ = V Λ₊^{1/2} Vᵀ` over the nonzero eigenvalues, take an orthonormal basis `U` of `colsp(W Σ_XZ)`, and store the eraser in low-rank form `P* = I - (W⁺ U)(W U)ᵀ` with `μ_x`.

Accumulate in f64 or with care in f32; the paper says nothing on precision.

### 3.4 Concept scrubbing (section 6, Algorithm 1, 6.1)

For a model `f = f_ℓ ∘ ... ∘ f_1`, data `X`, labels `Z`:

1. `H_1 ← Embed(X)`
2. For `l = 1..ℓ`: fit `(P, b)` on `H_l` and `Z`; store it; `H_l ← P (H_l - μ_{H_l}) + μ_{H_l}`; `H_{l+1} ← f_l(H_l)`.

Fitting is sequential because "any intervention on the model at layer ℓ changes the distribution of hidden states at layers ℓ′ > ℓ", so independently fitted erasers applied together "may fail to fully erase the target concept".

Experimental settings (6.1):

- Site: "the input of each transformer block, immediately after normalization is applied (LayerNorm or RMSNorm)". The eraser acts on the normalised input that the sublayers read; the paper does not edit the residual stream itself.
- Data: `2^22` tokens to fit and another `2^22` tokens to evaluate, from each model family's pretraining distribution (Pile validation split for Pythia, RedPajama for LLaMA). Part-of-speech labels from spaCy.
- Models: Pythia 160M, 1.4B, 6.9B, 12B; LLaMA 7B, 13B, 30B.
- Control: orthogonal projection away from a random subspace of the same rank as `Σ_XZ`, resampled per minibatch.
- Cost: Algorithm 1 caches layer `i` hidden states for all data to run layer `i+1`, up to 500 GB in their runs. Without caching the cost rises from `O(ℓ)` to `O(ℓ²)` forward work.

Result (Table 1, bits per UTF-8 byte): LLaMA-7B 0.69 unedited, 0.69 random erasure, 1.73 LEACE, 3.24 SAL. Pythia-6.9B 0.64, 0.66, 3.57, 4.17. Scrubbing part of speech does large damage with either method; LEACE less than SAL.

### 3.5 Other experiments (section 5)

- Gender in BERT `[CLS]` embeddings of the Bias-in-Bios dataset: LEACE alone reaches majority-class gender accuracy with a small edit; it is a rank-1 edit and about two orders of magnitude faster than RLACE (5.1, Figure 2). Profession accuracy 79.3% to 77.3%; RMS TPR gap 0.198 to 0.084; correlation of TPR gap with share of women 0.867 to 0.392 (5.2).
- Amnesic probing on `bert-base-uncased`, one layer at a time, 18 coarse POS tags: INLP with 20 iterations removes 360 dimensions and still leaves above-majority accuracy; LEACE removes 17. LEACE's effect on masked-LM loss is mild up to layer 8 and largest at layer 11 (5.3). The last page of v4 is an erratum for this figure: the "No Intervention" accuracy had been typed as 0.892 where 0.928 was meant.

### 3.6 Hyperparameters

The method has none: no rank, no regularisation strength, no iteration count. The only practical knobs the paper mentions are the amount of data used to estimate the statistics (`2^22` tokens in section 6) and the norm-growth fix below. The paper states no eigenvalue cut-off for the pseudoinverse and no covariance shrinkage. From memory the released library exposes a shrinkage option and an SVD tolerance; unverified.

### 3.7 Hooks, gradients, cost

- No autograd anywhere. Fitting is two running moments and one symmetric eigendecomposition of a `d × d` matrix per site.
- Fitting needs a forward hook that captures the activation at the site for every token together with that token's label.
- Applying needs a hook that rewrites the activation at the site (`x ← x - A Bᵀ (x - μ)`), and for scrubbing the rewrite at layer `l` must be active while collecting statistics for layer `l+1`.
- Labels are needed only at fit time, except for Oracle LEACE.

### 3.8 Failure modes and limits stated by the paper

- Norm blow-up (appendix H): "at specific layers in some models, concept scrubbing with LEACE would cause the norm of the embedding to diverge, leading to NaN outputs." Cause: the oblique `P` generally has singular values above 1, while an orthogonal projector cannot increase norms. Fix used: if `tr(P Σ_XX Pᵀ) > tr(Σ_XX)`, replace `P` by `P' = α P + (1 - α) Q`, where `Q` is the full-rank SAL orthogonal projector (`Q = I - U Uᵀ`, `U` the left singular vectors of `Σ_XZ`, appendix D), with `α` solving the quadratic `tr(P' Σ_XX P'ᵀ) = tr(Σ_XX)`. The set of guarding matrices is a linear subspace, so `P'` still guards, and its MSE is no worse than `Q`'s. The paper does not say how the bias is set for `P'`; `μ - P' μ` is the natural choice (inference).
- Linear only. A nonlinear probe may still recover the concept; the authors "conjecture that it is intractable to nondestructively edit X so as to prevent a general nonlinear adversary" (section 7). Footnote 5: softmax outputs of a downstream classifier can leak the concept to a stacked classifier.
- Guarantees hold for the distribution the statistics were fitted on. The paper does not study distribution shift between fit data and use. (That the guarantee is in-distribution follows from the theorems being about `Σ_XZ` of a given joint distribution; the paper does not discuss it.)
- Scrubbing is validated only on part of speech, a broad concept; "we'd like to see experiments that target concepts much narrower than part-of-speech, and use behavioral metrics" (section 7).
- Refitting a downstream classifier on erased embeddings can bring bias back: profession accuracy 78.1% with TPR gap back up to 0.158 (5.2).
- Scrubbing every layer is expensive in storage (up to 500 GB) or compute (`O(ℓ²)`).
- The paper applies erasers to activations at run time. It says nothing about folding the eraser into weights.

### 3.9 What `reading-list.md` section 13 gets wrong or leaves out

1. "shows that it is the difference-of-means direction, whitened, that has to be removed" (Why it matters). Imprecise. By Theorem 4.1 and section 4.2 the direction that must be nulled is `colsp(Σ_XZ)` itself, the unwhitened difference of means in the binary case, and any projector that nulls it guards the concept, the orthogonal one included (appendix D on Mean Projection). Whitening enters only in choosing the range of the projection, which is what minimises the edit. In the rank-one case the vector subtracted is still a multiple of `δ`; whitening changes the coefficient.
2. "the paper's section 3 that states it was not read". Now read. Theorem 3.4's proof gives `Cov(X_i, Z_j) = P(Z=j)(E[X_i|Z=j] - E[X_i])`, and appendix D states the binary-case equivalence of Mean Projection and SAL. The reading list's identification is confirmed.
3. "Theorem 4.1 ... iff `P Σ_XZ = 0`" and the Theorem 4.2-4.3 formula: confirmed as written. Add: uniqueness holds up to zero-variance components (E.1); `M` may be singular (footnote 4).
4. "Concept scrubbing ... Statistics can be accumulated in streaming fashion." The paper asserts this in one sentence and gives no formulas (section 6). The site is also missing from the reading list: block inputs after normalisation (6.1), `2^22` fit tokens.
5. Missing entirely: the norm-divergence failure and the convex-combination fix (appendix H). This matters for any implementation that applies LEACE at many layers.
6. Missing: Oracle LEACE (appendix I).
7. "A weight-space version applied to an output matrix is `W' = P* W`, plus a bias term `b* = E[X] - P* E[X]`". Not in the paper; this is our extension. The paper only applies `r(x)` to activations. Our extension also changes the statistics problem: the paper fits `Σ_XX` and `Σ_XZ` at the site where the eraser is applied, one site at a time and in order (Algorithm 1), which a one-shot weight edit of all writers does not reproduce.
8. "Cost: needs `Σ_XX` per site and its pseudo-inverse square root (eigendecomposition)." Correct. With invertible `Σ_XX` a linear solve replaces the square root (inference, 3.2 above).
9. Reading-list section "open questions" asks whether a LEACE-style projection gives lower KL than orthogonal projection at equal refusal counts. The paper's nearest evidence is Table 1 (LEACE damages perplexity less than full-rank SAL in every model tested) and appendix H (LEACE can increase norms and diverge where SAL cannot). Neither concerns refusal.

---

## 4. Applicability to mixture-of-experts models

Setting assumed here: each block's MLP is replaced by `N = 128` or `256` expert MLPs, a router selects a few per token, and the block's MLP output is the gate-weighted sum of the selected experts' outputs. Details of any particular model (number selected, shared always-on experts, gate normalisation) were not checked in this session.

**What the papers say.** None of the three mentions mixture-of-experts, routing or sparse expert selection. ROME is evaluated on GPT-2 Medium, Large, XL and GPT-J, with causal traces also on GPT-NeoX (section 3, appendices B.3, F). MEMIT is evaluated on GPT-J and GPT-NeoX (5.1). LEACE is evaluated on BERT, Pythia and LLaMA (5, 6.1). All are dense models with one MLP per block. ROME and MEMIT both write the MLP as a single `W_proj σ(W_fc γ(·))` per layer (ROME Eqn. 1, MEMIT Eqn. 4) and derive their updates for that one matrix.

Everything below is inference.

**LEACE.** As an activation eraser it applies unchanged. It needs only activations at a site and labels; the site used in the paper (block input after normalisation) exists in a mixture-of-experts model, and the statistics are `d × d` in the residual width regardless of how many experts there are. As a weight edit (our extension, not the paper's), `P*` would have to left-multiply every matrix that writes to the residual stream, which includes the output matrix of every expert in every block, 128 or 256 per block. The projector is shared across experts in a block because it is a property of the residual stream, so the cost is one fit per site and many cheap matrix products. The bias term and the appendix H norm-growth problem carry over.

**Causal tracing.** Works at the level of the block's total MLP output and of residual states without change. A per-expert trace is possible but the papers give no guidance on it. Restoring clean MLP outputs under a corrupted input raises a question the papers never face: the router's choice under the corrupted input may differ from the clean run, so "the MLP output" being restored may come from a different set of experts.

**ROME.** The formula applies to any single linear map with a key and a value, so it can be applied to one expert's output matrix. Problems:

- The key for expert `e` exists only when the router selects `e` at the subject's last token. ROME averages the key over 20 prefixed prompts; the router may pick different experts under different prefixes and under paraphrases. An edit placed in one expert takes effect only when that expert is selected, so paraphrase generalisation, ROME's main claim, is at risk.
- The expert's contribution is scaled by its gate weight, which varies with context. The equality constraint `Ŵ k* = v*` then fixes the expert's pre-gate output, not its contribution to the residual.
- `C` must be estimated per expert from tokens routed to that expert. With a few experts selected out of `N`, each expert sees a small fraction of tokens, so reaching 100,000 samples per expert needs roughly `N / (number selected)` times as much text, for each of the `N` experts in the layer.
- A formulation that avoids choosing an expert: treat the layer as one wide linear map `[W_1 ... W_N]` acting on the concatenation of gate-scaled expert activations, which is zero outside the selected blocks. ROME's algebra then holds with a block-sparse key, and the update touches exactly the experts selected for the averaged key. Its `C` has cross-expert blocks; dropping them gives independent per-expert updates. This is untested.

**MEMIT.** The `z_i` step optimises a vector added to the residual stream at layer `L` and does not depend on MLP structure. The spreading step does: each layer's `Δ^l = R K^lᵀ (C^l + K^l K^lᵀ)^{-1}` is per matrix, so the points made for ROME apply to every layer in `R`, and the residual has to be divided among experts as well as among layers. The paper's own evidence that spreading an edit over more matrices helps (appendix F.1) concerns layers and says nothing about experts. Different edits in a batch will route to different experts, so each expert receives only the subset of edits whose subject routes to it, which lowers the per-matrix load compared with a dense model but makes coverage depend on the router. MEMIT's soft least-squares form tolerates approximate storage better than ROME's hard constraint.

**Not addressed by any of the papers and not resolved here:** whether factual recall in mixture-of-experts models is mediated by a contiguous range of mid-layer MLPs at the last subject token at all; that would need causal tracing on the target model first. Editing the router is outside all three methods.
