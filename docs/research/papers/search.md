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
- **Clip count.** The paper states the magic-clip `N` as the number of observations plus one (the prior). 20.6 uses `m + 2`, read from Optuna v5.0.0 source. These differ by one; the source reading was not re-checked here.
- **γ.** 20.6 uses 0.1 with no cap (Optuna's multi-objective behaviour). The paper finds 0.10 stable and 0.15 the best generaliser once bandwidth is tuned; both are within its recommended range. At 100-200 trials `γ = 0.1` gives 10-20 points in `ℓ`.
- **Multivariate.** Supported, with the qualification that its benefit at 10-D is small at 50 evaluations and grows through 200.
- **Reading-list section 10** says Optuna 4.x used a Scott-style bandwidth `0.2 m^{-1/(D+4)} (hi - lo)` under `multivariate=True`. The paper's Eq. 39 confirms this formula for v4.0.0 and reports that it does poorly on continuous spaces. If Heretic v1 ran on 4.x, its published results used the heuristic the paper found weakest for continuous parameters (the Heretic version pin was not checked here).
- **Erratum.** Section 8 flagged it as unread. Content: improvement-based and hypervolume-contribution weights give only an approximation to EI/EHVI when used in the plain ratio `ℓ/g`. No effect on 20.6, which uses uniform weights in `ℓ`.
- **Candidates and prior weight.** No evidence in this paper either way.

