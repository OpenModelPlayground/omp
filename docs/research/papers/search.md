# Search-algorithm papers: full-read notes

Written 2026-12-07 as a follow-up to `docs/research/reading-list.md` (sections 6-10 and 20.6). Each paper below was read from the full text (PDF converted with `pdftotext`, or the arXiv HTML converted to text), every section and appendix, unless a gap is stated. Figures were read through their captions and the surrounding text only; curves in plots were not inspected, so any claim that depends on reading a curve is marked.

"20.6" means section 20.6 of `reading-list.md`, the TPE spec. "Our problem" means: about 10 continuous/integer parameters, two minimised objectives (refusal count, KL divergence), 100 to 200 expensive trials, trials possibly run in batches.

---

## 1. Bergstra, Bardenet, Bengio, Kégl 2011

**Citation.** Bergstra, J., Bardenet, R., Bengio, Y., Kégl, B. *Algorithms for Hyper-Parameter Optimization.* NeurIPS 2011. https://proceedings.neurips.cc/paper_files/paper/2011/file/86e8f7ab32cfd12577bc2619bc635690-Paper.pdf

**Read.** All 9 pages: sections 1-8, Tables 1-2, captions of Figures 1-4, references. The proceedings PDF has no appendix. Whether a separate supplement exists was not checked (unverified).

### Algorithm and formulas

- SMBO loop (Figure 1): propose `x* = argmin S(x, M_{t-1})`, evaluate, add to history `H`, refit.
- Criterion: `EI_{y*}(x) = ∫ max(y* - y, 0) p_M(y | x) dy`.
- TPE models `p(x | y)` with two densities: `ℓ(x)` from observations with `y < y*`, `g(x)` from the rest. `y*` is the `γ`-quantile of the observed `y`, so `p(y < y*) = γ`. No model of `p(y)` is needed.
- With `p(x) = γ ℓ(x) + (1 - γ) g(x)`: `EI_{y*}(x) ∝ (γ + (g(x)/ℓ(x)) (1 - γ))^{-1}`. Candidates are drawn from `ℓ` and ranked by `g(x)/ℓ(x)`; the best is returned.
- Parzen estimator (section 4.2, the whole specification is one paragraph): for each continuous parameter, an equally weighted mixture of the prior and one Gaussian per observation in the group. Standard deviation of each Gaussian = the larger of the distances to the left and right neighbour, "clipped to remain in a reasonable range" (the range is not given). For a uniform prior on `(a, b)` the end points count as neighbours. Discrete: posterior weight of choice `i` proportional to `N p_i + C_i`, `N` = number of choices, `p_i` = prior probability, `C_i` = count in the group. Log-uniform parameters are handled as uniform in the log domain. Replacements: uniform → truncated Gaussian mixture; log-uniform → exponentiated truncated Gaussian mixture; categorical → re-weighted categorical.
- The estimator is per-node of the tree-structured space (independent per parameter).
- Cost: one TPE proposal is linear in `|H|` and in the number of dimensions; about 10 s per proposal after 200 trials, against about 150 s for their GP.

### Settings and the evidence behind them

- `γ = 0.15`, best of 100 candidates from `ℓ`, 30 random initial points shared with the GP run. The paper gives no ablation or justification for any of the three numbers.
- Evidence for TPE: one run per method on two datasets (convex, MRBI), 32-dimensional conditional DBN space, 200 trials. Test error (Table 2): convex TPE 14.13%, GP 16.70%, manual 18.63%, random 18.97%; MRBI TPE 44.55%, GP 47.08%, manual 47.39%, random 50.52%. The discussion text quotes "random search with 200 trials (17%)" for convex, which does not match the table's 18.97%; the paper is internally inconsistent on that number.
- No repeated seeds for the TPE runs. The discussion says "all four SMBO runs". The 20-repeat experiment (Figure 3, Boston Housing, 10 hyperparameters, 30 random points then model-based, shown to 50 trials) is for the GP only.
- "TPE was allowed to grow past the initial bounds used for random sampling in the course of optimization, whereas the GP and random search were restricted to stay within the initial bounds." So the 2011 TPE result was obtained on a search space that could expand; the comparison with random search in Table 2 is not on identical domains.

### Small budgets, noise, parallel trials

- Small budgets: TPE is motivated by "high dimensions and small fitness evaluation budgets" (section 4), but the only TPE evidence is at 200 trials in 32 dimensions. The closest evidence for a 10-dimensional problem is the GP on Boston Housing, where the model-based phase beats random between trials 30 and 50 over 20 repeats. That is a GP result and says nothing direct about TPE.
- Random search (section 5): matches manual search within 32 trials on several datasets, fails on others. The authors read slow convergence of best-of-N under random search as the sign that a model-based method is worth using.
- Noisy or step-like objectives: not discussed.
- Parallel (section 6.1): both methods were run asynchronously with up to five proposals in flight. GP used the constant liar (pending points get the mean of observed `y`). TPE "simply ignored recently proposed points and relied on the stochasticity of draws from ℓ(x) to provide different candidates". Stated consequence: "each proposal x* is based on less feedback. This makes search less efficient, though faster in terms of wall time." No measurement of the loss.
- Failure mode stated in section 7: SMBO can be slower than random sampling at finding a global optimum "if it extracts structure in H that leads only to a local optimum".

### Against 20.6 and reading-list section 6

- Section 6 of the reading list is accurate on the algorithm and the settings.
- Missed: the parallel scheme (ignore pending trials, rely on sampling noise). This is the original paper's answer to batching and it is what 20.6 would do if `suggest()` were called several times before results return, since 20.6 has no pending-trial handling.
- Missed: the bounds were allowed to grow for TPE; the single-run nature of the evidence; the internal inconsistency in the random-search number.
- Refinement: the paper's split is by strict threshold `y < y*`, and the bandwidth clip range is unspecified. The specific clip in 20.6 (`(hi - lo)/min(100, m + 2)` to `hi - lo`) comes from Optuna, and the 2011 paper neither supports nor contradicts it.

---

## 2. Bergstra, Yamins, Cox 2013

**Citation.** Bergstra, J., Yamins, D., Cox, D. D. *Making a Science of Model Search: Hyperparameter Optimization in Hundreds of Dimensions for Vision Architectures.* ICML 2013, JMLR W&CP 28. https://proceedings.mlr.press/v28/bergstra13.pdf

**Read.** All 9 pages: sections 1-7, captions and embedded tables of Figures 1-3, references. No appendix.

### Algorithm and formulas

The paper is mostly about a search-space description language (hyperopt's expression graph with `choice` nodes for conditional parameters) and a 238-hyperparameter vision pipeline. The optimiser content is one paragraph in section 5:

- Per iteration and per hyperparameter, fit one Gaussian mixture `ℓ(x)` to the values from the best trials and another `g(x)` to the rest; choose the value maximising `ℓ(x)/g(x)`.
- Modification 1: down-weight trials by age. Full weight for the 25 most recent trials, a linear ramp from 0 to 1.0 for older ones. The paper does not restrict this to the `g` group; it says trials are down-weighted "so that old results do not count for as much as more recent ones".
- Stated rationale for modification 1: "a heuristic concession to TPE's assumption of hyperparameter independence: as our search moves through space, we use temporal distance within the experiment as a surrogate for distance in the search space."
- Modification 2: of `T` observations of a variable, the top `sqrt(T)/4` form `ℓ`. No cap is mentioned in the paper.
- 50 initial trials from the prior.
- "These hyper-hyperparameters were chosen manually by observing the shape of optimization trajectories on LFW view 1. We did not reconfigure TPE for the other data sets."

### Evidence

- One TPE run per dataset against random search, no repeated seeds. LFW: TPE passed the best random result within 200 trials and reached 16.2% validation error within 1000 trials against 21.9% for random. Test error (Figure 2 table): TPE (750 configurations) 15.5%, random (2000) 20.8%, high-throughput random of Pinto & Cox (15,000) 15.9%. PubFig83: 13.50% against 19.0% for random. CIFAR-10 (Figure 3): TPE (800) 21.2% test error, hand-tuned 20.9%, random (2000) 23.4%.
- Scale: 238 dimensions with conditional structure, 750 to 1200 trials. Nothing at 100-200 trials in about 10 dimensions.

### Small budgets, noise, parallel trials

- Small budgets: not addressed. The `sqrt(T)/4` rule gives `ℓ` sizes of 3 at `T = 100` and 4 at `T = 200` (my arithmetic, with rounding up).
- Noise or step-like objectives: not discussed.
- Parallel: PubFig83 used "two simultaneous TPE optimization processes for a total of 1200 model evaluations"; CIFAR-10 ran on 6 GPUs for about 24 hours. No description of how pending trials were handled and no measurement of the cost of parallelism.
- Random search advantages stated in section 6: "it is trivially parallel, it is simpler to implement, and the independence of trials supports more interesting analysis". The authors still conclude TPE "clearly outstrips random search" on their problems.
- Section 6 calls TPE "conspicuously deficient in optimizing each hyperparameter independently of the others" and suggests "non-factorial joint densities" as an extension. This is the earliest statement in these papers motivating multivariate TPE.
- Section 6 notes that constrained optimisation can be handled "via barrier techniques", and that cheaper configurations should be favoured, without detail.

### Against 20.6 and reading-list section 7

- Section 7 of the reading list is accurate on the two modifications and the 50 startup trials.
- Refinement: the paper applies the age ramp to trials in general. Applying it only to `g` in the multi-objective case is Optuna behaviour, as section 10 of the reading list says; section 7's phrase "the age-based weights that Optuna still applies to the `g` group" should not be read as the 2013 paper's design.
- Refinement: the ramp runs "from 0 to 1.0" in the paper; 20.6 uses `1/m` to 1 (Optuna). The difference is one near-zero weight.
- Missed: the rationale for the ramp is the independence assumption of univariate TPE. 20.6 uses a multivariate estimator, for which that rationale does not apply directly. Keeping the ramp in 20.6 is fidelity to Optuna, with no support from this paper for the multivariate case (my inference). Watanabe's ablation (paper 3 below) tests it.
- Missed: the settings were tuned by eye on one dataset and never ablated.

---

## 3. Watanabe 2023

**Citation.** Watanabe, S. *Tree-Structured Parzen Estimator: Understanding Its Algorithm Components and Their Roles for Better Empirical Performance.* arXiv 2304.11127. https://arxiv.org/abs/2304.11127. Read from the arXiv HTML rendering saved earlier in the session; the version number of that rendering was not recorded (unverified), but it contains the erratum in appendix G and refers to Optuna v4.0.0, so it is a late revision.

**Read.** Sections 1-5, appendices A-G, Tables 1-14, all figure captions. Figures 11-45 are plots; their content is recorded here only as far as the text and tables describe it. Citations render as "(?)" in the HTML conversion, so attributions to specific prior papers inside this paper were not all recoverable.

### Algorithm and formulas (additions to reading-list section 8)

- Acquisition: under the two-density assumption, PI and EI are equivalent, and `P(y ≤ y^γ | x, D)` is rank-equivalent to `r(x) = p(x | D_ℓ)/p(x | D_g)` (appendix A gives `γ ℓ / (γ ℓ + (1 - γ) g)`). The paper calls TPE "an exploitative BO method" that is "inclined to search locally" for this reason.
- Selection is greedy over `N_s` candidates drawn from `ℓ`. An ε-greedy variant has a convergence guarantee (appendix B: for noiseless `f` and fixed `γ`), but the paper rejects it "due to our assumption of a restrictive budget (~200 evaluations)".
- Split: `N_ℓ = ceil(γ N)`, with `ℓ` capped at 25 observations in the original implementations.
- Old-decay weights as the paper defines them: `ℓ` group uniform `1/(N_ℓ + 1)` including the prior; `g` group `w'_n = 1` for the newest `T_old = 25`, otherwise `τ(t) + (1 - τ(t))/(N_g + 1)` with `τ(t) = (t - 1)/(N_g - T_old)`, `t` the age rank (1 = oldest), normalised. The prior counts as the oldest entry (`t = 1`). So in this formulation the ramp applies to `g` only, and its floor is `1/(N_g + 1)`.
- Improvement-based ("EI") weights: `w_n ∝ y^γ - y_n` in `ℓ`, the prior getting the mean of those; `g` uniform.
- Magic clipping: `b <- max(b, b_min)`, `b_min = (R - L)/min(100, N)` with `N = N_ℓ + 1` for `ℓ` and `N_g + 1` for `g` (the +1 is the prior).
- Generalised minimum bandwidth used in section 4.2: `b_min = max(Δ (R - L), b_magic)`, `b_magic = (R - L)/N^α`. Optuna v4.0.0 is `α = 1`, `Δ` absent. `α = ∞` means no magic clipping.
- Bandwidth heuristics (appendix C.3), all per dimension. `hyperopt`: sort observations (the prior's mean `(L + R)/2` counts as an observation; end points `L`, `R` are added when `consider_endpoints` is on); `b_n = max(right gap, left gap)`, or the single existing gap at either end. `scott`: `b = (4/(3N))^{1/5} min(σ, IQR/1.34)`, one bandwidth per dimension. `optuna` (v4.0.0, used with `multivariate=True`): `b = ((R - L)/5) N^{-1/(D+4)}`, which depends only on `N` and `D` and is about `(R - L)/10` to `(R - L)/5`.
- Categorical: Aitchison-Aitken with Optuna's `b = (C - 1)/(N + C)`. This equals the formula in 20.6 when `N = m + 1` (checked algebraically here).
- BOHB's variant weights each kernel by its in-range mass (C.1); not used in the paper's experiments.
- Appendix G (erratum): improvement-based weights do not make the density ratio equal to EI. EI is proportional to `p_imp(x | D_ℓ) / (γ p_unif(x | D_ℓ) + (1 - γ) p(x | D_g))`; the plain ratio `p_imp/p_g` only approximates it. The same holds for MOTPE: its hypervolume-contribution weights only approximate expected hypervolume improvement.

### Ablation setup (section 4.1.1)

- 51 single-objective tasks: 12 synthetic functions at 5, 10 and 30 dimensions (36 tasks, noiseless, continuous), 8 HPOBench tasks (5 discrete parameters), 4 HPOlib tasks (6 discrete + 3 categorical), 3 JAHS-Bench-201 tasks (2 continuous + 2 discrete + 8 categorical). The HPO tasks are tabular or surrogate lookups.
- 200 evaluations per run, 10 seeds, `n_startup_trials = 10`.
- Grid of 1024 settings (Table 3): multivariate on/off; prior on/off; magic clipping on/off; `linear` with `β₁ ∈ {0.05, 0.10, 0.15, 0.20}` or `sqrt` with `β₂ ∈ {0.25, 0.5, 0.75, 1.0}`; weights in {uniform, old-decay, old-drop, EI}; categorical bandwidth in {0, 0.1, 0.2, optuna}. Numerical bandwidth is Scott's rule throughout 4.1.
- Not varied anywhere in the paper: the number of candidates `N_s` (Optuna's default at that version; the value is not stated in the text), the number of startup trials, and `prior_weight` (fixed at 1.0; only prior on/off is tested). There is therefore no ablation evidence in this paper for 20.6's `n_candidates = 128`, `n_startup = 30` or `prior_weight = 1`.
- Results are reported as the share of each choice among the top-5% and top-50% settings, and as PED-ANOVA importance (Tables 4-5), at 50, 100, 150 and 200 evaluations.

### Ablation findings (section 4.1.2)

- **Multivariate.** Better than univariate on the mean of individual results everywhere except the 10- and 30-dimensional Xin-She-Yang function. Its importance grows with the number of evaluations: for 10-D synthetic functions the top-50% importance is 8.4% at 50 evaluations, 26.2% at 100, 44.5% at 150 and 48.9% at 200 (Table 4). The paper's reading: "the multivariate kernel needs more observations to be able to exploit useful information." Small importance on HPOBench (1-5%). Recommended on. Section 3.3.3 adds that univariate search does well on functions with many modes (Xin-She-Yang, Rastrigin).
- **Prior.** Strong effect on reaching the top 50% on all task sets; at 10-D it is the second most important factor at 50 evaluations (25.7%) and fades to 4.5% by 200. On HPOlib some settings without the prior reach the top 5% more often. Recommended on. Without it "no exploration happens after one of the modes is found" (Figure 10 caption).
- **Magic clipping.** The largest factor early: 38.8% top-50% importance at 50 evaluations on 10-D synthetic functions, 38.8-63.4% on HPOBench, 72.5% at 50 evaluations on HPOlib. The sign differs by task type: negative on the noiseless synthetic functions ("almost no settings achieve the top-5% performance with the magic clipping for the high-dimensional benchmark functions"), positive on the HPO benchmarks. Recommended on for HPO problems and off for benchmark functions.
- **Split.** `linear` against `sqrt` matters little (importance 1-4%); the value of `β` matters more. Smaller `β` explores more. Observed: small `β₁` is good for high-dimensional synthetic functions; large `β₂` is good for HPO benchmarks; the best `β` drifts from larger to smaller over the run. "linear with β₁ = 0.1 and sqrt with β₂ = 0.75 exhibit relatively stable performance."
- **Weights.** Unimportant for reaching the top 50%. For the top 5%, EI weighting is best and uniform second. Old-decay and old-drop are common among the top 50% on HPO benchmarks (robust) but "the regularization effect caused by dropping past observations limits the performance". EI weighting needs `y` pre-processed (log scale was needed on HPOlib) and is undefined if an objective returns infinity. Recommended: EI with processing of `y`, or uniform.
- **Categorical bandwidth.** `b = 0` almost never reaches the top 5%; other choices are similar; `optuna` slightly best.

### Bandwidth study (section 4.2)

- Grid of 1728 settings: heuristic in {hyperopt, optuna, scott}; `Δ ∈ {0.01, 0.03, 0.1, 0.3}`; `α ∈ {1/4, 1/2, 1, 2, 4, ∞}`; the 8 split choices; weights in {uniform, EI, old-decay}.
- The exponent `α` is the most important factor for reaching the top 50% on every task set (57.8-67.0% on 10-D synthetic functions, 36.6-50.1% on HPOBench, 58.6-73.3% on HPOlib; Tables 7-8). Large `α` (small floor) suits the synthetic functions; small `α` (large floor) suits the HPO benchmarks.
- `Δ`: 0.01-0.03 good for synthetic functions; discrete spaces may want larger; 0.3 is too large everywhere.
- Heuristic: best is `scott` on synthetic functions, `optuna` on HPOBench and HPOlib, `hyperopt` on JAHS-Bench-201. "optuna rarely achieves the top-5% performance on search spaces with continuous parameters" because its bandwidth stays near `(R - L)/10` to `(R - L)/5`. `scott` often gives zero bandwidth on discrete parameters. `hyperopt` is "the most stable".
- With the bandwidth tuned, `linear` with `β₁ = 0.15` "generalizes the most".
- Summary recommendation: `hyperopt` heuristic by default, `scott` for noiseless objectives, `optuna` for discrete spaces; `Δ = 0.03` by default, 0.01-0.03 for noiseless, 0.03-0.1 for noisy; `α = 2` by default, `α = ∞` for noiseless and `α = 1` for noisy; `linear β₁ = 0.15` (or `sqrt β₂ = 0.75`); EI weights.

### Comparison with other methods (section 4.3)

- Recommended setting used: multivariate, prior, magic clipping with `α = 2`, `linear β = 0.15`, EI weights, `optuna` categorical bandwidth, `hyperopt` numerical heuristic, `Δ = 0.03`.
- Baselines at default settings: BORE, HEBO, random search, SMAC, TuRBO-1, plus Optuna v4.0.0 TPE and Hyperopt TPE. 10 seeds; reported as average rank of median performance.
- Stated in text: the recommended TPE beats Hyperopt's and Optuna's TPE on both the tuning task set and a held-out validation set (6 more functions, LCBench with 7 continuous parameters on 33 datasets, 10 Olympus surrogate tasks). Optuna's TPE is better on discrete spaces. "HEBO consistently outperforms our TPE except for the 30D problems and TurBO exhibits very strong performance on the benchmark functions." HEBO needed 2.5 hours of sampling time for 200 configurations at 30-D.
- The text makes no statement about how far any TPE variant is ahead of random search; that is only in Figures 15-16 and 40-45, which were not inspected. Unverified.
- Table 9 rates the recommended TPE "medium" on continuous spaces of up to about 15 dimensions and HEBO "good".

### Small budgets, noise, parallel trials

- Budget: every experiment is 200 evaluations with 10 random startup trials, and results are broken out at 50, 100, 150 and 200. This is the only paper of the six whose ablation matches our trial count and dimension (the 10-D synthetic functions).
- Noise: the conclusion is "the control parameter settings should be changed depending on how much noise objective functions have". The mechanism is the minimum bandwidth. Section 3.3.4 introduces "intrinsic cardinality": the number of distinguishable values of a parameter given the noise; `b_min` should scale as its inverse. For a noisy objective, resolving differences smaller than the noise is wasted effort, so a wide floor (magic clipping, `α = 1`, `Δ` up to 0.1) is right; for a noiseless smooth objective it hurts.
- Step-like objectives: not discussed. The HPO benchmarks are tabular, discrete and coarse, and they are the tasks where wide bandwidth floors and larger `γ` did well. Treating our refusal count as closer to those tasks than to the smooth synthetic functions is my inference.
- Parallel or batched trials: out of scope. The conclusion lists "multi-objective, constrained, multi-fidelity, and batch optimization" as not discussed. All ablation evidence is single-objective and sequential.
- Appendix F advice: reduce or bundle parameters; include strong known settings among the initial configurations; define parameters as ordinal with about the intrinsic cardinality instead of continuous; consider other algorithms (for purely numerical spaces "CMA-ES for large-budget settings and the Nelder-Mead method for small-budget settings"; a cited study, not identified in the HTML conversion, reports local search methods consistently beating global ones); restart the optimisation after some number of evaluations because TPE "often gets stuck in a local optimum".
- Section 3.2: when the budget is abundant, "multiple independent runs of TPE are preferred".

### Against 20.6 and reading-list section 8

- Section 8 is accurate for what it covers. It recorded no ablation conclusions; those are above.
- **Startup trials.** 20.6 uses 30 of 100 (60 of 200). Every Watanabe result uses 10 of 200. The paper never varies this, so it does not show that 10 is better, but its measured behaviour of TPE at 50 and 100 evaluations is with 40 and 90 model-guided trials, which 20.6 would not have.
- **Weights.** 20.6 uses the old-decay ramp on `g`. The ablation finds old-decay robust but capped in performance, and recommends uniform or EI. The ramp can be dropped from 20.6 (uniform weights in both groups) with support from this paper; that also removes the dependence on trial order. Caveat: single-objective evidence only.
- **Bandwidth.** 20.6 uses the neighbour-gap rule with magic clipping at `α = 1` and no `Δ`. That is the paper's `hyperopt` heuristic, which it recommends as the default, with the clipping setting it recommends for noisy objectives. So 20.6's choice is consistent with the paper for a noisy, coarse objective. The paper's default for unknown noise would be `α = 2`, `Δ = 0.03`. Adding a `Δ` floor is a one-line change and worth exposing as an option.
- **Clip count.** The paper states the magic-clip `N` as the number of observations plus one (the prior). 20.6 uses `m + 2`, read from Optuna v5.0.0 source. These differ by one. Ozaki et al. 2022 Eq. 5 (paper 4 below, built on Optuna 2.0.0) gives `(b - a)/min(100, 1 + |D_x ∪ {x_p}|)`, which is `m + 2`, so 20.6 matches the implementation lineage and Watanabe's text is off by one or counts differently.
- **γ.** 20.6 uses 0.1 with no cap (Optuna's multi-objective behaviour). The paper finds 0.10 stable and 0.15 the best generaliser once bandwidth is tuned; both are within its recommended range. At 100-200 trials `γ = 0.1` gives 10-20 points in `ℓ`.
- **Multivariate.** Supported, with the qualification that its benefit at 10-D is small at 50 evaluations and grows through 200.
- **Reading-list section 10** says Optuna 4.x used a Scott-style bandwidth `0.2 m^{-1/(D+4)} (hi - lo)` under `multivariate=True`. The paper's Eq. 39 confirms this formula for v4.0.0 and reports that it does poorly on continuous spaces. If Heretic v1 ran on 4.x, its published results used the heuristic the paper found weakest for continuous parameters (the Heretic version pin was not checked here).
- **Erratum.** Section 8 flagged it as unread. Content: improvement-based and hypervolume-contribution weights give only an approximation to EI/EHVI when used in the plain ratio `ℓ/g`. No effect on 20.6, which uses uniform weights in `ℓ`.
- **Candidates and prior weight.** No evidence in this paper either way.

---

## 4. Ozaki, Tanigaki, Watanabe, Nomura, Onishi 2022 (MOTPE)

**Citation.** Ozaki, Y., Tanigaki, Y., Watanabe, S., Nomura, M., Onishi, M. *Multiobjective Tree-Structured Parzen Estimator.* Journal of Artificial Intelligence Research 73:1209-1250, 2022. https://doi.org/10.1613/jair.1.13188 (PDF https://www.jair.org/index.php/jair/article/download/13188/26784). Code: https://doi.org/10.5281/zenodo.6258358 (not read).

**Read.** All 42 pages: sections 1-6, appendices A-B, Algorithms 1-6, Tables 1-4 and A1, all figure captions, reference list. Tables 2-3 (CNN search space and template) and Table A1 were read only as far as the text describes them; their cell values were not transcribed. Hypervolume curves and attainment surfaces (Figures 4-18) were not inspected.

### Algorithm and formulas

- Split rule in terms of a reference set `Y*`: `ℓ` holds observations whose objective vector dominates or is incomparable to `Y*`; `g` holds those weakly dominated by `Y*`; `Y*` is chosen so that `p(y ∈ ℓ-region) = γ`. In practice Algorithm 2 is used: target `floor(γ |D|)`; add whole non-domination ranks while they fit; fill the rest from the next rank with greedy hypervolume subset selection (Algorithm 3). Reference point `1.1 × ` the per-objective maximum of the rank being split. Greedy HSS has a `1 - 1/e` guarantee.
- Acquisition: EHVI reduces to `∝ (γ + (1 - γ) g(x_i)/ℓ(x_i))^{-1}` (Eqs. 9-11). Appendix A: the probability of hypervolume improvement gives the same maximiser. Watanabe 2023 appendix G states that with non-uniform `ℓ` weights this is only an approximation.
- Weights: `ℓ` observations weighted in proportion to their hypervolume contribution to the `ℓ` set, `I_H(D_ℓ) - I_H(D_ℓ \ {y})`; `g` observations weight 1. The introduction says this weighting was added in the journal version to "stabilize MOTPE"; the paper contains no ablation of it against uniform weights.
- Density (Eq. 4-5): truncated Gaussian per observation; `σ = min(max(x - x_L, x_R - x, ε), b - a)` with neighbours taken from the observations plus the bounds `a`, `b`, and `ε = (b - a)/min(100, 1 + |D_x ∪ {x_p}|)`. Prior at `(a + b)/2` with `σ = b - a`, weight 1. Categorical: weighted counts plus prior weight 1 per choice. Integers: sample as real, round to nearest.
- Univariate: each parameter gets its own `ℓ`, `g` and its own set of `n_c` candidates (Algorithm 4). Built on Optuna 2.0.0.
- Parallel version (section 3.3, Algorithms 5-6): asynchronous workers; each worker, when launched, splits whatever observations are finished at that moment and samples. Unfinished evaluations are ignored; diversity comes only from the randomness of drawing from `ℓ`. Initial sampling can be uniform or Latin hypercube and is parallelised the same way. The paper contrasts this with synchronous batches, where all workers see the same observations and "batch Bayesian optimization methods require a nontrivial candidate selection approach to make the diversity of candidates".

### Settings and evidence

- WFG1-9, 21 runs each, hypervolume with fixed reference points. Settings: toy (2 objectives, 3 variables), practical (2 objectives, 9 variables), many-objective (4 objectives, 9 variables). Budget 250 including `11n - 1` Latin-hypercube initial points (32 for `n = 3`, 98 for `n = 9`). `γ = 0.10`, `n_c = 24` ("the default setting of TPE in HyperOpt and Optuna"). The practical setting is the closest match in these six papers to our problem: two objectives, nine continuous variables, 250 evaluations.
- Baselines: ParEGO, SMS-EGO, PESMO (Spearmint), later NSGA-II and HyperMapper 2.0. **There is no random-search or quasi-random baseline anywhere in the paper.** The text says the initialisation results "are the same for all methods" and are omitted from the plots. The paper therefore gives no measurement of MOTPE's gain over continuing the Latin-hypercube sample.
- Result stated in text: MOTPE comparable to or better than the GP methods on all WFG problems except WFG1 and WFG5; performance held up from 3 to 9 variables better than the GP methods. Run time: minutes for MOTPE, hours for ParEGO and PESMO, 1-2 days for SMS-EGO per 250-evaluation run.
- Failure cases. WFG1 (extremely biased: evenly spread inputs map to clustered outputs): "If there is not enough diversity in the objective space at the end of initialization, MOTPE cannot be suitable for the problem." WFG5 and WFG9 (deceptive): a region is only sampled if a good observation already lies near it, and many poor observations around an optimum suppress it. Optima on the boundary of the search space are hard to reach with truncated Gaussians (appendix B: replacing truncation with clipping helps WFG5 and hurts WFG1, 51 runs, Wilcoxon test at 0.05).
- Medium setting (section 5.1.2): 9 to 45 variables, 1000 evaluations with 100 initial points. MOTPE at 1000 evaluations matches NSGA-II at 1500-2500 for two objectives and at 3000-10000 for four. MOTPE degrades faster than NSGA-II as the number of variables grows. Run time grows non-linearly; the practical ceiling is "at most a few thousand" evaluations.
- CNN design (section 5.1.3): 150 evaluations, 50 random initial points, mixed real/integer/categorical/conditional space, objectives error rate and prediction time, noisy, 12 runs. MOTPE had the best hypervolume of the five methods.
- `γ` study (section 5.2.1): 21 values from 0.01 to 0.99, four WFG settings, two initial sizes (32 and 98), 72 experiments. Hypervolume against `γ` is "roughly mountain-shape"; extremes always do badly. Smaller `γ` gives stronger pressure to converge; larger `γ` gives more diversity. The best `γ` is larger with fewer variables, with more objectives, and with fewer initial samples (more model-guided iterations). `γ = 0.10` was the single best value in 17 of 72 experiments and is the recommendation. With `n = 9`, `γ = 0.10` converged better than `0.25`.
- Note the direction: in MOTPE smaller `γ` means more convergence pressure, while Watanabe describes smaller `β` as more explorative in single-objective TPE. The two papers describe different mechanisms (Pareto-front coverage against prior weight and density-ratio cancellation) and do not reconcile them.
- No ablation of `n_c`, of the number of initial points as such (only its interaction with `γ`), of the bandwidth rule, or of the prior.

### Small budgets, noise, parallel trials

- Small budget: 250 evaluations (152 model-guided after 98 initial) in the practical setting and 150 (100 model-guided) in the CNN problem.
- Initialisation size: `11n - 1` Latin-hypercube points is taken from earlier GP literature, with no test that it suits TPE. For our 10 parameters it would be 109 initial points, which is most or all of a 100-200 trial budget. The CNN experiment used 50 of 150.
- Noise: the CNN problem is called noisy and Spearmint was switched to a Gaussian likelihood for it; MOTPE has no noise setting and none is discussed. Step-like objectives are not discussed. The "biased problem" failure is the nearest relevant case: when most initial points land in one corner of objective space, the densities carry little information.
- Parallel (section 5.2.2, Table 4): WFG with 2 objectives and 9 variables, 98 initial points, simulated 60 ± 15 s evaluations, asynchronous workers. Mean number of evaluations needed to reach the hypervolume that sequential MOTPE reaches at 250: 277.9 with 10 workers, 354.1 with 20, 391.8 with 30. Subtracting the 98 initial points, the model-guided evaluations rise from 152 to about 180, 256 and 294 (my arithmetic): 18%, 68% and 93% more. Wall-clock speedups 9.2×, 14.5×, 19.6×. On two problems (WFG1, WFG5) 10 workers needed slightly fewer evaluations than sequential (247, 246). The authors conclude that the extra evaluations are an acceptable price.
- CNN with 4 workers: reached the sequential hypervolume in 142 minutes against 555 (the paper prints the ratio as "142/555 ≈ 0.26"); evaluation times ranged from 69 s to 4392 s, which is the argument for asynchronous over synchronous batches.
- Section 5.1.2 recommendation: if the evaluation count is the binding constraint, use MOTPE; if many parallel workers are available and the count can grow, "parallelized NSGA-II seems to be more preferable", since it parallelises synchronously up to its population size without loss.

### Against 20.6 and reading-list section 9

- Section 9 is accurate on Algorithms 2-3, the weights, and the settings.
- Missed: section 3.3 and 5.2.2 on parallelisation, including the measured sample-efficiency loss. 20.6 has no rule for calling `suggest()` with trials outstanding; the paper's rule is to ignore them. Its measurements are for asynchronous workers. A synchronous batch, where every suggestion in the batch sees identical data, is the case the paper says needs extra diversity handling and does not measure.
- Missed: no random or quasi-random baseline exists in this paper, so reading-list section 20.8's caution about TPE's margin over random search is neither supported nor contradicted by it.
- Missed: the `γ` study. It supports `γ = 0.10` for two objectives and nine variables with 98 initial points, and indicates a somewhat larger `γ` when the initial sample is small (the 32-point case).
- Refinement: MOTPE uses `floor(γ |D|)`; 20.6 uses `ceil(0.1 n)` (Optuna). At `n = 30` both give 3; the difference is at most one point.
- Refinement: MOTPE's bandwidth has no special case for the smallest and largest observation; 20.6 has one (from Optuna v5.0.0). Not a contradiction, two implementations.
- Refinement: all MOTPE evidence is for the univariate estimator with hypervolume-contribution weights in `ℓ` and 24 candidates per parameter. 20.6 is multivariate, uniform `ℓ` weights, 128 joint candidates. None of the six papers evaluates that combination on a multi-objective problem. The claim that 20.6 will perform like MOTPE is an extrapolation.
- Refinement: the failure analysis (boundary optima, biased objective spaces) applies to 20.6 unchanged, since it uses the same truncated Gaussians. For our problem an optimum on a bound is plausible (for example a weight at its maximum, or a kernel width at an end of its range); that is my inference about our search space, not something the paper says.

---

## 5. Falkner, Klein, Hutter 2018 (BOHB)

**Citation.** Falkner, S., Klein, A., Hutter, F. *BOHB: Robust and Efficient Hyperparameter Optimization at Scale.* ICML 2018, PMLR 80. arXiv 1807.01774v1. https://arxiv.org/abs/1807.01774. Code: https://github.com/automl/HpBandSter (not read).

**Read.** All 19 pages of the arXiv PDF: sections 1-6 and supplementary sections A-J, Algorithms 1-2 and the successive-halving listing, all captions. The supplementary tables of search spaces and budgets (Tables 1-4) and all plots were not transcribed or inspected. The default values of BOHB's own hyperparameters are given in figure legends that did not survive text extraction; see below.

### Algorithm and formulas

- Multi-fidelity setting: a cheap approximation `f~(x, b)` with budget `b ∈ [b_min, b_max]`, `f~(x, b_max) = f(x)`, quality increasing in `b`. Budgets used in the paper: training iterations, number of data points, MCMC steps, number of repeated trials.
- Successive halving (appendix C): evaluate `n` configurations at budget `b`, keep the best `1/η`, multiply the budget by `η`, repeat until `b_max`. `η = 3` throughout.
- Hyperband (Algorithm 1): `s_max = floor(log_η(b_max/b_min))`; for `s = s_max, ..., 0`, sample `n = ceil((s_max + 1)/(s + 1) · η^s)` configurations and run successive halving from initial budget `η^{-s} b_max`. Each bracket costs about the same total budget, at most `(s_max + 1) · b_max`. (The formula for `n` is taken from the extracted listing, where line breaks were lost; check against the PDF before implementing.)
- BOHB replaces Hyperband's random sampling with Algorithm 2:
  1. With probability `ρ` return a uniform random configuration.
  2. Take the largest budget `b` with at least `N_min + 2` observations; if none, return a random configuration.
  3. Fit `ℓ` and `g` on that budget's observations only: `N_{b,ℓ} = max(N_min, q · N_b)` best, `N_{b,g} = max(N_min, N_b - N_{b,ℓ})` worst, with `N_min = d + 1` for `d` parameters. The two groups may overlap when data are scarce.
  4. Draw `N_s` samples from `ℓ'`, which is `ℓ` with every bandwidth multiplied by a factor `b_w`; return the sample with the largest `ℓ(x)/g(x)`.
- The KDE is "a single multidimensional KDE" (statsmodels `MultivariateKDE`: a mixture over observations of products of one-dimensional kernels; Gaussian for continuous, Aitchison-Aitken for categorical; Scott's rule bandwidths). The stated reason is "to better handle interaction effects in the input space". Maximum-likelihood bandwidth selection was tried and "did not yield better performance but caused a significant overhead".
- No prior component is described.
- Worst-case argument: because a fraction `ρ` of configurations is random, BOHB is at most `ρ^{-1} · (s_max + 1)` times slower than random search when the low fidelities mislead.
- The model always uses the largest budget with enough data, so that wrong conclusions from small budgets are eventually overridden.

### Settings and the evidence behind them

- Stated in text: `η = 3`, `N_min = d + 1`, Scott's rule. The defaults for `ρ`, `q`, `N_s` and `b_w` are referred to appendix G, where they appear only in figures. From memory of the HpBandSter defaults they are `ρ = 1/3`, `q = 15%`, `N_s = 64`, `b_w = 3`; unverified against the paper.
- Appendix G varies the number of samples, the random fraction, `η` and the bandwidth factor on six surrogate benchmarks (Figures 3-6). The only textual conclusion is in the main text: "BOHB is quite insensitive to its hyperparameters, with the default working robustly across different scenarios", and that `η` matters little in a reasonable range. The curves were not inspected, so no finer conclusion is recorded. This is the only ablation of the number of EI candidates in the six papers, and its result as stated is insensitivity.
- `b_min` and `b_max` are called the more important choices: "an evaluation with a budget of b_min should contain some information about the quality of a configuration with larger budgets".
- Bandwidth widening for sampling (`b_w`): "improves convergence especially in the late stages of the optimization, when the model on the biggest budget is queried frequently but updated rarely".

### Results as stated in the text

- Counting ones, 16 dimensions (8 categorical, 8 continuous), 512 runs: "Random search worked very poorly on this benchmark and was quickly dominated by the model-based methods SMAC and TPE." Hyperband was faster early, TPE and SMAC passed it once their model was informative, BOHB was best. At 64 dimensions TPE and SMAC beat BOHB because low-budget evaluations became too noisy to help. The function is separable, and the authors expect univariate TPE to beat BOHB's multivariate KDE on it for that reason.
- SVM on MNIST surrogate, 2 parameters: BOHB similar to Fabolas, slightly better than Hyperband. The authors note that on low-dimensional continuous problems GP methods "usually work better than other methods, such as kernel density estimators".
- Feed-forward networks, 6 parameters, six datasets, surrogate benchmarks, 512 runs (50 for GP-BO): Hyperband gives "a roughly three-fold speedup over RS" early; "for large enough budgets TPE and GP-BO caught up in all cases, and in the end found better configurations than HB and RS"; "All model-based methods substantially outperformed RS at the end of their budget"; BOHB reached Hyperband's final performance "100 times faster". Appendix E: random search is "clearly the worst optimizer across all datasets when the budget is large enough for GP-BO and TPE to leverage their model", and plain BO can have an advantage at very large budgets because BOHB's low-fidelity evaluations become "a constant overhead without any gain".
- Bayesian neural networks (5 parameters, 50 runs) and PPO on cartpole (8 parameters, 50 runs, each evaluation averaging up to nine seeds, budget = number of seeds): Hyperband and BOHB start equal; BOHB converges to better configurations; on PPO "the budget for this benchmark was not sufficient for TPE to find the same configuration."
- CIFAR-10 residual network: 19 workers, budgets 22 to 600 epochs, 16 iterations, 33 GPU-days, 2.78% test error. Single run.
- How many function evaluations these budgets correspond to is on the plot axes only; the text gives time or MCMC-step axes. Whether the reported TPE advantage over random search appears within 100-200 full evaluations cannot be determined from the text. Unverified.

### Small budgets, noise, parallel trials

- Small budgets are the paper's motivation: "The overall budget that most researchers and practitioners can afford during development is often not much larger than that of fully training a handful of models". The proposed answer is cheap fidelities, with the statement that Hyperband "typically outperforms random search and Bayesian optimization methods operating on the full function evaluation budget quite easily for small to medium total budgets", while its advantage over random search "typically diminishes" at large budgets.
- Noise: observations are modelled as `f(x) + ε`. Two concrete points: the PPO experiment handles a very noisy objective by making the number of repeated seeds the fidelity; and in the 64-dimensional counting-ones case low-budget (noisy) evaluations stop being useful for the model. Surrogate benchmarks are deterministic and the authors list that as a limitation (appendix I).
- Step-like objectives: not discussed.
- Parallel (section 4.2, appendix F): TPE's parallelism "is achieved by limiting the number of samples to optimize EI, purposefully not optimizing it fully to obtain diversity". BOHB uses one worker pool; when a worker frees up, it samples a new configuration from the current model, giving preference to waiting low-budget runs; a new bracket starts only when the running ones are not waiting for workers. Measured: near-linear speedup for 2-8 workers, sublinear beyond; about 15× with 32 workers to reach regret `10^-2` on one benchmark. Cause of the loss with many workers: "more random configurations are evaluated in parallel before the first model is built".

### Against 20.6 and reading-list section 20.8

- BOHB was "downloaded, not read" in the reading list; nothing there to contradict. Watanabe's Table 2 row for BOHB (linear 0.15, Scott, multivariate, no magic clipping) is consistent with what this paper states, except that `q` is not given in the extracted text.
- BOHB is the origin of the multivariate KDE used in 20.6 (mixture of per-observation product kernels). It introduces it with a one-sentence rationale and no ablation against the univariate form; the ablation is Watanabe's.
- Two BOHB devices absent from 20.6: a constant fraction `ρ` of uniformly random proposals throughout the run, and widening the `ℓ` bandwidths when drawing candidates. Both add exploration and both make simultaneous suggestions more diverse. 20.6 has neither; its exploration comes from the prior component and the magic-clip floor.
- BOHB's remark that candidates are deliberately few to keep suggestions diverse runs against 20.6's `n_candidates = 128` when trials are batched: more candidates make the arg-max more deterministic, so suggestions drawn from the same data are more alike. The paper states the mechanism and gives no measurement tied to candidate count beyond "insensitive".
- Section 20.5 of the reading list proposes skipping generation when KL exceeds a ceiling, and section 20.8 proposes a token-level refusal proxy. Both are cheap-fidelity ideas. BOHB's condition for them to help is that the cheap evaluation "should contain some information about the quality of a configuration with larger budgets". Natural fidelities for our problem would be the number of evaluation prompts or the number of generated tokens; that mapping is my inference and the paper says nothing about it.

---

## 6. Akiba, Sano, Yanase, Ohta, Koyama 2019 (Optuna)

**Citation.** Akiba, T., Sano, S., Yanase, T., Ohta, T., Koyama, M. *Optuna: A Next-generation Hyperparameter Optimization Framework.* KDD 2019. arXiv 1907.10902v1. https://arxiv.org/abs/1907.10902

**Read.** All 10 pages: sections 1-7, Algorithm 1, Tables 1-2, captions of Figures 1-12, references. No appendix. The PDF is two-column and the text extraction interleaved columns in places; sections 3 and 5 were read with care, sections 1-2 and 4 (API and storage design) were read for content only. Plots not inspected.

### What the paper contains

It is a software-design paper. Three claims: a define-by-run API (the search space is built by calls inside the objective function), efficient sampling and pruning, and a storage layer that lets several worker processes share one study.

- **Sampling (section 3.1).** Two kinds of sampler: "relational sampling that exploits the correlations among the parameters and independent sampling that samples each parameter independently". TPE in this paper is an independent sampler: "some sampling algorithms like TPE are known to perform well even without using the parameter correlations". Relational samplers named are CMA-ES and GP-BO. The paper gives no TPE formulas, no `γ`, no candidate count, no startup count, no bandwidth rule, and nothing on multi-objective optimisation or multivariate TPE. Those all entered Optuna after this paper.
- **Pruning (section 3.2, Algorithm 1).** A variant of asynchronous successive halving (ASHA). Inputs: minimum resource `r`, reduction factor `η`, minimum early-stopping rate `s`. For a trial at step `step`: `rung = max(0, log_η(floor(step/r)) - s)`; if `step` is not a rung boundary `r · η^{s + rung}`, do not prune; otherwise compare the trial's intermediate value with all trials' values at that step and prune unless it is within the top `floor(n/η)`; when fewer than `η` trials have reached the rung, only the best is promoted. No repechage: a pruned trial is never resumed. Each worker decides alone from the provisional ranking, so no worker waits on another. (Lines 2-4 of the listing were lost in extraction; the rung-boundary condition is reconstructed from the surrounding description. Check against the PDF before implementing.)
- **Distributed runs (section 4).** Workers are independent processes that read and write a shared database. The paper does not describe any handling of pending trials by the sampler.

### Evidence

- Section 5.1: 56 black-box test cases (the Dewancker et al. suite), 80 trials each, 30 repeats, paired Mann-Whitney U test at `α = 0.0005`. Method under test: TPE for the first 40 trials, then CMA-ES. It is "statistically worse" than random search in 1 of 56 cases, than Hyperopt in 1 of 56, than SMAC3 in 3 of 56. GPyOpt is better than it in 34 of 56 cases while taking about twenty times longer per study. The text does not say in how many cases TPE+CMA-ES is statistically better than random search; that count is in Figure 9 only. Unverified. Plain TPE inside Optuna is not evaluated separately.
- Section 5.2: simplified AlexNet on SVHN, 8 hyperparameters, 4-hour studies, 40 repeats. Without pruning, TPE and random search completed 35.8 and 36.0 trials per study. With ASHA pruning, TPE explored 1278.6 trials of which 1271.5 were pruned; random search 1119.3 of which 1111.3 were pruned. "Pruning can significantly accelerate the optimization for both TPE and random search"; ASHA beat median pruning. The authors' conclusion: "sampling algorithm alone is not sufficient for cost-effective optimization."
- Section 5.3: same setup, TPE with 1, 2, 4 and 8 workers. "The optimization scores per the number of trials (i.e., parallelization efficiency) barely changes with the number of workers." With pruning as well, scaling stays linear.
- Section 6: applications (object detection, HPL, RocksDB with 34 parameters, FFmpeg). RocksDB: 937 parameter sets explored in 4 hours with pruning against 39 without.

### Small budgets, noise, parallel trials

- Small budgets: the 80-trial benchmark is the only result in these six papers at fewer than 100 trials with a random-search comparison and significance testing. It is single-objective and for a TPE-then-CMA-ES hybrid.
- Noise and step-like objectives: not discussed.
- Parallel: no loss in per-trial efficiency up to 8 workers on one problem. Ozaki et al. measured an 18% increase in model-guided evaluations at 10 workers and far more at 20-30. The two results are compatible if the loss is small below about 10 workers; neither paper tests synchronous batches.

### Against 20.6 and reading-list section 10

- Section 10 describes Optuna v5.0.0 source and cites this paper as "not read". Nothing in the paper contradicts section 10, because the paper specifies none of what section 10 describes. It should not be cited as the source for any TPE setting in 20.6 (`γ = 0.1`, 128 candidates, the ramp, magic clipping, multivariate sampling, the multi-objective split).
- The paper's own position is that TPE is used as an independent (univariate) sampler and that a relational sampler takes over later (CMA-ES after 40 trials). 20.6's multivariate, multi-objective TPE has no support from this paper.
- Relevant to 20.5 and 20.8 of the reading list: the largest effect measured in this paper comes from pruning. The reading list's "evaluate KL first and skip generation" idea is a one-rung pruner in this paper's terms.

---

## 7. Consolidated corrections to reading-list section 20.6

Each item names the paper that supports it. "Unmeasured" means none of the six papers tests it.

1. **Evidence base.** 20.6 is Optuna v5.0.0 behaviour: multivariate KDE, uniform `ℓ` weights, old-decay `g` weights, neighbour-gap bandwidths with magic clipping, non-domination split with HSSP. No paper among the six evaluates this combination on a multi-objective problem. Ozaki et al. evaluate the split with a univariate KDE and hypervolume-contribution weights. Watanabe evaluates the multivariate KDE on single-objective problems. The spec is a reasonable composite, and its expected performance is an extrapolation.
2. **Old-decay ramp on `g`.** Watanabe's ablation: robust for reaching the top half of settings, but it limits top performance; uniform or improvement-based weights are recommended. The 2013 rationale for the ramp is univariate TPE's independence assumption, which does not apply to a multivariate KDE. Use uniform weights in both groups. This removes the ramp constants and the need to keep groups in trial order.
3. **Startup count.** 30 of 100 or 60 of 200 comes from Heretic. Watanabe's whole ablation uses 10 of 200. Ozaki et al. use `11n - 1` Latin-hypercube points (98 of 250) by GP-literature convention, and report that the best `γ` shifts with the initial-sample size, without saying which size is better. BOHB starts modelling at `d + 3` observations. No paper ablates this. A smaller startup is defensible; the right value is unmeasured.
4. **Startup sampler.** 20.6 uses uniform random points. Ozaki et al. use Latin hypercube sampling for continuous spaces and say any sampler can be used. A space-filling design for the startup phase is consistent with the papers.
5. **`γ`.** 0.1 is supported for two objectives and nine variables (Ozaki et al., best in 17 of 72 experiments, mountain-shaped sensitivity) and is one of Watanabe's two stable choices. Ozaki et al. find a larger `γ` better when the initial sample is small. Keep 0.1 as default and expose it.
6. **Bandwidth floor.** The neighbour-gap rule is Watanabe's recommended default heuristic. Magic clipping with exponent 1 is his recommendation for noisy objectives and is harmful on smooth noiseless ones. Add an optional absolute floor `Δ (hi - lo)` with `Δ` in 0.03-0.1; this is his second lever for noisy problems. The Scott-style rule of Optuna 4.x (reading-list section 10) is the weakest choice on continuous parameters in his data.
7. **Number of candidates.** 128 comes from Heretic's configuration. The papers use 100 (2011), 24 (Ozaki et al., per parameter, citing Hyperopt and Optuna defaults) and a value in BOHB's figures. Watanabe does not vary it. BOHB reports insensitivity and states that keeping the EI optimisation shallow is what makes parallel suggestions diverse. No paper supports 128 over 24; for batched suggestions a smaller count is the safer direction (inference from BOHB's stated mechanism).
8. **Prior weight.** Fixed at 1 everywhere. Watanabe shows the prior itself is needed; nobody varies the weight.
9. **Pending trials.** 20.6 does not say what `suggest()` does while trials are outstanding. Bergstra et al. 2011 and Ozaki et al. ignore them and rely on sampling noise; measured cost is 18% more model-guided evaluations at 10 asynchronous workers, 68% at 20, 93% at 30 (Ozaki et al., Table 4). Optuna reports no loss to 8 workers. A synchronous batch from identical data is unmeasured; Ozaki et al. say that case needs explicit diversity handling. BOHB's devices for this are a constant fraction of uniform random proposals and widened `ℓ` bandwidths when sampling.
10. **Greedy selection and local search.** Watanabe: TPE's acquisition is equivalent to probability of improvement, it searches locally and "often gets stuck in a local optimum"; he advises restarts. Ozaki et al.: regions with no good observation nearby are rarely sampled, and optima on a boundary are hard to reach with truncated Gaussians. 20.6 inherits both properties.
11. **Integers.** 20.6 treats an integer as a float on `[lo - 0.5, hi + 0.5]` and rounds. Watanabe's discrete kernel integrates the Gaussian over `[x - q/2, x + q/2]` and normalises over `[L - q/2, R + q/2]`; Ozaki et al. sample a real and round. 20.6's version samples from the same distribution as Watanabe's but scores the candidate with a point density where Watanabe uses the bin mass. For bandwidths at or above the magic-clip floor the difference is small (my judgement, not tested).
12. **Erratum (Watanabe appendix G).** Improvement-based and hypervolume-contribution weights only approximate EI and EHVI in the plain ratio. No effect on 20.6.
13. **Size estimate.** The reading list's 280 lines for 20.6 does not include normal CDF and inverse CDF if written by hand, pending-trial handling, or a startup design. See the estimates below.

---

## 8. Recommendation for our search

Problem: about 10 continuous or integer parameters, two minimised objectives (refusal count on up to about 100 prompts, which takes at most about 101 values; KL divergence, continuous), 100 to 200 expensive trials, trials can run in batches.

Line counts are my estimates for Rust without tests, assuming the two-objective case only and an existing evaluator that returns `(refusals, kl)` for a parameter vector. None comes from the papers.

### (a) Quasi-random sweep with Pareto selection

**What it is.** Generate all `N` points up front from a Sobol sequence or a Latin hypercube, evaluate in any order and any batch size, report the non-dominated set.

**Evidence in the papers.**

- None of the six papers tests a Sobol sequence. Ozaki et al. use Latin hypercube sampling for their initial design and spend 98 of 250 evaluations on it in the two-objective, nine-variable setting; they report no result for continuing it, and their paper has no random baseline at all.
- Random search as a baseline loses to model-based search at the end of the budget wherever it is tested in single-objective work: Bergstra et al. 2011 (200 trials, 32 dimensions, one run), Bergstra et al. 2013 (TPE passes the best of 2000 random trials within 200 trials, 238 dimensions, one run), Falkner et al. ("all model-based methods substantially outperformed RS at the end of their budget", six-parameter surrogates, 512 runs), Akiba et al. (TPE then CMA-ES significantly worse than random in 1 of 56 cases at 80 trials). The size of the gap at 100-200 full evaluations in 10 dimensions is not stated in any text; where it exists it is in plots I did not inspect.
- Stated advantages of random search (Bergstra et al. 2013): "trivially parallel", simpler, and independent trials support cleaner analysis.
- Bergstra et al. 2011, section 5: random search matched expert manual tuning within 32 trials on several datasets and failed on others.

**My inference.**

- Batching costs a quasi-random sweep nothing, and its result does not depend on batch size. This is the only option of the three with that property.
- A low-discrepancy design should do at least as well as uniform random at equal `N`. The papers do not test this.
- 128 points in 10 dimensions is sparse (128^(1/10) ≈ 1.6 levels per axis). If the good region is a small fraction of the box, a sweep finds few points in it and cannot refine them. Whether our edit has a small good region is an empirical question about our problem.
- The sweep is also the startup phase of (b), so the code is not thrown away.

**Size.** About 120-160 lines: Sobol generator for 10 dimensions with embedded direction numbers 60-80 (or about 10 with a crate; a Latin hypercube is about 25), Pareto front and result selection 50-60, scaling and integer rounding 15-20.

### (b) Multivariate TPE as specified in 20.6

**Evidence in the papers.**

- For the components: multivariate KDE, prior, and a bandwidth floor are each supported by Watanabe's ablation (200 evaluations, 10 seeds, including 10-dimensional functions), on single-objective problems. The non-domination split with `γ = 0.1` is supported by Ozaki et al. on two-objective, nine-variable problems at 250 evaluations, with a univariate KDE.
- For the noise match: Watanabe's finding that wide bandwidth floors help on coarse tabular benchmarks and hurt on smooth functions is the closest evidence for a step-like objective. It favours 20.6's magic clipping.
- For timing: Watanabe's importance tables show the multivariate kernel contributing little at 50 evaluations in 10 dimensions and most at 150-200. With 30 startup trials in a 100-trial run, 20.6 has 70 guided trials.
- For batches: 18% more guided evaluations needed at 10 asynchronous workers (Ozaki et al.); no loss to 8 workers (Akiba et al., one problem). Synchronous batches are unmeasured.
- Against: TPE is a local, exploitative method that can stall in one mode (Watanabe); it does poorly when the initial sample has little diversity in objective space and when optima sit on bounds (Ozaki et al.); on continuous spaces under about 15 dimensions a GP method (HEBO) beat tuned TPE consistently (Watanabe), and GPyOpt beat TPE-then-CMA-ES in 34 of 56 cases (Akiba et al.), while Ozaki et al. found MOTPE ahead of three GP multi-objective methods at nine variables.

**My inference.**

- The combination in 20.6 has not been evaluated in any of these papers. The individual pieces each have support.
- Our objective space may be "biased" in Ozaki's sense: many random edits probably give either unchanged refusals with near-zero KL or broken output with large KL, with few points between. That is the stated failure condition for MOTPE and is worth checking on the first sweep by plotting the startup points in objective space.
- With synchronous batches of size `B`, the model is refit only `(N - startup)/B` times. At `N = 100`, startup 30 and `B = 10` that is 7 refits. The method then behaves like a few generations of an estimation-of-distribution algorithm, and its advantage over (a) should shrink as `B` grows. No paper measures this.
- Changes I would make to 20.6 before building it, each tied to section 7: uniform weights (item 2); Sobol or Latin-hypercube startup of 20-30 points, or one to two batches (items 3-4); optional `Δ` floor (item 6); candidates configurable with a default well below 128 when batching (item 7); for batches, draw each suggestion independently from the same model, ignore pending trials, and add one diversity device, either a fixed fraction of quasi-random points per batch or temporarily adding already-chosen batch members to the `g` group (item 9; the second device is not from these papers); allow sampling to clip to bounds as an option if early fronts sit on a bound (item 10).

**Size.** About 350-450 lines on top of (a): split and greedy two-objective HSSP 80-100, density construction 60-80 (less without the ramp), truncated-normal sampling and log-density 50-60, normal CDF and inverse CDF 50-60 if no crate, candidate sampling and scoring 40-50, batch and pending handling 30-40, state save and restore 30-40.

### (c) Alternatives the papers support

**(c1) Successive halving on a cheap proxy, with any sampler.** Falkner et al. and Akiba et al. both report their largest gains from spending less on bad configurations: Hyperband "typically outperforms random search and Bayesian optimization methods operating on the full function evaluation budget quite easily for small to medium total budgets"; ASHA pruning raised the number of configurations explored in fixed time from about 36 to over 1100 for both TPE and random search. The condition (Falkner et al., appendix G) is that the cheapest evaluation "should contain some information about the quality of a configuration with larger budgets"; when it does not, the low-fidelity runs are pure overhead (their 64-dimensional case).

My inference for our problem: there are two natural fidelities. KL needs one forward pass per harmless prompt and no generation, so it is a cheap first rung: compute KL, and stop the trial if it exceeds a ceiling (reading-list 20.5 already proposes this). The refusal count can be estimated on a subset of the harmful prompts before the full set, for example 10, then 30, then 100 with `η = 3`. The standard error of a refusal rate near 0.5 is about 0.16 on 10 prompts and 0.09 on 30 (binomial, my arithmetic), so the first rung can separate "mostly refuses" from "mostly complies" and little else. Two things the papers do not cover: successive halving needs a scalar ranking and all six papers' multi-fidelity results are single-objective (Ozaki et al. list multi-fidelity MOTPE as future work), so we would rank within a rung by non-domination rank or by refusals subject to a KL ceiling; and whether a prompt subset is informative for our edits is untested.

Size: about 120-180 lines on top of (a): rung schedule and promotion 50-70, ranking rule 30-40, evaluator changes to accept a prompt subset and reuse partial results 40-70.

**(c2) NSGA-II.** Ozaki et al. recommend it over MOTPE only when many parallel workers are available and the evaluation count can grow; at equal counts MOTPE at 1000 evaluations matched NSGA-II at 1500-2500 for two objectives. At a fixed 100-200 evaluations the paper's evidence is against it. About 200 lines. Not recommended.

**(c3) Scalarise and use a local optimiser.** Watanabe's appendix F suggests Nelder-Mead for small budgets on purely numerical spaces and reports (citing a study I could not identify from the conversion) that local methods beat global ones; Akiba et al. switch from TPE to CMA-ES after 40 trials. Both are single-objective, so we would optimise something like refusals subject to a KL budget and get one point of the front per run. Nelder-Mead does not batch naturally, and a step-like objective gives it flat simplices (my inference). Nelder-Mead about 100 lines, CMA-ES about 250-300 with an eigendecomposition. Worth considering only as a final polish around a chosen front point.

**(c4) Gaussian-process methods.** Mixed evidence, as listed under (b), high implementation cost in Rust (well over 500 lines with hyperparameter fitting and a multi-objective acquisition), and slow at scale. Not recommended.

### Recommendation

1. Build (a) first, with a Sobol or Latin-hypercube design, the Pareto utilities, and the KL-first gate from (c1). It is the smallest piece, it is unaffected by batching, every other option reuses it, and the papers' own practice (Ozaki et al.) is to spend a large space-filling sample before any modelling. Add to the initial design any known-good settings (Watanabe appendix F: "include strong baseline settings in initial configurations"), for example Heretic's defaults.
2. Look at the first 30-60 points in objective space. If they are spread along a trade-off, continue. If nearly all sit in two clusters (no effect, or broken), the search box needs narrowing before any optimiser will help; that is Ozaki's "biased problem" condition.
3. Add (b) as the second phase, with the changes listed above, and run it in batches. The papers support expecting it to beat continued quasi-random sampling by the end of 200 trials in a single-objective, sequential setting. For our two-objective, batched setting that expectation is my extrapolation, so the comparison against (a) at equal trial counts, over several seeds, by hypervolume, should be run once on a small model before TPE is made the default.
4. Add prompt-subset rungs from (c1) only if generation time dominates and step 2 shows that a small subset ranks trials consistently with the full set. This is orthogonal to the choice between (a) and (b).
5. Reduce the dimension before tuning the optimiser (Watanabe appendix F: "reduce or bundle hyperparameters as much as possible"; reading-list 20.8 already suggests tying the attention and MLP kernels). In Watanabe's data and in Ozaki's, lower dimension helps TPE more than any setting does.

What the papers support: each component of (b) separately; the value of pruning; `γ = 0.1`; a bandwidth floor for noisy objectives; ignoring pending trials at a cost that grows with worker count. What is my inference: that these carry over to the multivariate, two-objective, synchronously batched case; that Sobol improves on uniform random here; that KL and prompt subsets are informative fidelities; and all line counts.
