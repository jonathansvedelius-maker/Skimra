/-!
# Whose record it is, proved for a small model of the language

Two things about apps that the check accepts:

- `reads_only_own`: what a screen shows somebody depends only on what is public, and on the records
  that `seen by` lets them see. Not on anything else, not even through a count or a filter.
- `changes_only_own`: a button only changes and removes records that `changed by` lets the person
  who presses it change.

The check here is `src/check/owners.rs` written again. `README.md` says what is left out.
-/

namespace Skimra.Owners

abbrev Data := Nat
abbrev Id := Nat
/-- Numbers, links and people. A link is the number of the record, and a person that of the account. -/
abbrev Val := Nat

/-! ## The language -/

inductive Root where
  /-- Whoever uses the app. -/
  | me
  /-- One of the records around the code. The outermost is 0. -/
  | row (k : Nat)
deriving Repr, DecidableEq

/-- `team.leader` of a record: where it starts, and the fields that lead on. -/
abbrev Term := Root × List Nat

inductive Expr where
  | lit (v : Val)
  | term (t : Term)
  | bin (k : Nat) (a b : Expr)
  | eq (a b : Expr)
  | ne (a b : Expr)
  | and (a b : Expr)
  | or (a b : Expr)
  | not (a : Expr)
  /-- `sum(value where cond)` over the records of `d`. `count` is the sum of 1. -/
  | fold (d : Data) (cond value : Expr)
deriving Repr

/-- `seen by` or `changed by`: roles, and ways to a person. -/
structure Audience where
  roles : List Nat
  people : List (List Nat)
deriving Repr

structure App where
  /-- The data that a field links to. -/
  link : Data → Nat → Option Data
  /-- The fields marked `public`. -/
  isOpen : Data → Nat → Bool
  /-- Whether any field is `public`, so that everybody may know that the record is there. -/
  someOpen : Data → Bool
  /-- Without `seen by`, everybody may see. -/
  seen : Data → Option Audience
  /-- Without `changed by`, nobody may change. -/
  changed : Data → Option Audience

structure Person where
  id : Id
  role : Nat

structure Store where
  ids : Data → List Id
  val : Data → Id → Nat → Val

/-- The records around the code, the outermost first. -/
abbrev Records := List (Data × Id)

section Run
variable (app : App) (op : Nat → Val → Val → Val) (u : Person)

/-- Follows links from a value. `at_` is the data it is a record of, if it is one. -/
def walk (σ : Store) : Option Data → Val → List Nat → Val
  | _, v, [] => v
  | some d, v, f :: p => walk σ (app.link d f) (σ.val d v f) p
  | none, _, _ :: _ => 0

/-- The data that a way leads to, if it is a link. -/
def kind : Option Data → List Nat → Option Data
  | at_, [] => at_
  | some d, f :: p => kind (app.link d f) p
  | none, _ :: _ => none

def start (rs : Records) : Root → Option Data × Val
  | .me => (none, u.id)
  | .row k => match rs[k]? with
    | some (d, i) => (some d, i)
    | none => (none, 0)

def Term.val (σ : Store) (rs : Records) (t : Term) : Val :=
  walk app σ (start u rs t.1).1 (start u rs t.1).2 t.2

def eval (σ : Store) : Records → Expr → Val
  | _, .lit v => v
  | rs, .term t => Term.val app u σ rs t
  | rs, .bin k a b => op k (eval σ rs a) (eval σ rs b)
  | rs, .eq a b => if eval σ rs a = eval σ rs b then 1 else 0
  | rs, .ne a b => if eval σ rs a = eval σ rs b then 0 else 1
  | rs, .and a b => if eval σ rs a ≠ 0 ∧ eval σ rs b ≠ 0 then 1 else 0
  | rs, .or a b => if eval σ rs a ≠ 0 ∨ eval σ rs b ≠ 0 then 1 else 0
  | rs, .not a => if eval σ rs a = 0 then 1 else 0
  | rs, .fold d c v =>
    (((σ.ids d).filter fun i => eval σ (rs ++ [(d, i)]) c != 0).map
      fun i => eval σ (rs ++ [(d, i)]) v).sum

/-- What `seen by` and `changed by` mean when the app runs. -/
def Audience.has (a : Audience) (σ : Store) (d : Data) (i : Id) : Prop :=
  u.role ∈ a.roles ∨ ∃ p ∈ a.people, walk app σ (some d) i p = u.id

def maySee (σ : Store) (d : Data) (i : Id) : Prop :=
  ∀ a, app.seen d = some a → a.has app u σ d i

def mayChange (σ : Store) (d : Data) (i : Id) : Prop :=
  ∃ a, app.changed d = some a ∧ a.has app u σ d i

end Run

/-! ## The check -/

/-- Terms that are the same. -/
abbrev Facts := List (Term × Term)
/-- What the conditions around say. Each has several cases when it holds an `or`. -/
abbrev Known := List (List Facts)

section Check
variable (app : App)

def rootKind (Δ : List Data) : Root → Option Data
  | .me => none
  | .row k => Δ[k]?

def Term.kind (Δ : List Data) (t : Term) : Option Data := Owners.kind app (rootKind Δ t.1) t.2

def longer (t : Term) (p : List Nat) : Term := (t.1, t.2 ++ p)

/-- `p` without `a` in front, if it is there. -/
def after : List Nat → List Nat → Option (List Nat)
  | [], p => some p
  | _ :: _, [] => none
  | x :: a, y :: p => if x = y then after a p else none

/-- Another name for the same thing, from one fact. -/
def rename (t : Term) (a b : Term) : List Term :=
  if t.1 = a.1 then
    match after a.2 t.2 with
    | some p => if b.2.length + p.length ≤ 6 then [longer b p] else []
    | none => []
  else []

def step (facts : Facts) (t : Term) : List Term :=
  facts.flatMap fun (a, b) => rename t a b ++ rename t b a

/-- Every name for the same thing. It goes on until there are no more. -/
def names (facts : Facts) : Nat → List Term → List Term
  | 0, ts => ts
  | n + 1, ts =>
    let more := (ts ++ ts.flatMap (step facts)).eraseDups
    if more.length = ts.length then ts else names facts n more

/-- The compiler stops at 64 names. Each round finds at least one, so this finds as many. -/
def most : Nat := 64

def mine (record : Term) (people : List (List Nat)) (facts : Facts) : Bool :=
  people.any fun p => (names facts most [longer record p]).contains (.me, [])

/-- What holds in every case. -/
def sure (known : Known) : Facts :=
  known.flatMap fun cases => match cases with | [only] => only | _ => []

/-- Whether the conditions around make the person one of those that the ways lead to. -/
def own (known : Known) (record : Term) (people : List (List Nat)) : Bool :=
  mine record people (sure known) ||
    known.any fun cases => decide (1 < cases.length) &&
      cases.all fun c => mine record people (sure known ++ c)

/-- Everybody who can be here has one of the roles, or it is the person's own. -/
def allowed (who : List Nat) (known : Known) (record : Term) (a : Audience) : Bool :=
  who.all a.roles.contains || own known record a.people

variable (who : List Nat)

/-- P016: that a record is there at all. -/
def rowOk (known : Known) (record : Term) (d : Data) : Bool :=
  match app.seen d with
  | none => true
  | some a => app.someOpen d || allowed who known record a

/-- P015: a field of a record. -/
def fieldOk (known : Known) (record : Term) (d : Data) (f : Nat) : Bool :=
  match app.seen d with
  | none => true
  | some a => app.isOpen d f || allowed who known record a

/-- Each field on the way is read from the record before it. -/
def wayOk (known : Known) : Term → Option Data → List Nat → Bool
  | _, _, [] => true
  | t, some d, f :: p =>
    fieldOk app who known t d f && wayOk known (longer t [f]) (app.link d f) p
  | _, none, _ :: _ => true

def termOk (known : Known) (Δ : List Data) (t : Term) : Bool :=
  wayOk app who known (t.1, []) (rootKind Δ t.1) t.2

/-- Whether it starts from a record that is there. -/
def rooted (n : Nat) : Root → Bool
  | .me => true
  | .row k => k < n

def same (Δ : List Data) : Expr → Expr → Facts
  | .term a, .term b =>
    if a.kind app Δ = b.kind app Δ ∧ rooted Δ.length a.1 = true ∧ rooted Δ.length b.1 = true
    then [(a, b)] else []
  | _, _ => []

/-- What is known when the condition holds, for each way that it can. -/
def cases (Δ : List Data) : Expr → List Facts
  | .eq a b => [same app Δ a b]
  | .and a b => (cases Δ a).flatMap fun l => (cases Δ b).map fun r => l ++ r
  | .or a b => cases Δ a ++ cases Δ b
  | _ => [[]]

/-- Whether everybody in `who` may be told the value. Asking if a record is one's own is fine about
any record, so the question counts as the answer while its two sides are read. -/
def check : Known → List Data → Expr → Bool
  | _, _, .lit _ => true
  | K, Δ, .term t => termOk app who K Δ t
  | K, Δ, .bin _ a b => check K Δ a && check K Δ b
  | K, Δ, .eq a b =>
    let K := K ++ [cases app Δ (.eq a b)]
    check K Δ a && check K Δ b
  | K, Δ, .ne a b =>
    let K := K ++ [cases app Δ (.eq a b)]
    check K Δ a && check K Δ b
  | K, Δ, .and a b =>
    let K := K ++ [cases app Δ (.and a b)]
    check K Δ a && check K Δ b
  | K, Δ, .or a b =>
    let K := K ++ [cases app Δ (.or a b)]
    check K Δ a && check K Δ b
  | K, Δ, .not a => check K Δ a
  | K, Δ, .fold d c v =>
    let K' := K ++ [cases app (Δ ++ [d]) c]
    rowOk app who K' (.row Δ.length, []) d && check K' (Δ ++ [d]) c && check K' (Δ ++ [d]) v

end Check

/-- `list Data where cond { text value }` on a screen. -/
structure Shown where
  data : Data
  cond : Expr
  value : Expr
deriving Repr

def Shown.check (app : App) (who : List Nat) (s : Shown) : Bool :=
  let K := [cases app [s.data] s.cond]
  rowOk app who K (.row 0, []) s.data && Owners.check app who K [s.data] s.cond
    && Owners.check app who K [s.data] s.value

def show_ (app : App) (op : Nat → Val → Val → Val) (u : Person) (σ : Store) (s : Shown) :
    List (Id × Val) :=
  ((σ.ids s.data).filter fun i => eval app op u σ [(s.data, i)] s.cond != 0).map
    fun i => (i, eval app op u σ [(s.data, i)] s.value)

/-! ## The proof about reading -/

section Proof
variable (app : App) (op : Nat → Val → Val → Val) (u : Person)

/-- Two stores that differ only in what this person may not see. They agree on which records those
are: everybody may know what is their own. -/
structure Same (σ τ : Store) : Prop where
  who : ∀ d i, maySee app u σ d i ↔ maySee app u τ d i
  ids : ∀ d, app.someOpen d = true → σ.ids d = τ.ids d
  mine : ∀ d (p : Id → Bool), (∀ i, p i = true → maySee app u σ d i) →
    (σ.ids d).filter p = (τ.ids d).filter p
  isOpen : ∀ d i f, app.isOpen d f = true → σ.val d i f = τ.val d i f
  val : ∀ d i f, maySee app u σ d i → σ.val d i f = τ.val d i f

variable {app u}

theorem Same.symm {σ τ : Store} (h : Same app u σ τ) : Same app u τ σ :=
  ⟨fun d i => (h.who d i).symm, fun d o => (h.ids d o).symm,
   fun d p q => (h.mine d p fun i k => (h.who d i).mpr (q i k)).symm,
   fun d i f o => (h.isOpen d i f o).symm,
   fun d i f m => (h.val d i f ((h.who d i).mpr m)).symm⟩

variable (app u)

def Holds (σ : Store) (rs : Records) (facts : Facts) : Prop :=
  ∀ f ∈ facts, Term.val app u σ rs f.1 = Term.val app u σ rs f.2 ∧
    f.1.kind app (rs.map (·.1)) = f.2.kind app (rs.map (·.1)) ∧
      rooted (rs.map (·.1)).length f.1.1 = true ∧ rooted (rs.map (·.1)).length f.2.1 = true

def HoldsAll (σ : Store) (rs : Records) (known : Known) : Prop :=
  ∀ cases ∈ known, ∃ c ∈ cases, Holds app u σ rs c

variable {app u}

theorem walk_append (σ : Store) (p q : List Nat) : ∀ (at_ : Option Data) (v : Val),
    walk app σ at_ v (p ++ q) = walk app σ (kind app at_ p) (walk app σ at_ v p) q := by
  induction p with
  | nil => intros; rfl
  | cons f p ih =>
    intro at_ v
    cases at_ with
    | some d => exact ih _ _
    | none => cases q <;> simp [walk, kind]

theorem kind_append (p q : List Nat) : ∀ at_ : Option Data,
    kind app at_ (p ++ q) = kind app (kind app at_ p) q := by
  induction p with
  | nil => intros; rfl
  | cons f p ih =>
    intro at_
    cases at_ with
    | some d => exact ih _
    | none => cases q <;> simp [kind]

theorem start_kind (rs : Records) (r : Root) :
    (start u rs r).1 = rootKind (rs.map (·.1)) r := by
  cases r with
  | me => rfl
  | row k =>
    simp only [start, rootKind, List.getElem?_map]
    cases rs[k]? <;> rfl

theorem val_longer (σ : Store) (rs : Records) (t : Term) (p : List Nat) :
    Term.val app u σ rs (longer t p) =
      walk app σ (t.kind app (rs.map (·.1))) (Term.val app u σ rs t) p := by
  simp only [Term.val, longer, walk_append, Term.kind, start_kind]

theorem kind_longer (Δ : List Data) (t : Term) (p : List Nat) :
    (longer t p).kind app Δ = kind app (t.kind app Δ) p := by
  simp only [Term.kind, longer, kind_append]

theorem after_eq : ∀ {a p q : List Nat}, after a p = some q → p = a ++ q := by
  intro a
  induction a with
  | nil => intro p q h; simpa [after] using h
  | cons x a ih =>
    intro p q h
    cases p with
    | nil => cases h
    | cons y p =>
      simp only [after] at h
      split at h
      · next e => rw [e, ih h]; rfl
      · cases h

/-- The same thing by another name. -/
def Alike (app : App) (u : Person) (σ : Store) (rs : Records) (s t : Term) : Prop :=
  Term.val app u σ rs s = Term.val app u σ rs t ∧
    s.kind app (rs.map (·.1)) = t.kind app (rs.map (·.1))

theorem rename_alike {σ : Store} {rs : Records} {t a b s : Term}
    (h : Alike app u σ rs a b) (m : s ∈ rename t a b) : Alike app u σ rs s t := by
  unfold rename at m
  split at m
  · next r =>
    split at m
    · next p e =>
      split at m
      · have eq := after_eq e
        have ht : t = longer a p := by
          obtain ⟨t1, t2⟩ := t
          simp only at r eq
          simp [longer, r, eq]
        rw [List.mem_singleton.mp m, ht]
        exact ⟨by rw [val_longer, val_longer, h.1, h.2], by rw [kind_longer, kind_longer, h.2]⟩
      · cases m
    · cases m
  · cases m

theorem names_alike {σ : Store} {rs : Records} {facts : Facts} (h : Holds app u σ rs facts)
    (t : Term) : ∀ (n : Nat) (ts : List Term), (∀ s ∈ ts, Alike app u σ rs s t) →
    ∀ s ∈ names facts n ts, Alike app u σ rs s t := by
  intro n
  induction n with
  | zero => intro ts k s m; exact k s m
  | succ n ih =>
    intro ts k
    simp only [names]
    split
    · exact k
    refine ih _ fun s m => ?_
    rw [List.mem_eraseDups, List.mem_append, List.mem_flatMap] at m
    rcases m with m | ⟨r, hr, m⟩
    · exact k s m
    · simp only [step, List.mem_flatMap, List.mem_append] at m
      obtain ⟨f, hf, m⟩ := m
      have e := h f hf
      have := k r hr
      rcases m with m | m
      · have q := rename_alike (u := u) (σ := σ) (rs := rs) ⟨e.1, e.2.1⟩ m
        exact ⟨q.1.trans this.1, q.2.trans this.2⟩
      · have q := rename_alike (u := u) (σ := σ) (rs := rs) ⟨e.1.symm, e.2.1.symm⟩ m
        exact ⟨q.1.trans this.1, q.2.trans this.2⟩

theorem mine_sound {σ : Store} {rs : Records} {facts : Facts} {t : Term}
    {people : List (List Nat)} (h : Holds app u σ rs facts) (m : mine t people facts = true) :
    ∃ p ∈ people, walk app σ (t.kind app (rs.map (·.1))) (Term.val app u σ rs t) p = u.id := by
  simp only [mine, List.any_eq_true, List.contains_iff_mem] at m
  obtain ⟨p, hp, m⟩ := m
  have := names_alike h (longer t p) most [longer t p]
    (fun s hs => by rw [List.mem_singleton.mp hs]; exact ⟨rfl, rfl⟩) _ m
  exact ⟨p, hp, by rw [← val_longer]; exact this.1.symm⟩

theorem sure_holds {σ : Store} {rs : Records} {known : Known} (h : HoldsAll app u σ rs known) :
    Holds app u σ rs (sure known) := by
  intro f m
  simp only [sure, List.mem_flatMap] at m
  obtain ⟨cs, hc, m⟩ := m
  obtain ⟨c, q, hold⟩ := h cs hc
  split at m
  · next only => rw [List.mem_singleton] at q; subst q; exact hold f m
  · cases m

/-- **What the check takes for the person's own is.** -/
theorem own_sound {σ : Store} {rs : Records} {known : Known} {t : Term}
    {people : List (List Nat)} (h : HoldsAll app u σ rs known) (o : own known t people = true) :
    ∃ p ∈ people, walk app σ (t.kind app (rs.map (·.1))) (Term.val app u σ rs t) p = u.id := by
  simp only [own, Bool.or_eq_true, List.any_eq_true, Bool.and_eq_true, List.all_eq_true] at o
  rcases o with o | ⟨cs, hc, _, o⟩
  · exact mine_sound (sure_holds h) o
  · obtain ⟨c, q, hold⟩ := h cs hc
    refine mine_sound (fun f m => ?_) (o c q)
    rcases List.mem_append.mp m with m | m
    · exact sure_holds h f m
    · exact hold f m

theorem allowed_sound {σ : Store} {rs : Records} {known : Known} {t : Term} {d : Data}
    {a : Audience} {who : List Nat} (r : u.role ∈ who) (h : HoldsAll app u σ rs known)
    (k : t.kind app (rs.map (·.1)) = some d) (o : allowed who known t a = true) :
    a.has app u σ d (Term.val app u σ rs t) := by
  simp only [allowed, Bool.or_eq_true, List.all_eq_true, List.contains_iff_mem] at o
  rcases o with o | o
  · exact .inl (o _ r)
  · have := own_sound h o
    rw [k] at this
    exact .inr this

variable {who : List Nat}

/-- Following links gives the same in both stores, when what is known holds in one of them. -/
theorem way_same {σ τ : Store} (h : Same app u σ τ) (r : u.role ∈ who) {rs : Records}
    {known : Known} (k : HoldsAll app u σ rs known) (p : List Nat) : ∀ (t : Term),
    wayOk app who known t (t.kind app (rs.map (·.1))) p = true →
    Term.val app u σ rs t = Term.val app u τ rs t →
    Term.val app u σ rs (longer t p) = Term.val app u τ rs (longer t p) := by
  induction p with
  | nil => intro t _ e; simpa [longer] using e
  | cons f p ih =>
    intro t w e
    have split_ : longer t (f :: p) = longer (longer t [f]) p := by simp [longer]
    cases kd : t.kind app (rs.map (·.1)) with
    | none => simp [val_longer, kd, walk]
    | some d =>
      rw [kd] at w
      simp only [wayOk, Bool.and_eq_true] at w
      rw [split_]
      refine ih _ ?_ ?_
      · rw [kind_longer, kd]; exact w.2
      · rw [val_longer, val_longer, kd, ← e]
        simp only [walk]
        have w := w.1
        unfold fieldOk at w
        split at w
        · next s => exact h.val _ _ _ fun a q => by rw [s] at q; cases q
        · next a s =>
          rcases Bool.or_eq_true _ _ ▸ w with w | w
          · exact h.isOpen _ _ _ w
          · refine h.val _ _ _ fun a' q => ?_
            rw [s] at q; cases q
            exact allowed_sound r k kd w

theorem term_same {σ τ : Store} (h : Same app u σ τ) (r : u.role ∈ who) {rs : Records}
    {known : Known} (k : HoldsAll app u σ rs known) (t : Term)
    (w : termOk app who known (rs.map (·.1)) t = true) :
    Term.val app u σ rs t = Term.val app u τ rs t := by
  have := way_same h r k t.2 (t.1, []) w
    (by cases t with | mk a p => cases a <;> simp only [Term.val, start, walk])
  simpa [longer] using this

theorem HoldsAll.append {σ : Store} {rs : Records} {known : Known} {cs : List Facts}
    (h : HoldsAll app u σ rs known) {c : Facts} (m : c ∈ cs) (k : Holds app u σ rs c) :
    HoldsAll app u σ rs (known ++ [cs]) := by
  intro cs' q
  rcases List.mem_append.mp q with q | q
  · exact h cs' q
  · rw [List.mem_singleton.mp q]; exact ⟨c, m, k⟩

theorem same_holds {σ : Store} {rs : Records} {a b : Expr}
    (h : eval app op u σ rs a = eval app op u σ rs b) :
    Holds app u σ rs (same app (rs.map (·.1)) a b) := by
  intro f m
  unfold same at m
  split at m
  · split at m
    · next k => rw [List.mem_singleton.mp m]; exact ⟨h, k⟩
    · cases m
  · cases m

/-- When a condition holds, so does all that is known in one of its cases. -/
theorem true_case {σ : Store} {rs : Records} (e : Expr) (h : eval app op u σ rs e ≠ 0) :
    ∃ c ∈ cases app (rs.map (·.1)) e, Holds app u σ rs c := by
  have nothing : ∃ c ∈ [([] : Facts)], Holds app u σ rs c :=
    ⟨[], List.mem_singleton.mpr rfl, fun _ m => by cases m⟩
  induction e with
  | eq a b =>
    refine ⟨_, List.mem_singleton.mpr rfl, same_holds op ?_⟩
    simp only [eval] at h
    split at h
    · assumption
    · exact absurd rfl h
  | and a b iha ihb =>
    simp only [eval] at h
    split at h
    · next q =>
      obtain ⟨l, hl, kl⟩ := iha q.1
      obtain ⟨r, hr, kr⟩ := ihb q.2
      refine ⟨l ++ r, ?_, fun f m => (List.mem_append.mp m).elim (kl f) (kr f)⟩
      simp only [cases, List.mem_flatMap, List.mem_map]
      exact ⟨l, hl, r, hr, rfl⟩
    · exact absurd rfl h
  | or a b iha ihb =>
    simp only [eval] at h
    split at h
    · next q =>
      rcases q with q | q
      · obtain ⟨c, hc, k⟩ := iha q
        exact ⟨c, List.mem_append_left _ hc, k⟩
      · obtain ⟨c, hc, k⟩ := ihb q
        exact ⟨c, List.mem_append_right _ hc, k⟩
    · exact absurd rfl h
  | _ => exact nothing

theorem pair_moves {σ τ : Store} (h : Same app u σ τ) (r : u.role ∈ who) {rs : Records}
    {known : Known} (k : HoldsAll app u σ rs known) {a b : Expr}
    (c : check app who known (rs.map (·.1)) a = true ∧ check app who known (rs.map (·.1)) b = true)
    (q : Holds app u σ rs (same app (rs.map (·.1)) a b)) :
    Holds app u τ rs (same app (rs.map (·.1)) a b) := by
  unfold same
  split
  · split
    · next s t e =>
      intro f m
      rw [List.mem_singleton.mp m]
      simp only [check] at c
      have one : same app (rs.map (·.1)) (.term s) (.term t) = [(s, t)] := by
        simp only [same]; exact ite_eq_left e
      rw [one] at q
      have := q (s, t) (List.mem_singleton.mpr rfl)
      exact ⟨by rw [← term_same h r k s c.1, ← term_same h r k t c.2]; exact this.1, e⟩
    · intro f m; cases m
  · intro f m; cases m

/-- What is known in a case holds in the other store too, since the person may see all of it. -/
theorem case_moves {σ τ : Store} (h : Same app u σ τ) (r : u.role ∈ who) {rs : Records}
    (e : Expr) : ∀ {known : Known}, HoldsAll app u σ rs known →
    check app who known (rs.map (·.1)) e = true →
    ∀ c ∈ cases app (rs.map (·.1)) e, Holds app u σ rs c → Holds app u τ rs c := by
  have nothing : ∀ c ∈ [([] : Facts)], Holds app u τ rs c := by
    intro c m f q; rw [List.mem_singleton.mp m] at q; cases q
  induction e with
  | eq a b =>
    intro known k ch c m q
    simp only [check, Bool.and_eq_true] at ch
    have k' := k.append m q
    simp only [cases, List.mem_singleton] at m
    subst m
    exact pair_moves h r k' ch q
  | and a b iha ihb =>
    intro known k ch c m q
    simp only [check, Bool.and_eq_true] at ch
    have k' := k.append m q
    simp only [cases, List.mem_flatMap, List.mem_map] at m
    obtain ⟨l, hl, r', hr, rfl⟩ := m
    have ql := iha k' ch.1 l hl fun f m => q f (List.mem_append_left _ m)
    have qr := ihb k' ch.2 r' hr fun f m => q f (List.mem_append_right _ m)
    exact fun f m => (List.mem_append.mp m).elim (ql f) (qr f)
  | or a b iha ihb =>
    intro known k ch c m q
    simp only [check, Bool.and_eq_true] at ch
    have k' := k.append m q
    simp only [cases, List.mem_append] at m
    rcases m with m | m
    · exact iha k' ch.1 c m q
    · exact ihb k' ch.2 c m q
  | _ => intro known _ _ c m _; exact nothing c m

/-! ### One more record around the code -/

theorem start_more (rs : Records) (x : Data × Id) {r : Root}
    (h : rooted (rs.map (·.1)).length r = true) : start u (rs ++ [x]) r = start u rs r := by
  cases r with
  | me => rfl
  | row k =>
    have : k < rs.length := by simpa [rooted] using h
    simp only [start, List.getElem?_append_left this]

theorem Holds.more {σ : Store} {rs : Records} {c : Facts} (h : Holds app u σ rs c)
    (x : Data × Id) : Holds app u σ (rs ++ [x]) c := by
  intro f m
  obtain ⟨v, k, a, b⟩ := h f m
  simp only [Term.kind, ← start_kind (u := u)] at k ⊢
  refine ⟨?_, ?_, ?_, ?_⟩
  · simpa only [Term.val, start_more rs x a, start_more rs x b] using v
  · simpa only [start_more rs x a, start_more rs x b] using k
  all_goals
    simp only [List.map_append, List.length_append]
  · revert a; cases f.1.1 <;> simp [rooted]; omega
  · revert b; cases f.2.1 <;> simp [rooted]; omega

theorem HoldsAll.more {σ : Store} {rs : Records} {known : Known}
    (h : HoldsAll app u σ rs known) (x : Data × Id) : HoldsAll app u σ (rs ++ [x]) known := by
  intro cs m
  obtain ⟨c, q, k⟩ := h cs m
  exact ⟨c, q, k.more x⟩

/-! ### Values -/

/-- What the check demands for a condition also holds while it is asked, so its answer is the same. -/
theorem cond_same {σ τ : Store} (h : Same app u σ τ) (r : u.role ∈ who) {rs : Records} {e : Expr}
    {known : Known} (ks : HoldsAll app u σ rs known) (kt : HoldsAll app u τ rs known)
    (ch : check app who (known ++ [cases app (rs.map (·.1)) e]) (rs.map (·.1)) e = true)
    (ih : ∀ {known : Known}, HoldsAll app u σ rs known → HoldsAll app u τ rs known →
      check app who known (rs.map (·.1)) e = true → eval app op u σ rs e = eval app op u τ rs e) :
    eval app op u σ rs e = eval app op u τ rs e := by
  by_cases a : eval app op u σ rs e = 0
  · by_cases b : eval app op u τ rs e = 0
    · rw [a, b]
    · obtain ⟨c, m, q⟩ := true_case op e b
      have k := kt.append m q
      exact ih (ks.append m (case_moves h.symm r e k ch c m q)) k ch
  · obtain ⟨c, m, q⟩ := true_case op e a
    have k := ks.append m q
    exact ih k (kt.append m (case_moves h r e k ch c m q)) ch

theorem map_more (rs : Records) (d : Data) (i : Id) :
    (rs ++ [(d, i)]).map (·.1) = rs.map (·.1) ++ [d] := by simp

theorem last_val (σ : Store) (rs : Records) (d : Data) (i : Id) :
    Term.val app u σ (rs ++ [(d, i)]) (.row (rs.map (·.1)).length, []) = i := by
  simp [Term.val, start, walk]

theorem last_kind (rs : Records) (d : Data) (i : Id) :
    Term.kind app ((rs ++ [(d, i)]).map (·.1)) (.row (rs.map (·.1)).length, []) = some d := by
  simp [Term.kind, rootKind, Owners.kind]

/-- Which records a condition picks, when each of them is there for this person. -/
theorem rows_same {σ τ : Store} (h : Same app u σ τ) (r : u.role ∈ who) {rs : Records}
    {known : Known} {d : Data} {c : Expr} (ks : HoldsAll app u σ rs known)
    (row : rowOk app who (known ++ [cases app (rs.map (·.1) ++ [d]) c])
      (.row (rs.map (·.1)).length, []) d = true)
    (cond : ∀ i, eval app op u σ (rs ++ [(d, i)]) c = eval app op u τ (rs ++ [(d, i)]) c) :
    ((σ.ids d).filter fun i => eval app op u σ (rs ++ [(d, i)]) c != 0) =
      (τ.ids d).filter fun i => eval app op u τ (rs ++ [(d, i)]) c != 0 := by
  simp only [← cond]
  unfold rowOk at row
  split at row
  · next s => exact h.mine d _ fun i _ a q => by rw [s] at q; cases q
  · next a s =>
    rcases Bool.or_eq_true _ _ ▸ row with o | o
    · rw [h.ids d o]
    · refine h.mine d _ fun i p a' q => ?_
      rw [s] at q; cases q
      obtain ⟨cs, m, k⟩ := true_case (rs := rs ++ [(d, i)]) op c (by simpa using p)
      rw [map_more] at m
      have all : HoldsAll app u σ (rs ++ [(d, i)])
          (known ++ [cases app (rs.map (·.1) ++ [d]) c]) := (ks.more (d, i)).append m k
      have := allowed_sound r all (last_kind rs d i) o
      rwa [last_val] at this

/-- A question counts as answered while its sides are read. If it is true in either store, what that
means holds in both, and if it is true in none it is the same anyway. -/
theorem asked {σ τ : Store} (h : Same app u σ τ) (r : u.role ∈ who) {rs : Records} {e : Expr}
    {known : Known} (ks : HoldsAll app u σ rs known) (kt : HoldsAll app u τ rs known)
    (ch : check app who known (rs.map (·.1)) e = true)
    (ih : HoldsAll app u σ rs (known ++ [cases app (rs.map (·.1)) e]) →
      HoldsAll app u τ rs (known ++ [cases app (rs.map (·.1)) e]) →
      eval app op u σ rs e = eval app op u τ rs e) :
    eval app op u σ rs e = eval app op u τ rs e := by
  by_cases a : eval app op u σ rs e = 0
  · by_cases b : eval app op u τ rs e = 0
    · rw [a, b]
    · obtain ⟨c, m, q⟩ := true_case op e b
      exact ih (ks.append m (case_moves h.symm r e kt ch c m q)) (kt.append m q)
  · obtain ⟨c, m, q⟩ := true_case op e a
    exact ih (ks.append m q) (kt.append m (case_moves h r e ks ch c m q))

theorem eq_same {σ τ : Store} (h : Same app u σ τ) (r : u.role ∈ who) {rs : Records} {a b : Expr}
    {known : Known} (ks : HoldsAll app u σ rs known) (kt : HoldsAll app u τ rs known)
    (c : check app who known (rs.map (·.1)) (.eq a b) = true)
    (iha : ∀ {rs : Records} {known : Known}, HoldsAll app u σ rs known → HoldsAll app u τ rs known →
      check app who known (rs.map (·.1)) a = true → eval app op u σ rs a = eval app op u τ rs a)
    (ihb : ∀ {rs : Records} {known : Known}, HoldsAll app u σ rs known → HoldsAll app u τ rs known →
      check app who known (rs.map (·.1)) b = true → eval app op u σ rs b = eval app op u τ rs b) :
    eval app op u σ rs (.eq a b) = eval app op u τ rs (.eq a b) := by
  refine asked op h r ks kt c fun ks kt => ?_
  simp only [check, Bool.and_eq_true] at c
  simp only [eval, iha ks kt c.1, ihb ks kt c.2]

/-- **Values.** What the check lets this person be told is the same in both stores. -/
theorem eval_same {σ τ : Store} (h : Same app u σ τ) (r : u.role ∈ who) (e : Expr) :
    ∀ {rs : Records} {known : Known}, HoldsAll app u σ rs known → HoldsAll app u τ rs known →
    check app who known (rs.map (·.1)) e = true →
    eval app op u σ rs e = eval app op u τ rs e := by
  induction e with
  | lit v => intros; rfl
  | term t => intro rs known k _ c; exact term_same h r k t c
  | bin n a b iha ihb =>
    intro rs known ks kt c
    simp only [check, Bool.and_eq_true] at c
    simp only [eval, iha ks kt c.1, ihb ks kt c.2]
  | not a ih =>
    intro rs known ks kt c
    simp only [eval, ih ks kt c]
  | eq a b iha ihb =>
    intro rs known ks kt c
    exact eq_same op h r ks kt c iha ihb
  | ne a b iha ihb =>
    intro rs known ks kt c
    have := eq_same op h r (a := a) (b := b) ks kt c iha ihb
    simp only [eval] at this ⊢
    by_cases x : eval app op u σ rs a = eval app op u σ rs b <;>
      by_cases y : eval app op u τ rs a = eval app op u τ rs b <;> simp [x, y] at this ⊢
  | and a b iha ihb =>
    intro rs known ks kt c
    refine asked op h r ks kt c fun ks kt => ?_
    simp only [check, Bool.and_eq_true] at c
    simp only [eval, iha ks kt c.1, ihb ks kt c.2]
  | or a b iha ihb =>
    intro rs known ks kt c
    refine asked op h r ks kt c fun ks kt => ?_
    simp only [check, Bool.and_eq_true] at c
    simp only [eval, iha ks kt c.1, ihb ks kt c.2]
  | fold d c v ihc ihv =>
    intro rs known ks kt ch
    simp only [check, Bool.and_eq_true, ← map_more rs d 0] at ch
    have cond : ∀ i, eval app op u σ (rs ++ [(d, i)]) c = eval app op u τ (rs ++ [(d, i)]) c := by
      intro i
      refine cond_same op h r (ks.more (d, i)) (kt.more (d, i)) ?_ ihc
      simpa only [map_more] using ch.1.2
    have rows := rows_same op h r (c := c) ks (by simpa only [map_more] using ch.1.1) cond
    simp only [eval]
    rw [rows]
    refine congrArg List.sum (List.map_congr_left fun i m => ?_)
    have t : eval app op u τ (rs ++ [(d, i)]) c ≠ 0 := by simpa using (List.mem_filter.mp m).2
    obtain ⟨x, hx, kx⟩ := true_case op c t
    obtain ⟨y, hy, ky⟩ := true_case op c (cond i ▸ t)
    refine ihv ((ks.more (d, i)).append hy ky) ((kt.more (d, i)).append hx kx) ?_
    simpa only [map_more] using ch.2

/-- **Whoever looks at a screen that the check accepts sees nothing of what `seen by` keeps from
them.** Two stores that differ only in that show the same: the same records, with the same values. -/
theorem reads_only_own {σ τ : Store} (h : Same app u σ τ) (r : u.role ∈ who) (s : Shown)
    (c : s.check app who = true) : show_ app op u σ s = show_ app op u τ s := by
  simp only [Shown.check, Bool.and_eq_true] at c
  have none_ : ∀ υ, HoldsAll app u υ [] [] := fun _ _ m => by cases m
  have cond : ∀ i, eval app op u σ [(s.data, i)] s.cond = eval app op u τ [(s.data, i)] s.cond := by
    intro i
    exact cond_same op h r (known := []) ((none_ σ).more (s.data, i)) ((none_ τ).more (s.data, i))
      c.1.2 (eval_same op h r s.cond)
  have rows := rows_same op h r (rs := []) (d := s.data) (none_ σ) c.1.1 cond
  simp only [List.nil_append] at rows
  simp only [show_]
  rw [rows]
  refine List.map_congr_left fun i m => ?_
  have t : eval app op u τ [(s.data, i)] s.cond ≠ 0 := by simpa using (List.mem_filter.mp m).2
  obtain ⟨x, hx, kx⟩ := true_case op s.cond t
  obtain ⟨y, hy, ky⟩ := true_case op s.cond (cond i ▸ t)
  have := eval_same op h r s.value (rs := [(s.data, i)]) (((none_ σ).more (s.data, i)).append hy ky)
    (((none_ τ).more (s.data, i)).append hx kx) c.2
  rw [this]

end Proof

/-! ## Buttons -/

inductive Stmt where
  | skip
  | seq (a b : Stmt)
  | ite (cond : Expr) (a b : Stmt)
  /-- A new value in a field of the innermost record. -/
  | assign (f : Nat) (e : Expr)
  | change (d : Data) (cond : Expr) (body : Stmt)
  | removeAll (d : Data) (cond : Expr)
  /-- Removes the innermost record. -/
  | remove
deriving Repr

/-- `list Data { if guard { button { body } } }`. -/
structure Button where
  data : Data
  guard : Expr
  body : Stmt
deriving Repr

/-- The store, and every record that has been changed or removed. -/
abbrev State := Store × List (Data × Id)

section Run
variable (app : App) (op : Nat → Val → Val → Val) (u : Person)

def Store.set (σ : Store) (d : Data) (i : Id) (f : Nat) (v : Val) : Store :=
  { σ with val := fun d' i' f' => if d' = d ∧ i' = i ∧ f' = f then v else σ.val d' i' f' }

def Store.keep (σ : Store) (d : Data) (stays : Id → Bool) : Store :=
  { σ with ids := fun d' => if d' = d then (σ.ids d).filter stays else σ.ids d' }

def exec : Stmt → Records → State → State
  | .skip, _, s => s
  | .seq a b, rs, s => exec b rs (exec a rs s)
  | .ite c a b, rs, s => if eval app op u s.1 rs c ≠ 0 then exec a rs s else exec b rs s
  | .assign f e, rs, s => match rs.getLast? with
    | some (d, i) => (s.1.set d i f (eval app op u s.1 rs e), (d, i) :: s.2)
    | none => s
  | .change d c b, rs, s =>
    ((s.1.ids d).filter fun i => eval app op u s.1 (rs ++ [(d, i)]) c != 0).foldl
      (fun s i => exec b (rs ++ [(d, i)]) s) s
  | .removeAll d c, rs, s =>
    let gone := (s.1.ids d).filter fun i => eval app op u s.1 (rs ++ [(d, i)]) c != 0
    (s.1.keep d fun i => !gone.contains i, gone.map (fun i => (d, i)) ++ s.2)
  | .remove, rs, s => match rs.getLast? with
    | some (d, i) => (s.1.keep d fun j => j != i, (d, i) :: s.2)
    | none => s

/-- The person presses the button on a record. -/
def press (σ : Store) (b : Button) (i : Id) : State :=
  if eval app op u σ [(b.data, i)] b.guard ≠ 0 then exec app op u b.body [(b.data, i)] (σ, [])
  else (σ, [])

end Run

section Check
variable (app : App)
-- Links and people, which `changed by` goes through. In this model no button gives them a new value.
variable (leads : Data → Nat → Bool) (who : List Nat)

def wayLeads : Option Data → List Nat → Bool
  | _, [] => true
  | some d, f :: p => leads d f && wayLeads (app.link d f) p
  | none, _ :: _ => true

def Term.steady (Δ : List Data) (t : Term) : Bool :=
  wayLeads app leads (rootKind Δ t.1) t.2

/-- What a condition says that is still true when the button has changed something. -/
def learned (Δ : List Data) (c : Expr) : List Facts :=
  (cases app Δ c).map fun facts =>
    facts.filter fun f => f.1.steady app leads Δ && f.2.steady app leads Δ

/-- P017. -/
def changeOk (K : Known) (record : Term) (d : Data) : Bool :=
  match app.changed d with
  | none => false
  | some a => allowed who K record a

def checkStmt : Known → List Data → Stmt → Bool
  | _, _, .skip => true
  | K, Δ, .seq a b => checkStmt K Δ a && checkStmt K Δ b
  | K, Δ, .ite c a b => checkStmt (K ++ [learned app leads Δ c]) Δ a && checkStmt K Δ b
  | K, Δ, .assign f _ => match Δ.getLast? with
    | some d => !leads d f && changeOk app who K (.row (Δ.length - 1), []) d
    | none => false
  | K, Δ, .change d c b => checkStmt (K ++ [learned app leads (Δ ++ [d]) c]) (Δ ++ [d]) b
  | K, Δ, .removeAll d c =>
    changeOk app who (K ++ [learned app leads (Δ ++ [d]) c]) (.row Δ.length, []) d
  | K, Δ, .remove => match Δ.getLast? with
    | some d => changeOk app who K (.row (Δ.length - 1), []) d
    | none => false

def Button.check (b : Button) : Bool :=
  checkStmt app leads who [learned app leads [b.data] b.guard] [b.data] b.body

end Check

/-! ## The proof about buttons -/

section Proof
variable {app : App} (op : Nat → Val → Val → Val) {u : Person} {leads : Data → Nat → Bool}
  {who : List Nat}

/-- The same people lead to the same records as before. -/
def Agree (leads : Data → Nat → Bool) (σ τ : Store) : Prop :=
  ∀ d i f, leads d f = true → σ.val d i f = τ.val d i f

theorem walk_agree {σ τ : Store} (h : Agree leads σ τ) (p : List Nat) :
    ∀ (at_ : Option Data) (v : Val), wayLeads app leads at_ p = true →
      walk app σ at_ v p = walk app τ at_ v p := by
  induction p with
  | nil => intros; rfl
  | cons f p ih =>
    intro at_ v w
    cases at_ with
    | none => rfl
    | some d =>
      simp only [wayLeads, Bool.and_eq_true] at w
      simp only [walk, h d v f w.1]
      exact ih _ _ w.2

theorem term_agree {σ τ : Store} (h : Agree leads σ τ) (rs : Records) (t : Term)
    (w : t.steady app leads (rs.map (·.1)) = true) :
    Term.val app u σ rs t = Term.val app u τ rs t := by
  simp only [Term.val]
  exact walk_agree h _ _ _ (by rw [start_kind]; exact w)

/-- What a condition says when it holds now, also held before the button did anything. -/
theorem learned_holds {σ τ : Store} (h : Agree leads σ τ) {rs : Records} {c : Expr}
    (t : eval app op u τ rs c ≠ 0) :
    ∃ facts ∈ learned app leads (rs.map (·.1)) c, Holds app u σ rs facts := by
  obtain ⟨facts, m, k⟩ := true_case op c t
  refine ⟨_, List.mem_map.mpr ⟨facts, m, rfl⟩, fun f q => ?_⟩
  obtain ⟨q, w⟩ := List.mem_filter.mp q
  simp only [Bool.and_eq_true] at w
  have := k f q
  exact ⟨by rw [term_agree h rs f.1 w.1, term_agree h rs f.2 w.2]; exact this.1, this.2⟩

theorem change_sound {σ : Store} {rs : Records} {known : Known} {d : Data} {i : Id}
    (r : u.role ∈ who) (h : HoldsAll app u σ (rs ++ [(d, i)]) known)
    (c : changeOk app who known (.row (rs.map (·.1)).length, []) d = true) :
    mayChange app u σ d i := by
  unfold changeOk at c
  split at c
  · cases c
  · next a s =>
    have := allowed_sound r h (last_kind rs d i) c
    rw [last_val] at this
    exact ⟨a, s, this⟩

/-- So far, only what the person could change from the start. -/
def Fine (app : App) (u : Person) (leads : Data → Nat → Bool) (σ : Store) (s : State) : Prop :=
  Agree leads σ s.1 ∧ ∀ x ∈ s.2, mayChange app u σ x.1 x.2

theorem last_of {rs : Records} {d : Data} (h : (rs.map (·.1)).getLast? = some d) :
    ∃ rs' i, rs = rs' ++ [(d, i)] := by
  rw [List.getLast?_map] at h
  cases e : rs.getLast? with
  | none => rw [e] at h; cases h
  | some x =>
    obtain ⟨d', i⟩ := x
    rw [e] at h
    simp only [Option.map_some, Option.some.injEq] at h
    subst h
    obtain ⟨ys, q⟩ := List.getLast?_eq_some_iff.mp e
    exact ⟨ys, i, q⟩

theorem exec_fine {σ : Store} (r : u.role ∈ who) (b : Stmt) :
    ∀ {rs : Records} {known : Known} {s : State}, HoldsAll app u σ rs known →
    checkStmt app leads who known (rs.map (·.1)) b = true → Fine app u leads σ s →
    Fine app u leads σ (exec app op u b rs s) := by
  induction b with
  | skip => intro _ _ _ _ _ f; exact f
  | seq a b iha ihb =>
    intro rs known s k c f
    simp only [checkStmt, Bool.and_eq_true] at c
    exact ihb k c.2 (iha k c.1 f)
  | ite g a b iha ihb =>
    intro rs known s k c f
    simp only [checkStmt, Bool.and_eq_true] at c
    simp only [exec]
    split
    · next t =>
      obtain ⟨facts, m, q⟩ := learned_holds op f.1 t
      exact iha (k.append m q) c.1 f
    · exact ihb k c.2 f
  | assign g e =>
    intro rs known s k c f
    simp only [checkStmt] at c
    split at c
    · next d l =>
      obtain ⟨rs', i, rfl⟩ := last_of l
      simp only [Bool.and_eq_true, Bool.not_eq_true'] at c
      have own_ : mayChange app u σ d i := change_sound r k (by simpa using c.2)
      simp only [exec, List.getLast?_concat]
      refine ⟨fun d' i' f' w => ?_, fun x m => ?_⟩
      · simp only [Store.set]
        split
        · next q => obtain ⟨rfl, _, rfl⟩ := q; rw [c.1] at w; cases w
        · exact f.1 d' i' f' w
      · rcases List.mem_cons.mp m with rfl | m
        · exact own_
        · exact f.2 x m
    · cases c
  | change d g b ih =>
    intro rs known s k c f
    simp only [checkStmt] at c
    simp only [exec]
    have each : ∀ i ∈ (s.1.ids d).filter fun i => eval app op u s.1 (rs ++ [(d, i)]) g != 0,
        ∃ facts ∈ learned app leads (rs.map (·.1) ++ [d]) g,
          Holds app u σ (rs ++ [(d, i)]) facts := by
      intro i m
      have t : eval app op u s.1 (rs ++ [(d, i)]) g ≠ 0 := by simpa using (List.mem_filter.mp m).2
      have := learned_holds op f.1 t
      rwa [map_more] at this
    revert each
    generalize (s.1.ids d).filter _ = ids
    intro each
    induction ids generalizing s with
    | nil => exact f
    | cons i ids go =>
      obtain ⟨facts, m, q⟩ := each i (List.mem_cons_self ..)
      refine go ?_ fun j n => each j (List.mem_cons_of_mem _ n)
      refine ih ((k.more (d, i)).append m q) ?_ f
      rw [map_more]; exact c
  | removeAll d g =>
    intro rs known s k c f
    simp only [checkStmt] at c
    refine ⟨fun d' i' f' w => f.1 d' i' f' w, fun x m => ?_⟩
    simp only [exec] at m
    rcases List.mem_append.mp m with m | m
    · obtain ⟨i, picked, rfl⟩ := List.mem_map.mp m
      have t : eval app op u s.1 (rs ++ [(d, i)]) g ≠ 0 := by
        simpa using (List.mem_filter.mp picked).2
      have := learned_holds op f.1 t
      rw [map_more] at this
      obtain ⟨facts, m, q⟩ := this
      exact change_sound r ((k.more (d, i)).append m q) c
    · exact f.2 x m
  | remove =>
    intro rs known s k c f
    simp only [checkStmt] at c
    split at c
    · next d l =>
      obtain ⟨rs', i, rfl⟩ := last_of l
      have own_ : mayChange app u σ d i := change_sound r k (by simpa using c)
      simp only [exec, List.getLast?_concat]
      refine ⟨f.1, fun x m => ?_⟩
      rcases List.mem_cons.mp m with rfl | m
      · exact own_
      · exact f.2 x m
    · cases c

/-- **A button that the check accepts only changes and removes records that the person may change.**
That is decided by the store as it was when they pressed it, and it holds for every record that the
button reaches, also in a `change` inside another. -/
theorem changes_only_own (r : u.role ∈ who) (b : Button) (c : b.check app leads who = true)
    (σ : Store) (i : Id) :
    ∀ x ∈ (press app op u σ b i).2, mayChange app u σ x.1 x.2 := by
  simp only [press]
  split
  · next t =>
    have before : Agree leads σ σ := fun _ _ _ _ => rfl
    obtain ⟨facts, m, q⟩ := learned_holds op before t
    have none_ : HoldsAll app u σ [(b.data, i)] [] := fun _ m => by cases m
    exact (exec_fine op r b.body (known := [_]) (none_.append m q) c
      ⟨before, fun _ m => by cases m⟩).2
  · intro x m; cases m

end Proof
end Skimra.Owners

/-- info: 'Skimra.Owners.reads_only_own' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms Skimra.Owners.reads_only_own

/-- info: 'Skimra.Owners.changes_only_own' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms Skimra.Owners.changes_only_own
